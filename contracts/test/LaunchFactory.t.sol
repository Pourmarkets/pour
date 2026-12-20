// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {
    AssetConfig,
    IMontraRegistry,
    LaunchParams,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

contract FactoryMockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract FactoryDummyWHYPE is ERC20 {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_SEND");
    }
}

contract FactoryDummyRouter {}

contract FactoryDummyZapRouter {}

contract MockMontraRegistry is IMontraRegistry {
    mapping(address token => bool) public registered;

    function setRegistered(address token, bool status) external {
        registered[token] = status;
    }

    function isRegistered(address token) external view override returns (bool) {
        return registered[token];
    }
}

contract FactoryHookCreate2Deployer {
    function deploy(bytes32 salt, bytes memory creationCode) external returns (address deployed) {
        assembly ("memory-safe") {
            deployed := create2(0, add(creationCode, 0x20), mload(creationCode), salt)
        }
        require(deployed != address(0), "CREATE2_FAILED");
    }

    function predict(bytes32 salt, bytes32 initCodeHash) external view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }
}

contract FactoryTestSwapRouter is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function swap(PoolKey calldata key, IPoolManager.SwapParams calldata params, bytes calldata hookData)
        external
        payable
        returns (BalanceDelta delta)
    {
        bytes memory res = poolManager.unlock(abi.encode(key, params, hookData, msg.sender, msg.value));
        delta = abi.decode(res, (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            PoolKey memory key,
            IPoolManager.SwapParams memory params,
            bytes memory hookData,
            address payer,
            uint256 msgValue
        ) = abi.decode(data, (PoolKey, IPoolManager.SwapParams, bytes, address, uint256));

        BalanceDelta delta = poolManager.swap(key, params, hookData);

        uint256 nativeSpent = _settleOrTake(key.currency0, delta.amount0(), payer, msgValue);
        nativeSpent += _settleOrTake(key.currency1, delta.amount1(), payer, msgValue - nativeSpent);

        if (msgValue > nativeSpent) {
            (bool ok,) = payer.call{value: msgValue - nativeSpent}("");
            require(ok, "REFUND_FAIL");
        }

        return abi.encode(delta);
    }

    function _settleOrTake(Currency currency, int128 amount, address payer, uint256 nativeAvail)
        internal
        returns (uint256 nativeUsed)
    {
        if (amount < 0) {
            uint256 payAmt = uint256(int256(-amount));
            if (currency.isAddressZero()) {
                require(nativeAvail >= payAmt, "INSUFFICIENT_NATIVE");
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
                poolManager.settle{value: payAmt}();
                return payAmt;
            }
            poolManager.sync(currency);
            require(IERC20(Currency.unwrap(currency)).transferFrom(payer, address(poolManager), payAmt), "TF_FAIL");
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, payer, uint256(int256(amount)));
        }
    }
}

