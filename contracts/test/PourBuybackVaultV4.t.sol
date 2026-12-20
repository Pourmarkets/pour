// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {AssetConfig, ISwapRouter02, IWHYPE, PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract BuybackV4ERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract BuybackV4DummyWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_UNWRAP_FAILED");
    }
}

contract BuybackV4StrictDummyWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        revert("WHYPE_MUST_NOT_BE_CALLED_ON_V4");
    }

    function withdraw(uint256) external pure override {
        revert("WHYPE_MUST_NOT_BE_CALLED_ON_V4");
    }
}

contract BuybackV4StrictDummyV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("V3_ROUTER_MUST_NOT_BE_CALLED_ON_V4");
    }
}

contract BuybackV4FallbackV3Router is ISwapRouter02 {
    uint256 public nextAmountOut;

    function factory() external pure override returns (address) {
        return address(0);
    }

    function setNextAmountOut(uint256 out) external {
        nextAmountOut = out;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        require(IERC20(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn), "PULL_FAIL");
        amountOut = nextAmountOut;
        require(amountOut >= params.amountOutMinimum, "SLIPPAGE");
        require(IERC20(params.tokenOut).transfer(params.recipient, amountOut), "SEND_FAIL");
    }
}

contract BuybackV4LiquiditySeeder is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function seed(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) external payable {
        poolManager.unlock(abi.encode(key, tickLower, tickUpper, liquidityDelta));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) =
            abi.decode(data, (PoolKey, int24, int24, int256));

        (BalanceDelta delta,) = poolManager.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ""
        );

        _settleOrTake(key.currency0, delta.amount0());
        _settleOrTake(key.currency1, delta.amount1());
        return "";
    }

    function _settleOrTake(Currency currency, int128 amount) internal {
        if (amount < 0) {
            uint256 owed = uint256(-int256(amount));
            if (currency.isAddressZero()) {
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
                poolManager.settle{value: owed}();
            } else {
                poolManager.sync(currency);
                require(IERC20(Currency.unwrap(currency)).transfer(address(poolManager), owed), "XFER_FAIL");
                poolManager.settle();
            }
        } else if (amount > 0) {
            poolManager.take(currency, address(this), uint256(int256(amount)));
        }
    }
}

