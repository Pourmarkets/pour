// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourAlphaVault} from "../src/PourAlphaVault.sol";
import {PourAlphaVaultFactory} from "../src/PourAlphaVaultFactory.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {
    IHardAssetDividendVaultClaim,
    ILaunchHookAlpha,
    IPourAlphaVault,
    IPourAlphaVaultFactory
} from "../src/interfaces/IPourAlphaVault.sol";
import {
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    IWHYPE,
    LaunchParams,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";
import {DeployPourAlphaVaults} from "../script/DeployPourAlphaVaults.s.sol";

contract MockAlphaERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockAlphaTaxERC20 is ERC20 {
    constructor() ERC20("Taxed KNTQ", "tKNTQ") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 burnAmt = value / 100;
            super._update(from, address(0), burnAmt);
            super._update(from, to, value - burnAmt);
        } else {
            super._update(from, to, value);
        }
    }
}

contract MockAlphaWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_WITHDRAW_FAIL");
    }
}

contract MockAlphaV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED");
    }
}

contract MockAlphaMontraRegistry is IMontraRegistry {
    function isRegistered(address) external pure override returns (bool) {
        return false;
    }
}

contract MockAlphaCreate2Deployer {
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

contract MockAlphaDividendVault is IHardAssetDividendVaultClaim {
    IERC20 public immutable kntq;
    mapping(address token => mapping(address holder => uint256)) public claimable;

    constructor(address kntq_) {
        kntq = IERC20(kntq_);
    }

    function setClaimable(address token, address holder, uint256 amount) external {
        claimable[token][holder] = amount;
    }

    function claim(address token) external override {
        uint256 amt = claimable[token][msg.sender];
        if (amt > 0) {
            claimable[token][msg.sender] = 0;
            require(kntq.transfer(msg.sender, amt), "DIV_XFER_FAIL");
        }
    }
}

contract MockAlphaLaunchHook is ILaunchHookAlpha {
    using PoolIdLibrary for PoolKey;

    mapping(address token => PoolId) public override tokenToPoolId;
    mapping(PoolId poolId => bool) public override poolAuthorized;
    mapping(PoolId poolId => PoolKey) private _poolKeys;
    mapping(PoolId poolId => PoolConfig) private _poolConfigs;

    function registerPool(
        PoolKey calldata key,
        address token,
        address quoteAsset,
        address creator,
        VaultMode vaultMode,
        address dividendRewardAsset,
        uint40 launchedAt
    ) external returns (PoolId poolId) {
        poolId = key.toId();
        tokenToPoolId[token] = poolId;
        poolAuthorized[poolId] = true;
        _poolKeys[poolId] = key;
        _poolConfigs[poolId] = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: creator,
            launchedAt: launchedAt,
            totalFeeBps: 100,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: Currency.unwrap(key.currency0) == token,
            vaultMode: vaultMode,
            dividendRewardAsset: dividendRewardAsset,
            xHandleHash: bytes32(0)
        });
    }

    function setPoolAuthorized(PoolId poolId, bool auth) external {
        poolAuthorized[poolId] = auth;
    }

    function poolKeys(PoolId poolId)
        external
        view
        override
        returns (Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing, IHooks hooks)
    {
        PoolKey memory k = _poolKeys[poolId];
        return (k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks);
    }

    function poolConfigs(PoolId poolId)
        external
        view
        override
        returns (
            address token,
            address quoteAsset,
            address creator,
            uint40 launchedAt,
            uint16 totalFeeBps,
            bool feeLocked,
            bool antiSniperEnabled,
            bool isCto,
            bool tokenIsCurrency0,
            VaultMode vaultMode,
            address dividendRewardAsset,
            bytes32 xHandleHash
        )
    {
        PoolConfig memory c = _poolConfigs[poolId];
        return (
            c.token,
            c.quoteAsset,
            c.creator,
            c.launchedAt,
            c.totalFeeBps,
            c.feeLocked,
            c.antiSniperEnabled,
            c.isCto,
            c.tokenIsCurrency0,
            c.vaultMode,
            c.dividendRewardAsset,
            c.xHandleHash
        );
    }
}

contract AlphaV4Helper is IUnlockCallback {
    IPoolManager public immutable poolManager;

    enum Action {
        ADD_LIQUIDITY,
        SWAP_EXACT_IN
    }

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    function addLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) external {
        poolManager.unlock(abi.encode(Action.ADD_LIQUIDITY, msg.sender, key, tickLower, tickUpper, liquidityDelta));
    }

    function swapExactIn(PoolKey calldata key, bool zeroForOne, uint256 amountIn, address recipient)
        external
        returns (uint256 amountOut)
    {
        bytes memory res = poolManager.unlock(
            abi.encode(Action.SWAP_EXACT_IN, msg.sender, key, zeroForOne, amountIn, recipient)
        );
        amountOut = abi.decode(res, (uint256));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        Action action = abi.decode(data, (Action));
        if (action == Action.ADD_LIQUIDITY) {
            (, address payer, PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) =
                abi.decode(data, (Action, address, PoolKey, int24, int24, int256));
            (BalanceDelta delta,) = poolManager.modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
                }),
                ""
            );
            _settleIfNeeded(key.currency0, payer, delta.amount0());
            _settleIfNeeded(key.currency1, payer, delta.amount1());
            return "";
        } else {
            (, address payer, PoolKey memory key, bool zeroForOne, uint256 amountIn, address recipient) =
                abi.decode(data, (Action, address, PoolKey, bool, uint256, address));
            BalanceDelta delta = poolManager.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -SafeCast.toInt256(amountIn),
                    sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
                }),
                ""
            );
            int128 d0 = delta.amount0();
            int128 d1 = delta.amount1();
            if (zeroForOne) {
                // forge-lint: disable-next-line(unsafe-typecast)
                _settleExact(key.currency0, payer, uint256(int256(-d0)));
                // forge-lint: disable-next-line(unsafe-typecast)
                uint256 out = uint256(int256(d1));
                poolManager.take(key.currency1, recipient, out);
                return abi.encode(out);
            } else {
                // forge-lint: disable-next-line(unsafe-typecast)
                _settleExact(key.currency1, payer, uint256(int256(-d1)));
                // forge-lint: disable-next-line(unsafe-typecast)
                uint256 out = uint256(int256(d0));
                poolManager.take(key.currency0, recipient, out);
                return abi.encode(out);
            }
        }
    }

    function _settleIfNeeded(Currency currency, address payer, int128 delta) internal {
        if (delta < 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            _settleExact(currency, payer, uint256(int256(-delta)));
        } else if (delta > 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            poolManager.take(currency, payer, uint256(int256(delta)));
        }
    }

    function _settleExact(Currency currency, address payer, uint256 amount) internal {
        poolManager.sync(currency);
        require(IERC20(Currency.unwrap(currency)).transferFrom(payer, address(poolManager), amount), "XFER_FAIL");
        require(poolManager.settle() == amount, "SETTLE_FAIL");
    }
}