contract LaunchFactoryTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    address internal constant MID_QUOTE_ADDR = address(0x8000000000000000000000000000000000001234);

    IPoolManager internal poolManager;
    AssetRegistry internal registry;
    ReferralVault internal referralVault;
    SocialFeeVault internal socialFeeVault;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal dividendVault;
    DailyArena internal dailyArena;
    PourBuybackVault internal pourBuybackVault;
    MemeToken internal memeImpl;
    LaunchHook internal hook;
    LaunchFactory internal factory;
    FactoryTestSwapRouter internal swapRouter;
    FactoryHookCreate2Deployer internal hookDeployer;
    FactoryDummyWHYPE internal whype;
    FactoryDummyRouter internal v3Router;
    FactoryDummyZapRouter internal zapRouter;
    MockMontraRegistry internal montraRegistry;
    FactoryMockERC20 internal midQuote;
    FactoryMockERC20 internal rewardAsset;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = makeAddr("oauthAttestor");
    address internal creator = makeAddr("creator");
    address internal trader = makeAddr("trader");
    address internal stranger = makeAddr("stranger");

    uint256 internal saltSignerPk = 0xBEEF1234;
    address internal saltSigner;

    function setUp() public {
        vm.warp(1_700_000_000);
        saltSigner = vm.addr(saltSignerPk);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new FactoryDummyWHYPE();
        v3Router = new FactoryDummyRouter();
        zapRouter = new FactoryDummyZapRouter();
        montraRegistry = new MockMontraRegistry();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(whype));
        referralVault = new ReferralVault();
        socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        filler = new HardAssetFiller(governance, keeper, treasury);
        dividendVault = new HardAssetDividendVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            address(filler)
        );
        dailyArena = new DailyArena(governance, keeper, address(registry), address(poolManager), address(filler));
        pourBuybackVault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            50 ether,
            300
        );
        memeImpl = new MemeToken();
        hookDeployer = new FactoryHookCreate2Deployer();
        swapRouter = new FactoryTestSwapRouter(poolManager);

        // Deploy mid-address ERC-20 quote so ~50% of vanity clones fall below and ~50% above it.
        deployCodeTo("LaunchFactory.t.sol:FactoryMockERC20", abi.encode("Mid Quote", "MUSD"), MID_QUOTE_ADDR);
        midQuote = FactoryMockERC20(MID_QUOTE_ADDR);
        rewardAsset = new FactoryMockERC20("Gold Token", "GLD");

        bytes memory creationCode = abi.encodePacked(
            type(LaunchHook).creationCode,
            abi.encode(
                address(poolManager),
                address(registry),
                address(referralVault),
                address(socialFeeVault),
                address(dividendVault),
                address(dailyArena),
                address(pourBuybackVault),
                treasury,
                governance,
                keeper,
                address(this)
            )
        );
        bytes32 initCodeHash = keccak256(creationCode);
        bytes32 hookSalt;
        address predictedHook;
        for (uint256 i; i < 200_000; ++i) {
            hookSalt = bytes32(i);
            predictedHook = hookDeployer.predict(hookSalt, initCodeHash);
            if ((uint160(predictedHook) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                break;
            }
        }
        require((uint160(predictedHook) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "HOOK_SALT_NOT_FOUND");
        hook = LaunchHook(payable(hookDeployer.deploy(hookSalt, creationCode)));

        factory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            saltSigner,
            address(midQuote)
        );
        factory.setZapRouterOnce(address(zapRouter));

        hook.setLaunchFactoryOnce(address(factory));
        hook.setZapRouterOnce(address(zapRouter));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        vm.startPrank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(whype),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(midQuote),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(rewardAsset),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.stopPrank();

        vm.deal(creator, 1_000_000 ether);
        vm.deal(trader, 500_000 ether);
        midQuote.mint(creator, 500_000 ether);
        midQuote.mint(trader, 500_000 ether);
    }

    /*//////////////////////////////////////////////////////////////
                              TEST HELPERS
    //////////////////////////////////////////////////////////////*/

    function _hashCreatorSalt(address who, bytes32 userSalt) internal pure returns (bytes32 effectiveSalt) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, shl(96, who))
            mstore(add(ptr, 20), userSalt)
            effectiveSalt := keccak256(ptr, 52)
        }
    }

    function _mineClientSalt(address caller, uint256 startNonce)
        internal
        view
        returns (bytes32 userSalt, address predicted)
    {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = _hashCreatorSalt(caller, userSalt);
            predicted = VanityCloneLib.predictClone(address(memeImpl), effectiveSalt, address(factory));
            if (VanityCloneLib.hasSuffix(predicted, 0x901d, 0xffff)) {
                return (userSalt, predicted);
            }
        }
        revert("CLIENT_SALT_NOT_FOUND");
    }

    function _mineClientSaltForOrder(address caller, address quoteAsset, bool wantTokenLess, uint256 startNonce)
        internal
        view
        returns (bytes32 userSalt, address predicted)
    {
        for (uint256 i = startNonce; i < startNonce + 1_000_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = _hashCreatorSalt(caller, userSalt);
            predicted = VanityCloneLib.predictClone(address(memeImpl), effectiveSalt, address(factory));
            if (VanityCloneLib.hasSuffix(predicted, 0x901d, 0xffff) && ((predicted < quoteAsset) == wantTokenLess)) {
                return (userSalt, predicted);
            }
        }
        revert("ORDERED_SALT_NOT_FOUND");
    }

    function _minePreMinedSalt(uint256 startNonce) internal view returns (bytes32 userSalt, address predicted) {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            assembly ("memory-safe") {
                mstore(0x00, 0x5052454d494e4544)
                mstore(0x20, i)
                userSalt := keccak256(0x00, 0x40)
            }
            predicted = VanityCloneLib.predictClone(address(memeImpl), userSalt, address(factory));
            if (VanityCloneLib.hasSuffix(predicted, 0x901d, 0xffff)) {
                return (userSalt, predicted);
            }
        }
        revert("PREMINED_SALT_NOT_FOUND");
    }

    function _signSaltReservation(uint256 signerPk, bytes32 userSalt, address caller, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 structHash = keccak256(abi.encode(factory.SALT_RESERVATION_TYPEHASH(), userSalt, caller, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", factory.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _baseHypeParams(bytes32 userSalt) internal pure returns (LaunchParams memory p) {
        p = LaunchParams({
            name: "Pour Gold",
            symbol: "PGOLD",
            quoteAsset: address(0),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });
    }

    function _buildPoolKey(address token, address quoteAsset) internal view returns (PoolKey memory key) {
        bool tokenIs0 = token < quoteAsset;
        key = PoolKey({
            currency0: Currency.wrap(tokenIs0 ? token : quoteAsset),
            currency1: Currency.wrap(tokenIs0 ? quoteAsset : token),
            fee: 0,
            tickSpacing: factory.POOL_TICK_SPACING(),
            hooks: IHooks(address(hook))
        });
    }

    /*//////////////////////////////////////////////////////////////
                       REQUIRED CORE END-TO-END TESTS
    //////////////////////////////////////////////////////////////*/

    function test_launch_hype_pool_with_901d_vanity_and_zero_launch_fee() public {
        (bytes32 userSalt, address predicted) = _mineClientSalt(creator, 1);
        LaunchParams memory p = _baseHypeParams(userSalt);

        uint256 creatorBalBefore = creator.balance;
        vm.prank(creator);
        (address token, bytes32 poolId) = factory.launch(p);

        assertEq(token, predicted);
        assertEq(uint256(uint160(token)) & 0xffff, 0x901d);
        assertEq(creator.balance, creatorBalBefore, "launch must cost 0 HYPE");
        assertEq(factory.totalLaunches(), 1);
        assertEq(IERC20(token).balanceOf(address(factory)), 0, "factory must hold 0 tokens");

        uint256 deadDust = IERC20(token).balanceOf(factory.DEAD_ADDRESS());
        assertLe(deadDust, 100, "rounding dust must be <= 100 wei");
        assertEq(IERC20(token).balanceOf(address(poolManager)) + deadDust, MemeToken(token).FIXED_SUPPLY());
        assertTrue(hook.poolAuthorized(PoolId.wrap(poolId)));

        PoolKey memory key = _buildPoolKey(token, address(0));
        assertEq(PoolId.unwrap(key.toId()), poolId);

        // Execute a real native HYPE -> token buy swap right after launch.
        vm.prank(trader);
        swapRouter.swap{value: 5 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -5 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        assertGt(IERC20(token).balanceOf(trader), 0, "swap should deliver launched tokens");
    }

    function test_premined_eip712_salt_reservation_and_replay_rejection() public {
        (bytes32 userSalt, address predicted) = _minePreMinedSalt(1);
        uint256 deadline = block.timestamp + 300;
        bytes memory sig = _signSaltReservation(saltSignerPk, userSalt, creator, deadline);

        LaunchParams memory p = _baseHypeParams(userSalt);
        p.saltSig = sig;
        p.saltDeadline = deadline;

        // Wrong caller (front-runner) rejected.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        factory.launch(p);

        // Wrong signer rejected.
        LaunchParams memory badSignerParams = _baseHypeParams(userSalt);
        badSignerParams.saltSig = _signSaltReservation(0xDEAD1234, userSalt, creator, deadline);
        badSignerParams.saltDeadline = deadline;
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        factory.launch(badSignerParams);

        // Expired deadline rejected.
        LaunchParams memory expiredParams = _baseHypeParams(userSalt);
        expiredParams.saltSig = _signSaltReservation(saltSignerPk, userSalt, creator, block.timestamp - 1);
        expiredParams.saltDeadline = block.timestamp - 1;
        vm.prank(creator);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        factory.launch(expiredParams);

        // Valid reservation deploys exact pre-mined 0x...901d clone.
        vm.prank(creator);
        (address token,) = factory.launch(p);
        assertEq(token, predicted);
        assertEq(uint256(uint160(token)) & 0xffff, 0x901d);

        // Replaying the same salt reverts SaltAlreadyUsed.
        vm.prank(creator);
        vm.expectRevert(PourErrors.SaltAlreadyUsed.selector);
        factory.launch(p);
    }

    function test_atomic_dev_buy_exempt_from_sniper_tax_and_reverts_over_10pct_supply() public {
        (bytes32 userSalt,) = _mineClientSalt(creator, 100);
        LaunchParams memory p = _baseHypeParams(userSalt);
        p.totalFeeBps = 200;
        p.antiSniperEnabled = true;
        p.devBuyQuote = 10 ether;
        p.minDevTokensOut = 1 ether;

        // PoolManager starts with 0 native HYPE; LaunchFactory pre-settles devBuyQuote before swap so LaunchHook
        // routes fees physically without ERC-6909 deferral.
        assertEq(address(poolManager).balance, 0);

        vm.prank(creator);
        (address token, bytes32 poolId) = factory.launch{value: 10 ether}(p);

        uint256 devTokens = IERC20(token).balanceOf(creator);
        assertGt(devTokens, 0);
        assertLe(devTokens, factory.MAX_DEV_BUY_TOKENS());
        assertFalse(hook.devBuyBypass(PoolId.wrap(poolId)), "bypass must reset to false");
        assertEq(address(factory).balance, 0, "factory must not retain native HYPE");

        // Verify devBuy paid base 200 bps (0.2 HYPE total fee = 0.04 pour/arena/treasury + 0.16 creator) immediately.
        uint256 expectedTotalFee = (10 ether * 200) / 10_000;
        uint256 expectedProtocolFee = (expectedTotalFee * hook.PROTOCOL_FEE_BPS()) / 200;
        uint256 expectedCreatorFee = expectedTotalFee - expectedProtocolFee;
        assertEq(hook.pendingPoolCreatorFees(PoolId.wrap(poolId)), 0);
        assertEq(hook.tokenBuybackPending(token, address(0)), expectedCreatorFee);

        // Immediately at t=0, a sniper buying with the same 10 HYPE pays 9900 bps (99% fee) and gets ~1% output.
        PoolKey memory key = _buildPoolKey(token, address(0));
        vm.prank(trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        uint256 sniperTokens = IERC20(token).balanceOf(trader);
        assertGt(sniperTokens, 0);
        assertLt(sniperTokens * 50, devTokens, "sniper at t=0 must pay 99% fee vs devBuy 2%");

        // Dev buy exceeding 10% supply (100,000,000 tokens) must revert DevBuyExceedsCap.
        (bytes32 capSalt,) = _mineClientSalt(creator, 500_000);
        LaunchParams memory overCap = _baseHypeParams(capSalt);
        overCap.totalFeeBps = 200;
        overCap.antiSniperEnabled = true;
        overCap.devBuyQuote = 500_000 ether;

        vm.prank(creator);
        vm.expectRevert(PourErrors.DevBuyExceedsCap.selector);
        factory.launch{value: 500_000 ether}(overCap);
    }

    function test_montra_cto_verifies_registry_blocks_usdc_spoof_and_prevents_duplicate_cto() public {
        address verifiedOrigin = makeAddr("montraOrigin");
        address spoofUsdc = makeAddr("spoofUsdc");
        montraRegistry.setRegistered(verifiedOrigin, true);

        // Spoofed unregistered token (e.g. USDC) reverts InvalidMontraOrigin.
        (bytes32 salt1,) = _mineClientSalt(creator, 1);
        LaunchParams memory spoofParams = _baseHypeParams(salt1);
        spoofParams.ctoOriginAddress = spoofUsdc;

        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidMontraOrigin.selector);
        factory.launch(spoofParams);

        // Verified Montra origin succeeds and records CTO flags across factory & hook.
        LaunchParams memory ctoParams = _baseHypeParams(salt1);
        ctoParams.ctoOriginAddress = verifiedOrigin;

        vm.prank(creator);
        (address token, bytes32 poolId) = factory.launch(ctoParams);

        assertTrue(factory.ctoUsed(verifiedOrigin));
        assertEq(factory.tokenCtoOrigin(token), verifiedOrigin);
        (,,,,,,, bool isCto,,,,) = hook.poolConfigs(PoolId.wrap(poolId));
        assertTrue(isCto);

        // Second CTO claiming the same Montra origin reverts CtoAlreadyClaimed.
        (bytes32 salt2,) = _mineClientSalt(creator, 500_000);
        LaunchParams memory dupParams = _baseHypeParams(salt2);
        dupParams.ctoOriginAddress = verifiedOrigin;

        vm.prank(creator);
        vm.expectRevert(PourErrors.CtoAlreadyClaimed.selector);
        factory.launch(dupParams);
    }

    function test_erc20_quote_both_currency_orderings_and_all_five_vault_modes() public {
        // 1) Ordering A: token < quoteAsset (tokenIsCurrency0 == true), Mode A: HARD_ASSET_DIVIDEND
        {
            (bytes32 salt0,) = _mineClientSaltForOrder(creator, address(midQuote), true, 1);
            LaunchParams memory p = _baseHypeParams(salt0);
            p.quoteAsset = address(midQuote);
            p.vaultMode = VaultMode.HARD_ASSET_DIVIDEND;
            p.dividendRewardAsset = address(rewardAsset);
            p.devBuyQuote = 10 ether;
            p.minDevTokensOut = 1;

            vm.startPrank(creator);
            midQuote.approve(address(factory), 10 ether);
            (address token, bytes32 poolId) = factory.launch(p);
            vm.stopPrank();

            assertTrue(token < address(midQuote), "expected tokenIsCurrency0 == true");
            (,,,,,,,, bool tokenIs0,,,) = hook.poolConfigs(PoolId.wrap(poolId));
            assertTrue(tokenIs0);
            assertEq(IERC20(token).balanceOf(address(factory)), 0);
            assertLe(IERC20(token).balanceOf(factory.DEAD_ADDRESS()), 100);

            // Verify dividend vault exclusions include PoolManager, LaunchHook, LaunchFactory, and ZapRouter.
            assertTrue(dividendVault.isExcluded(token, address(poolManager)));
            assertTrue(dividendVault.isExcluded(token, address(hook)));
            assertTrue(dividendVault.isExcluded(token, address(factory)));
            assertTrue(dividendVault.isExcluded(token, address(zapRouter)));

            // Creator received devBuy tokens, so eligibleSupply == creator balance.
            (,,, uint256 eligibleSupply,,,,,, bool reg) = dividendVault.tokenStates(token);
            assertTrue(reg);
            assertEq(eligibleSupply, IERC20(token).balanceOf(creator));

            // Real trader swap on tokenIsCurrency0 == true pool (zeroForOne == false buys token).
            PoolKey memory key = _buildPoolKey(token, address(midQuote));
            vm.startPrank(trader);
            midQuote.approve(address(swapRouter), 20 ether);
            swapRouter.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: false, amountSpecified: -20 ether, sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
                }),
                ""
            );
            vm.stopPrank();
            assertGt(IERC20(token).balanceOf(trader), 0);
        }

        // 2) Ordering B: quoteAsset < token (tokenIsCurrency0 == false), Mode B: X_HANDLE_SOCIAL
        {
            (bytes32 salt1,) = _mineClientSaltForOrder(creator, address(midQuote), false, 1);
            LaunchParams memory p = _baseHypeParams(salt1);
            p.quoteAsset = address(midQuote);
            p.vaultMode = VaultMode.X_HANDLE_SOCIAL;
            p.xHandleHash = keccak256("pourprotocol");
            p.devBuyQuote = 10 ether;
            p.minDevTokensOut = 1;

            vm.startPrank(creator);
            midQuote.approve(address(factory), 10 ether);
            (address token, bytes32 poolId) = factory.launch(p);
            vm.stopPrank();

            assertTrue(token > address(midQuote), "expected tokenIsCurrency0 == false");
            (,,,,,,,, bool tokenIs0,,,) = hook.poolConfigs(PoolId.wrap(poolId));
            assertFalse(tokenIs0);
            assertEq(IERC20(token).balanceOf(address(factory)), 0);
            assertLe(IERC20(token).balanceOf(factory.DEAD_ADDRESS()), 100);

            PoolKey memory key = _buildPoolKey(token, address(midQuote));
            vm.startPrank(trader);
            midQuote.approve(address(swapRouter), 20 ether);
            swapRouter.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: true, amountSpecified: -20 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            vm.stopPrank();
            assertGt(IERC20(token).balanceOf(trader), 0);
        }

        // 3) Mode C: COMBO_50_50
        {
            (bytes32 saltC,) = _mineClientSalt(creator, 1_100_000);
            LaunchParams memory p = _baseHypeParams(saltC);
            p.vaultMode = VaultMode.COMBO_50_50;
            p.dividendRewardAsset = address(rewardAsset);
            p.xHandleHash = keccak256("combocreator");

            vm.prank(creator);
            (address token,) = factory.launch(p);

            (,,, uint256 eligibleBefore,,,,,, bool reg) = dividendVault.tokenStates(token);
            assertTrue(reg);
            assertEq(eligibleBefore, 0, "eligibleSupply must start at 0 before first buyer");

            PoolKey memory key = _buildPoolKey(token, address(0));
            vm.prank(trader);
            swapRouter.swap{value: 5 ether}(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: true, amountSpecified: -5 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            assertGt(IERC20(token).balanceOf(trader), 0);
        }

        // 4) Mode D: BUYBACK_BURN
        {
            (bytes32 saltD,) = _mineClientSalt(creator, 1_700_000);
            LaunchParams memory p = _baseHypeParams(saltD);
            p.vaultMode = VaultMode.BUYBACK_BURN;

            vm.prank(creator);
            (address token, bytes32 poolId) = factory.launch(p);

            PoolKey memory key = _buildPoolKey(token, address(0));
            vm.prank(trader);
            swapRouter.swap{value: 5 ether}(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: true, amountSpecified: -5 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            assertGt(hook.tokenBuybackPending(token, address(0)) + hook.pendingPoolCreatorFees(PoolId.wrap(poolId)), 0);
        }

        // 5) Mode E: TEAM_CTO_SPLIT
        {
            (bytes32 saltE,) = _mineClientSalt(creator, 2_300_000);
            LaunchParams memory p = _baseHypeParams(saltE);
            p.vaultMode = VaultMode.TEAM_CTO_SPLIT;
            p.teamSplits = new SplitRecipient[](2);
            p.teamSplits[0] = SplitRecipient({account: makeAddr("teamA"), bps: 6000});
            p.teamSplits[1] = SplitRecipient({account: makeAddr("teamB"), bps: 4000});

            vm.prank(creator);
            (address token, bytes32 poolId) = factory.launch(p);

            PoolKey memory key = _buildPoolKey(token, address(0));
            vm.prank(trader);
            swapRouter.swap{value: 5 ether}(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: true, amountSpecified: -5 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            if (hook.pendingPoolCreatorFees(PoolId.wrap(poolId)) > 0) {
                hook.flushPoolCreatorFees(PoolId.wrap(poolId));
            }
            assertGt(hook.teamClaimable(makeAddr("teamA"), address(0)), 0);
            assertGt(hook.teamClaimable(makeAddr("teamB"), address(0)), 0);
        }
    }

    function test_rejects_unaligned_or_out_of_bounds_ticks_and_hype_whype_loop() public {
        (bytes32 salt,) = _mineClientSalt(creator, 3_000_000);

        // 1) Redundant HYPE -> WHYPE dividend loop rejected.
        LaunchParams memory hypeToWhype = _baseHypeParams(salt);
        hypeToWhype.vaultMode = VaultMode.HARD_ASSET_DIVIDEND;
        hypeToWhype.quoteAsset = address(0);
        hypeToWhype.dividendRewardAsset = address(whype);
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(hypeToWhype);

        // 2) Redundant WHYPE -> HYPE dividend loop rejected.
        LaunchParams memory whypeToHype = _baseHypeParams(salt);
        whypeToHype.vaultMode = VaultMode.COMBO_50_50;
        whypeToHype.quoteAsset = address(whype);
        whypeToHype.dividendRewardAsset = address(0);
        whypeToHype.xHandleHash = keccak256("loop");
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(whypeToHype);

        // 3) Unaligned startTick (not multiple of 200) rejected.
        vm.prank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_100,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        factory.launch(_baseHypeParams(salt));

        // 4) Unaligned lpRangeTicks (not multiple of 200) rejected.
        vm.prank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_100,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        factory.launch(_baseHypeParams(salt));

        // 5) Out-of-bounds lower tick (< TickMath.MIN_TICK) rejected.
        vm.prank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -880_000,
                lpRangeTicks: 20_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        factory.launch(_baseHypeParams(salt));

        // 6) Out-of-bounds upper tick (> TickMath.MAX_TICK) when tokenIsCurrency0 == true rejected.
        (bytes32 token0Salt,) = _mineClientSaltForOrder(creator, address(midQuote), true, 3_000_000);
        vm.prank(governance);
        registry.setAssetConfig(
            address(midQuote),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -880_000,
                lpRangeTicks: 20_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        LaunchParams memory oobToken0 = _baseHypeParams(token0Salt);
        oobToken0.quoteAsset = address(midQuote);
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        factory.launch(oobToken0);
    }

    /*//////////////////////////////////////////////////////////////
                  SECURITY, WIRING & GOVERNANCE TESTS
    //////////////////////////////////////////////////////////////*/

    function test_constructor_and_zap_router_wiring_guards() public {
        address eoa = makeAddr("eoa");

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new LaunchFactory(
            eoa,
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            saltSigner,
            address(midQuote)
        );

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            eoa,
            address(whype),
            address(montraRegistry),
            governance,
            saltSigner,
            address(midQuote)
        );

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            address(0),
            saltSigner,
            address(midQuote)
        );

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            saltSigner,
            address(0)
        );

        // Fresh factory blocks launches until ZapRouter is wired once by deployer.
        LaunchFactory fresh = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            saltSigner,
            address(midQuote)
        );

        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        fresh.launch(_baseHypeParams(bytes32(uint256(1))));

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        fresh.setZapRouterOnce(address(zapRouter));

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        fresh.setZapRouterOnce(eoa);

        fresh.setZapRouterOnce(address(zapRouter));
        assertEq(fresh.zapRouter(), address(zapRouter));

        vm.expectRevert(PourErrors.ConfigLocked.selector);
        fresh.setZapRouterOnce(address(zapRouter));
    }

    function test_unlock_callback_rejects_unauthorized_and_unarmed_calls() public {
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.unlockCallback("");

        // Even PoolManager cannot enter unlockCallback when no devBuy is in flight.
        vm.prank(address(poolManager));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.unlockCallback("");
    }

    function test_governance_two_step_transfer_and_vanity_config_validation() public {
        address newGov = makeAddr("newGov");

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.transferGovernance(newGov);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.setSaltSigner(stranger);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.setVanityPattern(0x901d, 0xffff);

        vm.prank(governance);
        factory.transferGovernance(newGov);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        factory.acceptGovernance();

        vm.prank(newGov);
        factory.acceptGovernance();
        assertEq(factory.governance(), newGov);

        // Invalid vanity masks (0 or > uint160 max) revert InvalidVanitySuffix.
        vm.startPrank(newGov);
        vm.expectRevert(PourErrors.InvalidVanitySuffix.selector);
        factory.setVanityPattern(0x901d, 0);

        vm.expectRevert(PourErrors.InvalidVanitySuffix.selector);
        factory.setVanityPattern(0x901d, uint256(type(uint160).max) + 1);

        // Disabling saltSigner blocks pre-mined reservations cleanly.
        factory.setSaltSigner(address(0));
        vm.stopPrank();

        (bytes32 preSalt,) = _minePreMinedSalt(99);
        LaunchParams memory preParams = _baseHypeParams(preSalt);
        preParams.saltSig = _signSaltReservation(saltSignerPk, preSalt, creator, block.timestamp + 60);
        preParams.saltDeadline = block.timestamp + 60;

        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        factory.launch(preParams);
    }

    function test_parameter_validation_and_slippage_guards() public {
        (bytes32 salt,) = _mineClientSalt(creator, 4_000_000);

        // Empty name / symbol.
        LaunchParams memory p = _baseHypeParams(salt);
        p.name = "";
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.launch(p);

        p = _baseHypeParams(salt);
        p.symbol = "";
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.launch(p);

        // Overlong name (> 64 bytes) and symbol (> 16 bytes) revert.
        p = _baseHypeParams(salt);
        p.name = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // 65 bytes
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.launch(p);

        p = _baseHypeParams(salt);
        p.symbol = "AAAAAAAAAAAAAAAAA"; // 17 bytes
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.launch(p);

        // Invalid fee tier.
        p = _baseHypeParams(salt);
        p.totalFeeBps = 250;
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidFeeTier.selector);
        factory.launch(p);

        // Quote asset not enabled.
        p = _baseHypeParams(salt);
        p.quoteAsset = address(rewardAsset);
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotQuoteEnabled.selector);
        factory.launch(p);

        // Reward asset not enabled.
        p = _baseHypeParams(salt);
        p.vaultMode = VaultMode.HARD_ASSET_DIVIDEND;
        p.dividendRewardAsset = makeAddr("unregisteredReward");
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        // Missing xHandleHash for social mode.
        p = _baseHypeParams(salt);
        p.vaultMode = VaultMode.X_HANDLE_SOCIAL;
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.launch(p);

        // Invalid teamSplits sum.
        p = _baseHypeParams(salt);
        p.vaultMode = VaultMode.TEAM_CTO_SPLIT;
        p.teamSplits = new SplitRecipient[](1);
        p.teamSplits[0] = SplitRecipient({account: creator, bps: 9999});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        // Native msg.value mismatch (non-zero ETH on 0 devBuyQuote).
        p = _baseHypeParams(salt);
        vm.prank(creator);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        factory.launch{value: 1 ether}(p);

        // Non-zero msg.value on ERC-20 quote launch.
        p = _baseHypeParams(salt);
        p.quoteAsset = address(midQuote);
        vm.prank(creator);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        factory.launch{value: 1 ether}(p);

        // Unmined vanity suffix rejected cheaply before deploy.
        bytes32 badSalt = bytes32(uint256(7));
        bytes32 badEffective = _hashCreatorSalt(creator, badSalt);
        if (VanityCloneLib.hasSuffix(
                VanityCloneLib.predictClone(address(memeImpl), badEffective, address(factory)), 0x901d, 0xffff
            )) {
            badSalt = bytes32(uint256(8));
        }
        p = _baseHypeParams(badSalt);
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidVanitySuffix.selector);
        factory.launch(p);

        // Unrealistic minDevTokensOut reverts SlippageExceeded.
        p = _baseHypeParams(salt);
        p.devBuyQuote = 1 ether;
        p.minDevTokensOut = 50_000_000 ether;
        vm.prank(creator);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        factory.launch{value: 1 ether}(p);

        // Exact boundary metadata lengths (64-byte name, 16-byte symbol) succeed.
        p = _baseHypeParams(salt);
        p.name = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // 64 bytes
        p.symbol = "AAAAAAAAAAAAAAAA"; // 16 bytes
        vm.prank(creator);
        (address boundaryToken,) = factory.launch(p);
        assertEq(bytes(MemeToken(boundaryToken).name()).length, 64);
        assertEq(bytes(MemeToken(boundaryToken).symbol()).length, 16);
    }

    function test_pour_split_launch_validation_dividend_registration_and_immutability() public {
        address marketing = makeAddr("factoryPourMkt");
        address pourTreasury = makeAddr("factoryPourTrs");
        address kntq = factory.pourQuoteAsset();
        assertEq(kntq, address(midQuote));
        (bytes32 salt,) = _mineClientSalt(creator, 5_000_000);

        SplitRecipient[] memory validSplits = new SplitRecipient[](2);
        validSplits[0] = SplitRecipient({account: marketing, bps: factory.POUR_SPLIT_MARKETING_BPS()});
        validSplits[1] = SplitRecipient({account: pourTreasury, bps: factory.POUR_SPLIT_TREASURY_BPS()});

        // 1) Native HYPE quoteAsset with POUR_SPLIT reverts AssetNotRewardEnabled.
        LaunchParams memory p = _baseHypeParams(salt);
        p.vaultMode = VaultMode.POUR_SPLIT;
        p.dividendRewardAsset = address(0);
        p.teamSplits = validSplits;
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        // 2) Non-pourQuoteAsset (WHYPE) or mismatched dividendRewardAsset reverts AssetNotRewardEnabled.
        p.quoteAsset = address(whype);
        p.dividendRewardAsset = address(whype);
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        p.quoteAsset = kntq;
        p.dividendRewardAsset = address(0);
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        p.dividendRewardAsset = address(rewardAsset);
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        // 3) Wrong split counts (0, 1, 3) revert InvalidSplitBps.
        p.dividendRewardAsset = kntq;
        p.teamSplits = new SplitRecipient[](0);
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        p.teamSplits = new SplitRecipient[](1);
        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        p.teamSplits = new SplitRecipient[](3);
        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        p.teamSplits[1] = SplitRecipient({account: pourTreasury, bps: 1500});
        p.teamSplits[2] = SplitRecipient({account: creator, bps: 1000});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        // 4) Zero wallet addresses revert ZeroAddress.
        p.teamSplits = new SplitRecipient[](2);
        p.teamSplits[0] = SplitRecipient({account: address(0), bps: 1500});
        p.teamSplits[1] = SplitRecipient({account: pourTreasury, bps: 1500});
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        factory.launch(p);

        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        p.teamSplits[1] = SplitRecipient({account: address(0), bps: 1500});
        vm.prank(creator);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        factory.launch(p);

        // 4b) Identical marketing and treasury wallets revert InvalidSplitBps.
        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        p.teamSplits[1] = SplitRecipient({account: marketing, bps: 1500});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        // 5) Wrong bps revert InvalidSplitBps.
        p.teamSplits = new SplitRecipient[](2);
        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 2000});
        p.teamSplits[1] = SplitRecipient({account: pourTreasury, bps: 1000});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        p.teamSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        p.teamSplits[1] = SplitRecipient({account: pourTreasury, bps: 1499});
        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.launch(p);

        // 6) Disabled pourQuoteAsset dividend reward reverts AssetNotRewardEnabled.
        vm.prank(governance);
        registry.setAssetConfig(
            kntq,
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: false,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        p.teamSplits = validSplits;
        vm.prank(creator);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(p);

        // Re-enable pourQuoteAsset dividend reward and execute valid POUR_SPLIT launch.
        vm.prank(governance);
        registry.setAssetConfig(
            kntq,
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );

        vm.prank(creator);
        (address token, bytes32 poolId) = factory.launch(p);

        // Verify HardAssetDividendVault registration with quote == reward == pourQuoteAsset and all 4 exclusions.
        (address regQuote, address regReward,,,,,,,, bool reg) = dividendVault.tokenStates(token);
        assertTrue(reg);
        assertEq(regQuote, kntq);
        assertEq(regReward, kntq);
        assertTrue(dividendVault.isExcluded(token, address(poolManager)));
        assertTrue(dividendVault.isExcluded(token, address(hook)));
        assertTrue(dividendVault.isExcluded(token, address(factory)));
        assertTrue(dividendVault.isExcluded(token, address(zapRouter)));

        // Verify stored PoolConfig and immutable split wallets on LaunchHook.
        (, address storedQuote,,,,,,,, VaultMode storedMode, address storedReward,) =
            hook.poolConfigs(PoolId.wrap(poolId));
        assertEq(storedQuote, kntq);
        assertEq(uint8(storedMode), uint8(VaultMode.POUR_SPLIT));
        assertEq(storedReward, kntq);

        SplitRecipient[] memory storedSplits = hook.getTeamSplits(PoolId.wrap(poolId));
        assertEq(storedSplits.length, 2);
        assertEq(storedSplits[0].account, marketing);
        assertEq(storedSplits[0].bps, 1500);
        assertEq(storedSplits[1].account, pourTreasury);
        assertEq(storedSplits[1].bps, 1500);

        // Execute a real 10 KNTQ swap and verify exact 50/20/15/15 creator fee routing + multi-pair Arena accrual.
        bool tokenIsC0 = token < kntq;
        PoolKey memory key = _buildPoolKey(token, kntq);
        midQuote.mint(trader, 10 ether);
        vm.startPrank(trader, trader);
        midQuote.approve(address(swapRouter), 10 ether);
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: !tokenIsC0,
                amountSpecified: -10 ether,
                sqrtPriceLimitX96: !tokenIsC0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        vm.stopPrank();
        if (hook.pendingPoolCreatorFees(PoolId.wrap(poolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(poolId));
        }
        if (hook.pendingPourFees(kntq) > 0 || hook.pendingTreasuryFees(kntq) > 0) {
            hook.flushProtocolFees(kntq);
        }
        if (hook.pendingArenaAssetPot(kntq) > 0) {
            hook.flushArenaAssetPot(kntq);
        }

        // Unreferred 10 KNTQ swap at 200 bps (0.20 KNTQ):
        // protocol (0.04): 0.01 treasury, 0.011 arena (0.006 base + 0.005 unref), 0.019 pour buyback.
        // creator  (0.16): 0.08 burn, 0.032 KNTQ dividend, 0.024 marketing, 0.024 treasury.
        assertEq(pourBuybackVault.pendingErc20(kntq), 0.019 ether + 0.08 ether);
        assertEq(dailyArena.pendingAssetPot(kntq), 0.011 ether);
        (,,,, uint256 divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending, 0.032 ether);
        assertEq(hook.teamClaimable(marketing, kntq), 0.024 ether);
        assertEq(hook.teamClaimable(pourTreasury, kntq), 0.024 ether);
    }
}