contract PourBuybackVaultV4Test is Test {
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;

    IPoolManager internal poolManager;
    BuybackV4LiquiditySeeder internal seeder;
    AssetRegistry internal registry;
    BuybackV4StrictDummyWHYPE internal strictWhype;
    BuybackV4StrictDummyV3Router internal strictV3Router;
    PourBuybackVault internal vault;

    BuybackV4ERC20 internal khype;
    BuybackV4ERC20 internal tokenA;
    BuybackV4ERC20 internal tokenB;

    PoolKey internal hypeKhypeKey;
    PoolKey internal hypeTokenBKey;
    PoolKey internal tokenATokenBKey;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_760_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        seeder = new BuybackV4LiquiditySeeder(poolManager);
        strictWhype = new BuybackV4StrictDummyWHYPE();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(strictWhype));
        strictV3Router = new BuybackV4StrictDummyV3Router();

        vault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(strictV3Router),
            address(strictWhype),
            25 ether,
            10 minutes
        );

        khype = new BuybackV4ERC20("Kinetiq Staked HYPE", "kHYPE", 18);
        tokenA = new BuybackV4ERC20("Token A", "TOKA", 18);
        tokenB = new BuybackV4ERC20("Token B", "TOKB", 18);

        hypeKhypeKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(khype)),
            fee: 100,
            tickSpacing: 1,
            hooks: IHooks(address(0))
        });
        hypeTokenBKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(tokenB)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });

        address c0 = address(tokenA) < address(tokenB) ? address(tokenA) : address(tokenB);
        address c1 = address(tokenA) < address(tokenB) ? address(tokenB) : address(tokenA);
        tokenATokenBKey = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });

        poolManager.initialize(hypeKhypeKey, SQRT_PRICE_1_1);
        poolManager.initialize(hypeTokenBKey, SQRT_PRICE_1_1);
        poolManager.initialize(tokenATokenBKey, SQRT_PRICE_1_1);

        vm.deal(address(seeder), 1000 ether);
        khype.mint(address(seeder), 1000 ether);
        tokenA.mint(address(seeder), 1000 ether);
        tokenB.mint(address(seeder), 2000 ether);

        seeder.seed(hypeKhypeKey, -600, 600, 5000 ether);
        seeder.seed(hypeTokenBKey, -600, 600, 5000 ether);
        seeder.seed(tokenATokenBKey, -600, 600, 5000 ether);

        AssetConfig memory cfg = AssetConfig({
            directQuoteEnabled: true,
            dividendRewardEnabled: true,
            startTick: 170_000,
            lpRangeTicks: 49_600,
            maxImpactBps: 300,
            cooldownSeconds: 300,
            minConvertAmount: 0.1 ether,
            maxClipQuote: 10 ether,
            twapPool: address(0),
            v3FeeTier: 0
        });

        PairRoute memory oneHopRoute;
        oneHopRoute.venue = RouteVenue.V4;
        oneHopRoute.hop1 = hypeKhypeKey;
        oneHopRoute.maxClipQuote = 5 ether;

        PairRoute memory twoHopRoute;
        twoHopRoute.venue = RouteVenue.V4;
        twoHopRoute.hop1 = tokenATokenBKey;
        twoHopRoute.hasHop2 = true;
        twoHopRoute.hop2 = hypeTokenBKey;
        twoHopRoute.maxClipQuote = 5 ether;

        vm.startPrank(governance);
        registry.setAssetConfig(address(khype), cfg);
        registry.setAssetConfig(address(tokenA), cfg);
        registry.setPairRoute(address(khype), address(0), oneHopRoute);
        registry.setPairRoute(address(tokenA), address(0), twoHopRoute);
        registry.setInitialCollarBounds(address(0), address(khype), 0.5e18, 2e18);
        registry.setInitialCollarBounds(address(0), address(tokenA), 0.5e18, 2e18);
        vm.stopPrank();
    }

    function test_convertErc20ToHype_via_v4_one_hop_credits_native_hype_without_whype() public {
        khype.mint(address(this), 6 ether);
        khype.approve(address(vault), 6 ether);
        vault.accrueFee(address(khype), 6 ether);

        // Route-level maxClipQuote (5 ether) must bound clips below assetCfg.maxClipQuote (10 ether).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.convertErc20ToHype(address(khype), 6 ether, 1, block.timestamp + 60);

        uint256 ethBefore = address(vault).balance;
        vm.prank(keeper);
        vault.convertErc20ToHype(address(khype), 2 ether, 1.8 ether, block.timestamp + 60);

        uint256 received = address(vault).balance - ethBefore;
        assertGt(received, 1.8 ether);
        assertEq(vault.pendingHype(), received);
        assertEq(vault.pendingErc20(address(khype)), 4 ether);
        assertEq(khype.balanceOf(address(vault)), 4 ether);

        // Cooldown enforced immediately after V4 conversion.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.convertErc20ToHype(address(khype), 1 ether, 1, block.timestamp + 60);
    }

    function test_convertErc20ToHype_via_v4_two_hop_credits_native_hype() public {
        tokenA.mint(address(this), 2 ether);
        tokenA.approve(address(vault), 2 ether);
        vault.accrueFee(address(tokenA), 2 ether);

        uint256 ethBefore = address(vault).balance;
        vm.prank(keeper);
        vault.convertErc20ToHype(address(tokenA), 2 ether, 1.7 ether, block.timestamp + 60);

        uint256 received = address(vault).balance - ethBefore;
        assertGt(received, 1.7 ether);
        assertEq(vault.pendingHype(), received);
        assertEq(vault.pendingErc20(address(tokenA)), 0);
    }

    function test_convertErc20ToHype_v4_reverts_on_slippage_and_unauthorized_callback() public {
        khype.mint(address(this), 2 ether);
        khype.approve(address(vault), 2 ether);
        vault.accrueFee(address(khype), 2 ether);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.convertErc20ToHype(address(khype), 2 ether, 10 ether, block.timestamp + 60);

        // Direct unlockCallback from stranger or PoolManager outside an active unlock must revert.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.unlockCallback("");

        vm.prank(address(poolManager));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.unlockCallback("");

        // Direct ETH transfer from stranger must still revert.
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 0.1 ether}("");
        assertFalse(ok);
    }

    function test_convertErc20ToHype_falls_back_to_v3_when_no_v4_route() public {
        BuybackV4DummyWHYPE mockWhype = new BuybackV4DummyWHYPE();
        BuybackV4FallbackV3Router mockV3 = new BuybackV4FallbackV3Router();
        BuybackV4ERC20 usdc = new BuybackV4ERC20("USD Coin", "USDC", 6);

        PourBuybackVault fallbackVault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(mockV3),
            address(mockWhype),
            25 ether,
            10 minutes
        );

        vm.prank(governance);
        registry.setAssetConfig(
            address(usdc),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 403_400,
                lpRangeTicks: 49_600,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 5e6,
                maxClipQuote: 1000e6,
                twapPool: address(0),
                v3FeeTier: 500
            })
        );

        vm.deal(address(this), 50 ether);
        mockWhype.deposit{value: 20 ether}();
        require(mockWhype.transfer(address(mockV3), 20 ether), "SEED_V3_FAIL");
        mockV3.setNextAmountOut(1.5 ether);

        usdc.mint(address(this), 100e6);
        usdc.approve(address(fallbackVault), 100e6);
        fallbackVault.accrueFee(address(usdc), 100e6);

        vm.prank(keeper);
        fallbackVault.convertErc20ToHype(address(usdc), 100e6, 1.4 ether, block.timestamp + 60);

        assertEq(fallbackVault.pendingHype(), 1.5 ether);
        assertEq(fallbackVault.pendingErc20(address(usdc)), 0);
    }
}