contract PourAlphaVaultTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    IPoolManager internal poolManager;
    AlphaV4Helper internal v4Helper;
    MockAlphaERC20 internal kntq;
    MockAlphaERC20 internal otherQuote;
    MockAlphaWHYPE internal whype;
    MockAlphaV3Router internal v3Router;
    AssetRegistry internal registry;
    PourBuybackVault internal buybackVault;
    MockAlphaDividendVault internal dividendVault;
    MockAlphaLaunchHook internal mockHook;
    PourAlphaVault internal vaultImpl;
    PourAlphaVaultFactory internal factory;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal manager = makeAddr("manager");
    address internal operator = makeAddr("operator");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal whale = makeAddr("whale");
    address internal tokenCreator = makeAddr("tokenCreator");
    address internal lpProvider = makeAddr("lpProvider");

    MockAlphaERC20 internal kntqDivToken;
    PoolKey internal kntqDivKey;
    MockAlphaERC20 internal burnToken;
    PoolKey internal burnKey;
    MockAlphaERC20 internal hypeDivToken;
    PoolKey internal hypeDivKey;
    MockAlphaERC20 internal comboHypeToken;
    PoolKey internal comboHypeKey;
    MockAlphaERC20 internal pourSplitHypeToken;
    PoolKey internal pourSplitHypeKey;
    MockAlphaERC20 internal otherQuoteToken;
    PoolKey internal otherQuoteKey;

    function setUp() public {
        vm.warp(1_750_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        v4Helper = new AlphaV4Helper(poolManager);
        kntq = new MockAlphaERC20("Kinetiq", "KNTQ");
        otherQuote = new MockAlphaERC20("Other Quote", "OQ");
        whype = new MockAlphaWHYPE();
        v3Router = new MockAlphaV3Router();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(whype));
        buybackVault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            50 ether,
            300
        );
        dividendVault = new MockAlphaDividendVault(address(kntq));
        mockHook = new MockAlphaLaunchHook();
        vaultImpl = new PourAlphaVault();
        factory = new PourAlphaVaultFactory(
            address(vaultImpl),
            address(kntq),
            address(poolManager),
            address(mockHook),
            address(dividendVault),
            address(buybackVault),
            governance
        );

        kntq.mint(manager, 100_000 ether);
        kntq.mint(alice, 100_000 ether);
        kntq.mint(bob, 100_000 ether);
        kntq.mint(whale, 100_000 ether);
        kntq.mint(lpProvider, 10_000_000 ether);
        otherQuote.mint(lpProvider, 10_000_000 ether);

        vm.prank(lpProvider);
        kntq.approve(address(v4Helper), type(uint256).max);
        vm.prank(lpProvider);
        otherQuote.approve(address(v4Helper), type(uint256).max);
        vm.prank(whale);
        kntq.approve(address(v4Helper), type(uint256).max);

        (kntqDivToken, kntqDivKey) = _deployAndRegisterPool(
            "KNTQ Div", "KDIV", address(kntq), VaultMode.HARD_ASSET_DIVIDEND, address(kntq), tokenCreator
        );
        (burnToken, burnKey) =
            _deployAndRegisterPool("Burn Meme", "BRN", address(kntq), VaultMode.BUYBACK_BURN, address(0), tokenCreator);
        (hypeDivToken, hypeDivKey) = _deployAndRegisterPool(
            "HYPE Div", "HDIV", address(kntq), VaultMode.HARD_ASSET_DIVIDEND, address(0), tokenCreator
        );
        (comboHypeToken, comboHypeKey) = _deployAndRegisterPool(
            "Combo HYPE", "CHYP", address(kntq), VaultMode.COMBO_50_50, address(0), tokenCreator
        );
        (pourSplitHypeToken, pourSplitHypeKey) = _deployAndRegisterPool(
            "Pour Split HYPE", "PSHY", address(kntq), VaultMode.POUR_SPLIT, address(0), tokenCreator
        );
        (otherQuoteToken, otherQuoteKey) = _deployAndRegisterPool(
            "Other Quote Token", "OQT", address(otherQuote), VaultMode.BUYBACK_BURN, address(0), tokenCreator
        );

        vm.warp(block.timestamp + 120);
    }

    function _deployAndRegisterPool(
        string memory name_,
        string memory sym_,
        address quoteAsset,
        VaultMode mode,
        address rewardAsset,
        address creator_
    ) internal returns (MockAlphaERC20 token, PoolKey memory key) {
        token = new MockAlphaERC20(name_, sym_);
        token.mint(lpProvider, 10_000_000 ether);
        vm.prank(lpProvider);
        token.approve(address(v4Helper), type(uint256).max);

        (address c0, address c1) =
            address(token) < quoteAsset ? (address(token), quoteAsset) : (quoteAsset, address(token));
        key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(0));
        vm.prank(lpProvider);
        v4Helper.addLiquidity(key, -60_000, 60_000, 10_000 ether);
        mockHook.registerPool(key, address(token), quoteAsset, creator_, mode, rewardAsset, uint40(block.timestamp));
    }

    function _createDefaultVault(bool isAiAgent, address op, uint256 seed) internal returns (PourAlphaVault vault) {
        vm.startPrank(manager);
        kntq.approve(address(factory), seed);
        address addr = factory.createVault("Alpha Test Vault", isAiAgent, op, seed, 2500, 1500, 60);
        vm.stopPrank();
        vault = PourAlphaVault(addr);
    }

    function _pumpPoolPrice(PoolKey memory key, uint256 kntqIn) internal {
        bool zeroForOne = Currency.unwrap(key.currency0) == address(kntq);
        vm.prank(whale);
        v4Helper.swapExactIn(key, zeroForOne, kntqIn, whale);
    }

    function _dumpPoolPrice(PoolKey memory key, MockAlphaERC20 token, uint256 tokenIn) internal {
        token.mint(whale, tokenIn);
        vm.prank(whale);
        token.approve(address(v4Helper), tokenIn);
        bool zeroForOne = Currency.unwrap(key.currency0) == address(token);
        vm.prank(whale);
        v4Helper.swapExactIn(key, zeroForOne, tokenIn, whale);
    }

    function test_FactoryGovernanceAndCreationValidation() public {
        // Implementation is permanently locked.
        vm.expectRevert(IPourAlphaVault.AlreadyInitialized.selector);
        vaultImpl.initialize(
            manager,
            address(factory),
            address(kntq),
            address(poolManager),
            address(mockHook),
            address(dividendVault),
            address(buybackVault),
            "Impl",
            false,
            operator,
            100 ether,
            2500,
            1500,
            60
        );

        // Two-step governance transfer.
        address nextGov = makeAddr("nextGov");
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVaultFactory.Unauthorized.selector);
        factory.transferGovernance(nextGov);

        vm.prank(governance);
        factory.transferGovernance(nextGov);
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVaultFactory.Unauthorized.selector);
        factory.acceptGovernance();
        vm.prank(nextGov);
        factory.acceptGovernance();
        assertEq(factory.governance(), nextGov);

        // Pause creation blocks new vaults.
        vm.prank(nextGov);
        factory.setCreationPaused(true);
        vm.startPrank(manager);
        kntq.approve(address(factory), 100 ether);
        vm.expectRevert(IPourAlphaVaultFactory.CreationPaused.selector);
        factory.createVault("Paused", false, operator, 100 ether, 2500, 1500, 60);
        vm.stopPrank();
        vm.prank(nextGov);
        factory.setCreationPaused(false);

        // Bounds validation.
        vm.startPrank(manager);
        kntq.approve(address(factory), 1000 ether);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("", false, operator, 100 ether, 2500, 1500, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault(
            "1234567890123456789012345678901234567890123456789", false, operator, 100 ether, 2500, 1500, 60
        );
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("TooSmall", false, operator, 99 ether, 2500, 1500, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("LowWt", false, operator, 100 ether, 499, 1500, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("HighWt", false, operator, 100 ether, 2501, 1500, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("LowDD", false, operator, 100 ether, 2500, 499, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("HighDD", false, operator, 100 ether, 2500, 3001, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidParams.selector);
        factory.createVault("LowAge", false, operator, 100 ether, 2500, 1500, 59);
        // Mechanical [AI] enforcement.
        vm.expectRevert(IPourAlphaVaultFactory.InvalidAiOperator.selector);
        factory.createVault("AiZeroOp", true, address(0), 100 ether, 2500, 1500, 60);
        vm.expectRevert(IPourAlphaVaultFactory.InvalidAiOperator.selector);
        factory.createVault("AiSelfOp", true, manager, 100 ether, 2500, 1500, 60);
        vm.stopPrank();

        // Fee-on-transfer seed reverts.
        MockAlphaTaxERC20 taxToken = new MockAlphaTaxERC20();
        taxToken.mint(manager, 500 ether);
        PourAlphaVaultFactory taxFactory = new PourAlphaVaultFactory(
            address(vaultImpl),
            address(taxToken),
            address(poolManager),
            address(mockHook),
            address(dividendVault),
            address(buybackVault),
            governance
        );
        vm.startPrank(manager);
        taxToken.approve(address(taxFactory), 200 ether);
        vm.expectRevert(IPourAlphaVaultFactory.ExactTransferRequired.selector);
        taxFactory.createVault("TaxVault", false, operator, 100 ether, 2500, 1500, 60);
        vm.stopPrank();

        // Valid creation.
        PourAlphaVault vault = _createDefaultVault(true, operator, 250 ether);
        assertTrue(factory.isVault(address(vault)));
        assertEq(factory.vaultCount(), 1);
        assertEq(factory.vaultAt(0), address(vault));
        assertEq(vault.manager(), manager);
        assertEq(vault.operator(), operator);
        assertTrue(vault.isAiAgent());
        assertEq(vault.tradingKntq(), 250 ether);
        assertEq(vault.totalShares(), 250 ether);
        assertEq(vault.highWaterMarkNavPerShare(), 1e18);
    }

    function test_AiEnforcementAndSetOperator() public {
        PourAlphaVault aiVault = _createDefaultVault(true, operator, 100 ether);

        // Manager cannot trade on [AI] vault.
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.Unauthorized.selector);
        aiVault.trade(address(burnToken), true, 10 ether, 1, block.timestamp + 60);

        // Manager cannot set operator to zero or self on [AI] vault.
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.InvalidAiOperator.selector);
        aiVault.setOperator(address(0));
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.InvalidAiOperator.selector);
        aiVault.setOperator(manager);

        // Valid operator rotation works.
        address newOp = makeAddr("newOp");
        vm.prank(manager);
        aiVault.setOperator(newOp);
        assertEq(aiVault.operator(), newOp);

        // Old operator rejected, new operator succeeds.
        vm.prank(operator);
        vm.expectRevert(IPourAlphaVault.Unauthorized.selector);
        aiVault.trade(address(burnToken), true, 10 ether, 1, block.timestamp + 60);
        vm.prank(newOp);
        aiVault.trade(address(burnToken), true, 10 ether, 1, block.timestamp + 60);
        assertGt(burnToken.balanceOf(address(aiVault)), 0);

        // Human vault allows both manager and operator.
        PourAlphaVault humanVault = _createDefaultVault(false, operator, 100 ether);
        vm.prank(manager);
        humanVault.trade(address(burnToken), true, 10 ether, 1, block.timestamp + 60);
        vm.prank(operator);
        humanVault.trade(address(kntqDivToken), true, 10 ether, 1, block.timestamp + 60);
        assertEq(humanVault.tradeCount(), 2);
    }

    function test_DividendGuardrailsAndAutoCompound() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 200 ether);

        // Reject HYPE-dividend tokens across HARD_ASSET_DIVIDEND, COMBO_50_50, and POUR_SPLIT.
        vm.startPrank(manager);
        vm.expectRevert(IPourAlphaVault.UnsupportedDividendAsset.selector);
        vault.trade(address(hypeDivToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.UnsupportedDividendAsset.selector);
        vault.trade(address(comboHypeToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.UnsupportedDividendAsset.selector);
        vault.trade(address(pourSplitHypeToken), true, 10 ether, 1, block.timestamp + 60);

        // Reject non-KNTQ quote asset & unauthorized pool.
        vm.expectRevert(IPourAlphaVault.UnsupportedQuoteAsset.selector);
        vault.trade(address(otherQuoteToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.PoolNotAuthorized.selector);
        vault.trade(makeAddr("unknownToken"), true, 10 ether, 1, block.timestamp + 60);

        // Accept KNTQ-dividend and BUYBACK_BURN KNTQ-pair tokens.
        vault.trade(address(kntqDivToken), true, 20 ether, 1, block.timestamp + 60);
        vault.trade(address(burnToken), true, 20 ether, 1, block.timestamp + 60);
        vm.stopPrank();

        assertEq(vault.tradingKntq(), 160 ether);
        assertEq(vault.getOpenPositions().length, 2);

        // Harvest KNTQ dividend auto-compounds directly into tradingKntq & dayStartEquityKntq.
        kntq.mint(address(dividendVault), 15 ether);
        dividendVault.setClaimable(address(kntqDivToken), address(vault), 15 ether);
        uint256 dayStartBefore = vault.dayStartEquityKntq();
        vm.prank(alice); // permissionless
        vault.harvestDividends(address(kntqDivToken));
        assertEq(vault.tradingKntq(), 175 ether);
        assertEq(vault.dayStartEquityKntq(), dayStartBefore + 15 ether);
    }

    function test_TradeAntiSelfRugAgeWeightAndMaxPositions() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 1000 ether);

        // Anti-self-rug: creator == manager or creator == operator reverts.
        (MockAlphaERC20 mgrToken,) =
            _deployAndRegisterPool("MgrRug", "MRUG", address(kntq), VaultMode.BUYBACK_BURN, address(0), manager);
        (MockAlphaERC20 opToken,) =
            _deployAndRegisterPool("OpRug", "ORUG", address(kntq), VaultMode.BUYBACK_BURN, address(0), operator);
        (MockAlphaERC20 youngToken,) =
            _deployAndRegisterPool("Young", "YNG", address(kntq), VaultMode.BUYBACK_BURN, address(0), tokenCreator);

        vm.startPrank(manager);
        vm.expectRevert(IPourAlphaVault.SelfCreatedTokenForbidden.selector);
        vault.trade(address(mgrToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.SelfCreatedTokenForbidden.selector);
        vault.trade(address(opToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.TokenTooYoung.selector);
        vault.trade(address(youngToken), true, 10 ether, 1, block.timestamp + 60);
        vm.expectRevert(IPourAlphaVault.DeadlineExpired.selector);
        vault.trade(address(burnToken), true, 10 ether, 1, block.timestamp - 1);

        // maxTokenWeightBps = 25% of 1000 = 250 KNTQ.
        vm.expectRevert(IPourAlphaVault.MaxTokenWeightExceeded.selector);
        vault.trade(address(burnToken), true, 251 ether, 1, block.timestamp + 60);

        // MAX_OPEN_POSITIONS = 8.
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + 120);
        for (uint256 i; i < 8; ++i) {
            (MockAlphaERC20 tok,) = _deployAndRegisterPool(
                string.concat("Tok", vm.toString(i)),
                string.concat("T", vm.toString(i)),
                address(kntq),
                VaultMode.BUYBACK_BURN,
                address(0),
                tokenCreator
            );
            uint256 t = vm.getBlockTimestamp() + 60;
            vm.warp(t);
            vm.prank(manager);
            vault.trade(address(tok), true, 10 ether, 1, t + 60);
        }
        assertEq(vault.getOpenPositions().length, 8);
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.MaxOpenPositionsReached.selector);
        vault.trade(address(burnToken), true, 10 ether, 1, vm.getBlockTimestamp() + 60);

        // Direct unlockCallback spoof fails.
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVault.Unauthorized.selector);
        vault.unlockCallback("");
    }

    function test_PendingDepositsSegregatedAndTenXCapacityCap() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 100 ether);

        // Alice queues 1,200 KNTQ (cap is 10x * 100 = 1,000 total -> 900 remaining).
        vm.startPrank(alice);
        kntq.approve(address(vault), 1200 ether);
        vm.expectRevert(IPourAlphaVault.DepositBelowMinimum.selector);
        vault.requestDeposit(9 ether);
        vault.requestDeposit(1200 ether);
        vm.stopPrank();

        assertEq(vault.totalPendingDepositsKntq(), 1200 ether);
        assertEq(vault.tradingKntq(), 100 ether);

        // Manager cannot touch pending deposits during trade().
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.InsufficientTradingKntq.selector);
        vault.trade(address(burnToken), true, 101 ether, 1, block.timestamp + 60);

        // Cannot settle epoch while a position is open.
        vm.prank(manager);
        vault.trade(address(burnToken), true, 20 ether, 1, block.timestamp + 60);
        assertFalse(vault.canSettleEpoch());
        vm.expectRevert(IPourAlphaVault.PositionsStillOpen.selector);
        vault.settleEpoch();

        // Close position back to flat.
        uint256 heldBurn = burnToken.balanceOf(address(vault));
        vm.prank(manager);
        vault.trade(address(burnToken), false, heldBurn, 1, block.timestamp + 60);
        assertTrue(vault.canSettleEpoch());

        // Settle epoch: Alice fills up to 10x cap, excess remains pending & cancellable.
        uint256 tradingBefore = vault.tradingKntq();
        uint256 maxAllowed = tradingBefore * 10;
        uint256 expectedFill = maxAllowed - tradingBefore;
        vault.settleEpoch();

        assertEq(vault.tradingKntq(), maxAllowed);
        assertEq(vault.pendingDepositKntq(alice), 1200 ether - expectedFill);
        assertEq(vault.totalPendingDepositsKntq(), 1200 ether - expectedFill);
        assertEq(vault.shareUnlockAt(alice), block.timestamp + vault.LOCKUP_DURATION());

        // Manager top-up queued BEHIND capped Alice still settles and expands capacity.
        vm.startPrank(manager);
        kntq.approve(address(vault), 100 ether);
        vault.requestDeposit(100 ether);
        vm.stopPrank();

        vault.settleEpoch(); // visits Alice (0 cap -> rotated), visits manager (fills 100 -> raises cap by 900)
        assertEq(vault.pendingDepositKntq(manager), 0);
        vault.settleEpoch(); // now fills Alice's remainder
        assertEq(vault.pendingDepositKntq(alice), 0);

        // Test cancelDeposit on a fresh pending deposit.
        vm.startPrank(bob);
        kntq.approve(address(vault), 50 ether);
        vault.requestDeposit(50 ether);
        uint256 bobBefore = kntq.balanceOf(bob);
        vault.cancelDeposit();
        vm.stopPrank();
        assertEq(kntq.balanceOf(bob) - bobBefore, 50 ether);
        assertEq(vault.pendingDepositKntq(bob), 0);
        assertEq(vault.totalPendingDepositsKntq(), 0);
    }

    function test_DailyDrawdownAutoPauseAndResume() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 1000 ether);

        // Buy 250 KNTQ of burnToken, whale dumps price heavily (keeping pool inside liquidity range), operator sells -> >= 15% drawdown.
        vm.prank(operator);
        vault.trade(address(burnToken), true, 250 ether, 1, block.timestamp + 60);
        _dumpPoolPrice(burnKey, burnToken, 7000 ether);

        uint256 bal = burnToken.balanceOf(address(vault));
        vm.prank(operator);
        vault.trade(address(burnToken), false, bal, 1, block.timestamp + 60);

        assertTrue(vault.operatorPaused());
        vm.prank(operator);
        vm.expectRevert(IPourAlphaVault.OperatorPaused.selector);
        vault.trade(address(kntqDivToken), true, 10 ether, 1, block.timestamp + 60);

        // Only manager can resumeOperator.
        vm.prank(operator);
        vm.expectRevert(IPourAlphaVault.Unauthorized.selector);
        vault.resumeOperator();

        vm.prank(manager);
        vault.resumeOperator();
        assertFalse(vault.operatorPaused());
        assertEq(vault.dayStartEquityKntq(), vault.tradingKntq());

        vm.prank(operator);
        vault.trade(address(kntqDivToken), true, 10 ether, 1, block.timestamp + 60);
        assertEq(vault.getOpenPositions().length, 1);
    }

    function test_HighWaterMarkFeeSplitToManagerAndBuybackVault() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 1000 ether);

        // Realize a profit via buy -> whale pumps -> sell.
        vm.prank(manager);
        vault.trade(address(burnToken), true, 200 ether, 1, block.timestamp + 60);
        _pumpPoolPrice(burnKey, 4000 ether);
        uint256 heldBurn = burnToken.balanceOf(address(vault));
        vm.prank(manager);
        vault.trade(address(burnToken), false, heldBurn, 1, block.timestamp + 60);

        uint256 tradingProfitState = vault.tradingKntq();
        assertGt(tradingProfitState, 1000 ether);
        uint256 profit = tradingProfitState - 1000 ether;

        uint256 buybackBefore = buybackVault.pendingErc20(address(kntq));
        vault.settleEpoch();

        uint256 managerFee = vault.managerFeeClaimable();
        uint256 burnFee = buybackVault.pendingErc20(address(kntq)) - buybackBefore;
        // 15% manager + 5% burn = 20% total (within rounding wei from virtual shares).
        assertApproxEqAbs(managerFee, (profit * 1500) / 10_000, 1e6);
        assertApproxEqAbs(burnFee, (profit * 500) / 10_000, 1e6);
        assertEq(kntq.balanceOf(address(buybackVault)), buybackBefore + burnFee);

        uint256 hwmAfterWin = vault.highWaterMarkNavPerShare();
        // Second settle at same NAV charges 0 fees and HWM does not decrease.
        vault.settleEpoch();
        assertEq(vault.managerFeeClaimable(), managerFee);
        assertEq(buybackVault.pendingErc20(address(kntq)) - buybackBefore, burnFee);
        assertGe(vault.highWaterMarkNavPerShare(), hwmAfterWin);

        // Non-manager cannot claim manager fees.
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVault.Unauthorized.selector);
        vault.claimManagerFees();

        uint256 mgrBalBefore = kntq.balanceOf(manager);
        vm.prank(manager);
        uint256 claimed = vault.claimManagerFees();
        assertEq(claimed, managerFee);
        assertEq(kntq.balanceOf(manager) - mgrBalBefore, managerFee);
        assertEq(vault.managerFeeClaimable(), 0);

        // Realize a loss below HWM -> 0% fee.
        vm.prank(manager);
        vault.trade(address(kntqDivToken), true, 100 ether, 1, block.timestamp + 60);
        _dumpPoolPrice(kntqDivKey, kntqDivToken, 4000 ether);
        uint256 heldDiv = kntqDivToken.balanceOf(address(vault));
        vm.prank(manager);
        vault.trade(address(kntqDivToken), false, heldDiv, 1, block.timestamp + 60);
        vault.settleEpoch();
        assertEq(vault.managerFeeClaimable(), 0);
        assertEq(buybackVault.pendingErc20(address(kntq)) - buybackBefore, burnFee);
        assertEq(vault.highWaterMarkNavPerShare(), hwmAfterWin);
    }

    function test_LockupManagerTenPercentFloorAndClaimRedeem() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 100 ether);

        vm.startPrank(alice);
        kntq.approve(address(vault), 400 ether);
        vault.requestDeposit(400 ether);
        vm.stopPrank();
        vault.settleEpoch();

        uint256 aliceShares = vault.sharesOf(alice);
        assertEq(aliceShares, 400 ether);

        // 24h lockup enforced.
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVault.SharesLocked.selector);
        vault.requestRedeem(aliceShares);

        vm.warp(vm.getBlockTimestamp() + 24 hours);

        // Manager currently has 100/500 = 20%. Redeeming 60 leaves 40/440 = 9.09% < 10% -> reverts.
        vm.prank(manager);
        vm.expectRevert(IPourAlphaVault.ManagerFloorViolated.selector);
        vault.requestRedeem(60 ether);

        // Redeeming 50 leaves 50/450 = 11.1% >= 10% -> allowed.
        vm.prank(manager);
        vault.requestRedeem(50 ether);
        vm.prank(manager);
        vault.cancelRedeem();
        assertEq(vault.sharesOf(manager), 100 ether);

        // Alice requests partial redeem, adds more later without resetting timestamp.
        vm.prank(alice);
        vault.requestRedeem(100 ether);
        uint256 reqAt = vault.redeemRequestedAt(alice);
        vm.warp(vm.getBlockTimestamp() + 10 hours);
        vm.prank(alice);
        vault.requestRedeem(100 ether);
        assertEq(vault.redeemRequestedAt(alice), reqAt);

        // Settle and claimRedeem.
        vault.settleEpoch();
        assertEq(vault.pendingRedeemShares(alice), 0);
        uint256 expectedClaim = vault.claimableRedeemKntq(alice);
        assertApproxEqAbs(expectedClaim, 200 ether, 1e6);

        uint256 aliceBefore = kntq.balanceOf(alice);
        vm.prank(alice);
        uint256 out = vault.claimRedeem();
        assertEq(out, expectedClaim);
        assertEq(kntq.balanceOf(alice) - aliceBefore, expectedClaim);
        assertEq(vault.totalClaimableRedeemKntq(), 0);
    }

    function test_EmergencyProRataRedeemWithOpenPositions() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 500 ether);

        vm.startPrank(alice);
        kntq.approve(address(vault), 500 ether);
        vault.requestDeposit(500 ether);
        vm.stopPrank();
        vault.settleEpoch();

        vm.warp(vm.getBlockTimestamp() + 24 hours);
        // Open two positions so settleEpoch() is blocked.
        uint256 tNow = vm.getBlockTimestamp();
        vm.startPrank(manager);
        vault.trade(address(burnToken), true, 200 ether, 1, tNow + 60);
        vault.trade(address(kntqDivToken), true, 200 ether, 1, tNow + 60);
        vm.stopPrank();

        uint256 aliceShares = vault.sharesOf(alice);
        vm.prank(alice);
        vault.requestRedeem(aliceShares);

        // Cannot escape before 48h.
        vm.warp(vm.getBlockTimestamp() + 48 hours - 1);
        vm.prank(alice);
        vm.expectRevert(IPourAlphaVault.EmergencyExitNotReady.selector);
        vault.emergencyProRataRedeem();

        vm.warp(vm.getBlockTimestamp() + 1);
        uint256 vaultKntqBefore = vault.tradingKntq();
        uint256 vaultBurnBefore = burnToken.balanceOf(address(vault));
        uint256 vaultDivBefore = kntqDivToken.balanceOf(address(vault));
        uint256 totalBefore = vault.totalShares();
        uint256 aliceKntqBefore = kntq.balanceOf(alice);

        vm.prank(alice);
        vault.emergencyProRataRedeem();

        uint256 expectedKntq = (vaultKntqBefore * aliceShares) / totalBefore;
        uint256 expectedBurn = (vaultBurnBefore * aliceShares) / totalBefore;
        uint256 expectedDiv = (vaultDivBefore * aliceShares) / totalBefore;
        assertEq(kntq.balanceOf(alice) - aliceKntqBefore, expectedKntq);
        assertEq(burnToken.balanceOf(alice), expectedBurn);
        assertEq(kntqDivToken.balanceOf(alice), expectedDiv);
        assertEq(vault.totalShares(), totalBefore - aliceShares);
        assertEq(vault.tradingKntq(), vaultKntqBefore - expectedKntq);
        assertEq(vault.getOpenPositions().length, 2);
        // Remaining holder (manager) keeps exact half of cost basis and tokens.
        assertApproxEqAbs(vault.totalOpenCostBasisKntq(), 200 ether, 1);
        assertEq(vault.navPerShare(), 6e17); // 300 KNTQ liquid / 500 shares = 0.6 KNTQ/share
    }

    function deployRealStackHelper()
        external
        returns (
            LaunchHook realHook,
            LaunchFactory realFactory,
            HardAssetDividendVault realDivVault,
            PourBuybackVault realBuyback,
            MemeToken memeImpl
        )
    {
        MockAlphaWHYPE hWhype = new MockAlphaWHYPE();
        MockAlphaV3Router hV3 = new MockAlphaV3Router();
        MockAlphaMontraRegistry montra = new MockAlphaMontraRegistry();
        ReferralVault refVault = new ReferralVault();
        SocialFeeVault socVault = new SocialFeeVault(governance, makeAddr("attestor"));
        HardAssetFiller filler = new HardAssetFiller(governance, makeAddr("treasury"), keeper);
        realDivVault = new HardAssetDividendVault(
            governance, keeper, address(registry), address(poolManager), address(hV3), address(hWhype), address(filler)
        );
        DailyArena arena = new DailyArena(governance, keeper, address(registry), address(poolManager), address(filler));
        realBuyback = new PourBuybackVault(
            governance, keeper, address(registry), address(poolManager), address(hV3), address(hWhype), 50 ether, 300
        );
        memeImpl = new MemeToken();
        MockAlphaCreate2Deployer c2 = new MockAlphaCreate2Deployer();

        bytes memory initCode = abi.encodePacked(
            type(LaunchHook).creationCode,
            abi.encode(
                address(poolManager),
                address(registry),
                address(refVault),
                address(socVault),
                address(realDivVault),
                address(arena),
                address(realBuyback),
                makeAddr("treasury"),
                governance,
                keeper,
                address(this)
            )
        );
        bytes32 initHash = keccak256(initCode);
        bytes32 salt;
        for (uint256 i; i < 200_000; ++i) {
            if ((uint160(c2.predict(bytes32(i), initHash)) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                salt = bytes32(i);
                break;
            }
        }
        realHook = LaunchHook(payable(c2.deploy(salt, initCode)));
        ZapRouter zap = new ZapRouter(address(poolManager), address(realHook), address(hV3), address(hWhype));
        realFactory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(realHook),
            address(realDivVault),
            address(memeImpl),
            address(hWhype),
            address(montra),
            governance,
            address(0),
            address(kntq)
        );

        realFactory.setZapRouterOnce(address(zap));
        realHook.setLaunchFactoryOnce(address(realFactory));
        realHook.setZapRouterOnce(address(zap));
        refVault.setHookOnce(address(realHook));
        socVault.setHookOnce(address(realHook));
        realDivVault.setFactoryAndHookOnce(address(realFactory), address(realHook));
        arena.setHookOnce(address(realHook));
        realBuyback.setHookOnce(address(realHook));
        filler.setDividendVaultOnce(address(realDivVault));

        vm.prank(governance);
        registry.setAssetConfig(
            address(kntq),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 10_000 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
    }

    function test_TradeAgainstRealLaunchHookKntqPool() public {
        (
            LaunchHook realHook,
            LaunchFactory realFactory,
            HardAssetDividendVault realDivVault,
            PourBuybackVault realBuyback,
            MemeToken memeImpl
        ) = this.deployRealStackHelper();

        bytes32 userSalt;
        for (uint256 i = 1; i < 500_000; ++i) {
            bytes32 cand = bytes32(i);
            bytes32 eff;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore(ptr, shl(96, sload(tokenCreator.slot)))
                mstore(add(ptr, 20), cand)
                eff := keccak256(ptr, 52)
            }
            address pred = VanityCloneLib.predictClone(address(memeImpl), eff, address(realFactory));
            if ((uint160(pred) & VanityCloneLib.DEFAULT_VANITY_MASK) == VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                userSalt = cand;
                break;
            }
        }

        vm.prank(tokenCreator);
        (address liveMeme,) = realFactory.launch(
            LaunchParams({
                name: "Live KNTQ Meme",
                symbol: "LKM",
                quoteAsset: address(kntq),
                totalFeeBps: 200,
                antiSniperEnabled: false,
                vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                dividendRewardAsset: address(kntq),
                xHandleHash: bytes32(0),
                teamSplits: new SplitRecipient[](0),
                ctoOriginAddress: address(0),
                userSalt: userSalt,
                saltSig: "",
                saltDeadline: 0,
                devBuyQuote: 0,
                minDevTokensOut: 0
            })
        );

        PourAlphaVaultFactory liveAlphaFactory = new PourAlphaVaultFactory(
            address(vaultImpl),
            address(kntq),
            address(poolManager),
            address(realHook),
            address(realDivVault),
            address(realBuyback),
            governance
        );
        vm.startPrank(manager);
        kntq.approve(address(liveAlphaFactory), 200 ether);
        PourAlphaVault liveVault =
            PourAlphaVault(liveAlphaFactory.createVault("LiveHook Vault", false, operator, 200 ether, 2500, 1500, 60));
        vm.stopPrank();

        vm.warp(block.timestamp + 60);
        vm.prank(manager);
        liveVault.trade(liveMeme, true, 20 ether, 1, block.timestamp + 60);
        uint256 held = IERC20(liveMeme).balanceOf(address(liveVault));
        assertGt(held, 0);
        assertEq(liveVault.tradingKntq(), 180 ether);

        vm.prank(manager);
        liveVault.trade(liveMeme, false, held, 1, block.timestamp + 60);
        assertEq(IERC20(liveMeme).balanceOf(address(liveVault)), 0);
        assertEq(liveVault.getOpenPositions().length, 0);
        assertGt(liveVault.tradingKntq(), 180 ether);
        liveVault.settleEpoch();
    }

    function test_DeployPourAlphaVaultsDryRunAndConfirm() public {
        DeployPourAlphaVaults script = new DeployPourAlphaVaults();
        DeployPourAlphaVaults.DeployInput memory input = DeployPourAlphaVaults.DeployInput({
            deployerPk: 0,
            deployerCaller: address(this),
            governance: governance,
            kntq: address(kntq),
            poolManager: address(poolManager),
            launchHook: address(mockHook),
            dividendVault: address(dividendVault),
            buybackVault: address(buybackVault),
            confirmDeploy: false
        });

        (address impl, address fac, bool executed) = script.executeDeploy(input);
        assertFalse(executed);
        assertEq(impl, address(0));
        assertEq(fac, address(0));

        input.confirmDeploy = true;
        (impl, fac, executed) = script.executeDeploy(input);
        assertTrue(executed);
        assertGt(impl.code.length, 0);
        assertGt(fac.code.length, 0);
        assertEq(PourAlphaVaultFactory(fac).vaultImplementation(), impl);
        assertEq(PourAlphaVaultFactory(fac).governance(), governance);
        assertEq(PourAlphaVaultFactory(fac).kntq(), address(kntq));
    }

    function test_DonationOfOpenTokenCannotBlockSettleEpoch() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 200 ether);

        vm.prank(manager);
        vault.trade(address(burnToken), true, 20 ether, 1, vm.getBlockTimestamp() + 60);

        uint256 tracked = vault.positionTokenBalance(address(burnToken));
        assertGt(tracked, 0);
        assertEq(burnToken.balanceOf(address(vault)), tracked);

        // Attacker donates 1 wei directly to the vault to try pinning `openPositions`.
        burnToken.mint(alice, 1);
        vm.prank(alice);
        assertTrue(burnToken.transfer(address(vault), 1));
        assertEq(burnToken.balanceOf(address(vault)), tracked + 1);

        // Closing the accounted position succeeds, empties `openPositions`, and unblocks `settleEpoch()`.
        vm.prank(manager);
        vault.trade(address(burnToken), false, tracked, 1, vm.getBlockTimestamp() + 60);

        assertEq(vault.positionTokenBalance(address(burnToken)), 0);
        assertEq(vault.positionCostBasisKntq(address(burnToken)), 0);
        assertEq(vault.totalOpenCostBasisKntq(), 0);
        assertEq(vault.getOpenPositions().length, 0);
        assertEq(burnToken.balanceOf(address(vault)), 1); // dust remains ignored
        assertTrue(vault.canSettleEpoch());
        vault.settleEpoch();
    }

    function test_HarvestDividendsRevertsOnZeroSharesAndInvalidPool() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 100 ether);

        // Reject unauthorized, non-KNTQ quote, non-dividend, and HYPE-dividend pools.
        vm.expectRevert(IPourAlphaVault.PoolNotAuthorized.selector);
        vault.harvestDividends(makeAddr("unregistered"));
        vm.expectRevert(IPourAlphaVault.UnsupportedQuoteAsset.selector);
        vault.harvestDividends(address(otherQuoteToken));
        vm.expectRevert(IPourAlphaVault.UnsupportedDividendAsset.selector);
        vault.harvestDividends(address(burnToken));
        vm.expectRevert(IPourAlphaVault.UnsupportedDividendAsset.selector);
        vault.harvestDividends(address(hypeDivToken));

        // Solo manager redeems 100% -> `totalShares == 0`.
        vm.warp(vm.getBlockTimestamp() + 24 hours);
        uint256 mgrShares = vault.sharesOf(manager);
        vm.prank(manager);
        vault.requestRedeem(mgrShares);
        vault.settleEpoch();
        assertEq(vault.totalShares(), 0);

        kntq.mint(address(dividendVault), 10 ether);
        dividendVault.setClaimable(address(kntqDivToken), address(vault), 10 ether);
        vm.expectRevert(IPourAlphaVault.ZeroShares.selector);
        vault.harvestDividends(address(kntqDivToken));
    }

    function test_ProportionalDayStartEquityAfterFiveXIntradayGain() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 1000 ether);

        // Create a dedicated deep pool so a 25% buy + pump cleanly produces a >= 5x intraday gain.
        (MockAlphaERC20 moonTok, PoolKey memory moonKey) =
            _deployAndRegisterPool("MoonTok", "MOON", address(kntq), VaultMode.BUYBACK_BURN, address(0), tokenCreator);
        vm.warp(vm.getBlockTimestamp() + 120);

        vm.prank(manager);
        vault.trade(address(moonTok), true, 250 ether, 1, vm.getBlockTimestamp() + 60);

        // Pump price heavily to realize >= 5x equity in a single UTC day.
        uint256 hugePump = 40_000 ether;
        kntq.mint(whale, hugePump);
        bool zfoPump = Currency.unwrap(moonKey.currency0) == address(kntq);
        vm.prank(whale);
        v4Helper.swapExactIn(moonKey, zfoPump, hugePump, whale);

        uint256 held = vault.positionTokenBalance(address(moonTok));
        vm.prank(manager);
        vault.trade(address(moonTok), false, held, 1, vm.getBlockTimestamp() + 60);

        uint256 preFeeTrading = vault.tradingKntq();
        assertGe(preFeeTrading, 5000 ether, "expected >= 5x intraday gain");
        assertEq(vault.dayStartEquityKntq(), 1000 ether);

        vault.settleEpoch();
        uint256 postFeeTrading = vault.tradingKntq();
        uint256 expectedDayStart = (1000 ether * postFeeTrading) / preFeeTrading;
        assertEq(vault.dayStartEquityKntq(), expectedDayStart);
        assertGt(expectedDayStart, 800 ether);

        // Intraday drawdowns on fresh pools drop equity below 85% of proportional `dayStartEquityKntq`
        // (while still well above what old subtraction `1000 - totalFee` would have produced) and trip pause.
        for (uint256 i; i < 12; ++i) {
            if (vault.operatorPaused()) break;
            _runSingleLossTrade(vault, i);
        }

        assertTrue(vault.operatorPaused(), "expected drawdown breaker to trip after fee crystallization");
        assertGt(vault.tradingKntq(), 250 ether);
    }

    function _runSingleLossTrade(PourAlphaVault vault, uint256 idx) internal {
        (MockAlphaERC20 lossTok, PoolKey memory lossKey) = _deployAndRegisterPool(
            string.concat("Loss", vm.toString(idx)),
            string.concat("L", vm.toString(idx)),
            address(kntq),
            VaultMode.BUYBACK_BURN,
            address(0),
            tokenCreator
        );
        uint256 t = vm.getBlockTimestamp() + 120;
        vm.warp(t);
        uint256 buyAmt = (vault.tradingKntq() * 2500) / 10_000;
        vm.prank(operator);
        vault.trade(address(lossTok), true, buyAmt, 1, t + 60);
        _dumpPoolPrice(lossKey, lossTok, 25_000 ether);
        uint256 sellBal = vault.positionTokenBalance(address(lossTok));
        vm.prank(operator);
        vault.trade(address(lossTok), false, sellBal, 1, t + 60);
    }

    function test_BatchTruncatedManagerRedeemCannotInflateDepositCap() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 200 ether);

        // 50 external users deposit 10 KNTQ each (500 total) + alice deposits 300 KNTQ -> total 1000 KNTQ.
        address[] memory batchUsers = new address[](50);
        for (uint256 i; i < 50; ++i) {
            address u = address(uint160(0xB47C0000 + i));
            batchUsers[i] = u;
            kntq.mint(u, 10 ether);
            vm.startPrank(u);
            kntq.approve(address(vault), 10 ether);
            vault.requestDeposit(10 ether);
            vm.stopPrank();
        }
        vm.startPrank(alice);
        kntq.approve(address(vault), 300 ether);
        vault.requestDeposit(300 ether);
        vm.stopPrank();

        vault.settleEpoch();
        vault.settleEpoch();
        assertEq(vault.totalShares(), 1000 ether);
        assertEq(vault.tradingKntq(), 1000 ether);

        vm.warp(vm.getBlockTimestamp() + 24 hours);
        // Queue 50 external redeems at indices 0..49, then manager redeem at index 50 (past `MAX_SETTLE_BATCH`).
        for (uint256 i; i < 50; ++i) {
            vm.prank(batchUsers[i]);
            vault.requestRedeem(10 ether);
        }
        vm.prank(manager);
        vault.requestRedeem(100 ether);

        // Bob queues 1000 KNTQ deposit.
        vm.startPrank(bob);
        kntq.approve(address(vault), 1000 ether);
        vault.requestDeposit(1000 ether);
        vm.stopPrank();

        // Call 1 settles indices 0..49 (500 KNTQ out), leaving manager's 100 KNTQ redeem pending.
        // Capacity must use `sharesOf[manager]` (100) only: maxAllowed = 1000, remainingCap = 500.
        vault.settleEpoch();
        assertEq(vault.pendingRedeemShares(manager), 100 ether);
        assertEq(vault.pendingDepositKntq(bob), 500 ether);
        assertEq(vault.tradingKntq(), 1000 ether);

        // Call 2 settles manager's 100 KNTQ redeem cleanly while preserving 10% floor and 10x cap.
        vault.settleEpoch();
        assertEq(vault.pendingRedeemShares(manager), 0);
        assertGe(vault.sharesOf(manager) * 10, vault.totalShares());
        uint256 mgrEquity = (vault.sharesOf(manager) * (vault.tradingKntq() + vault.VIRTUAL_ASSETS()))
            / (vault.totalShares() + vault.VIRTUAL_SHARES());
        assertLe(vault.tradingKntq(), mgrEquity * 10);
    }

    function test_PartialSellProportionalCostBasisAndTokenBalance() public {
        PourAlphaVault vault = _createDefaultVault(false, operator, 200 ether);

        vm.prank(manager);
        vault.trade(address(burnToken), true, 40 ether, 1, vm.getBlockTimestamp() + 60);

        uint256 tok0 = vault.positionTokenBalance(address(burnToken));
        uint256 cost0 = vault.positionCostBasisKntq(address(burnToken));
        assertEq(cost0, 40 ether);

        // Unsolicited donation must not skew partial sell cost basis math.
        burnToken.mint(alice, 50 ether);
        vm.prank(alice);
        assertTrue(burnToken.transfer(address(vault), 50 ether));

        uint256 sellAmt = tok0 / 4;
        vm.prank(manager);
        vault.trade(address(burnToken), false, sellAmt, 1, vm.getBlockTimestamp() + 60);

        uint256 expectedCostSold = (cost0 * sellAmt) / tok0;
        assertEq(vault.positionTokenBalance(address(burnToken)), tok0 - sellAmt);
        assertEq(vault.positionCostBasisKntq(address(burnToken)), cost0 - expectedCostSold);
        assertEq(vault.totalOpenCostBasisKntq(), cost0 - expectedCostSold);
        assertEq(vault.getOpenPositions().length, 1);
    }
}
