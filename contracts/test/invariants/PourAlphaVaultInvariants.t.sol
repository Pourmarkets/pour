// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../../src/AssetRegistry.sol";
import {PourAlphaVault} from "../../src/PourAlphaVault.sol";
import {PourAlphaVaultFactory} from "../../src/PourAlphaVaultFactory.sol";
import {PourBuybackVault} from "../../src/PourBuybackVault.sol";
import {IHardAssetDividendVaultClaim, ILaunchHookAlpha} from "../../src/interfaces/IPourAlphaVault.sol";
import {ISwapRouter02, IWHYPE, PoolConfig, VaultMode} from "../../src/interfaces/IPourInterfaces.sol";

contract InvAlphaERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract InvAlphaWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_FAIL");
    }
}

contract InvAlphaV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED");
    }
}

contract InvAlphaDividendVault is IHardAssetDividendVaultClaim {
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
            require(kntq.transfer(msg.sender, amt), "DIV_FAIL");
        }
    }
}

contract InvAlphaHook is ILaunchHookAlpha {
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
        VaultMode mode,
        address reward
    ) external {
        PoolId id = key.toId();
        tokenToPoolId[token] = id;
        poolAuthorized[id] = true;
        _poolKeys[id] = key;
        _poolConfigs[id] = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: creator,
            // forge-lint: disable-next-line(unsafe-typecast)
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 100,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: Currency.unwrap(key.currency0) == token,
            vaultMode: mode,
            dividendRewardAsset: reward,
            xHandleHash: bytes32(0)
        });
    }

    function poolKeys(PoolId id) external view override returns (Currency, Currency, uint24, int24, IHooks) {
        PoolKey memory k = _poolKeys[id];
        return (k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks);
    }

    function poolConfigs(PoolId id)
        external
        view
        override
        returns (address, address, address, uint40, uint16, bool, bool, bool, bool, VaultMode, address, bytes32)
    {
        PoolConfig memory c = _poolConfigs[id];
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

contract InvAlphaV4Helper is IUnlockCallback {
    IPoolManager public immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function addLiquidity(PoolKey calldata key, int24 lo, int24 hi, int256 liq) external {
        pm.unlock(abi.encode(true, msg.sender, key, lo, hi, liq, false, uint256(0)));
    }

    function swap(PoolKey calldata key, bool zeroForOne, uint256 amountIn) external {
        pm.unlock(abi.encode(false, msg.sender, key, int24(0), int24(0), int256(0), zeroForOne, amountIn));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(pm), "ONLY_PM");
        (bool isAdd, address payer, PoolKey memory key, int24 lo, int24 hi, int256 liq, bool zfo, uint256 amtIn) =
            abi.decode(data, (bool, address, PoolKey, int24, int24, int256, bool, uint256));
        if (isAdd) {
            (BalanceDelta d,) = pm.modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({tickLower: lo, tickUpper: hi, liquidityDelta: liq, salt: 0}),
                ""
            );
            _settle(key.currency0, payer, d.amount0());
            _settle(key.currency1, payer, d.amount1());
        } else {
            BalanceDelta d = pm.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: zfo,
                    amountSpecified: -SafeCast.toInt256(amtIn),
                    sqrtPriceLimitX96: zfo ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
                }),
                ""
            );
            _settle(key.currency0, payer, d.amount0());
            _settle(key.currency1, payer, d.amount1());
        }
        return "";
    }

    function _settle(Currency c, address payer, int128 delta) internal {
        if (delta < 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 amt = uint256(int256(-delta));
            pm.sync(c);
            require(IERC20(Currency.unwrap(c)).transferFrom(payer, address(pm), amt), "XFER_FAIL");
            require(pm.settle() == amt, "SETTLE_FAIL");
        } else if (delta > 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            pm.take(c, payer, uint256(int256(delta)));
        }
    }
}

contract AlphaVaultHandler is Test {
    PourAlphaVault public immutable vault;
    InvAlphaERC20 public immutable kntq;
    InvAlphaDividendVault public immutable divVault;
    PourBuybackVault public immutable buybackVault;
    InvAlphaV4Helper public immutable v4Helper;
    address public immutable manager;
    address public immutable operator;
    address public immutable whale;

    address[] public actors;
    address[] public tokens;
    PoolKey[] public keys;

    uint256 public lastObservedHwm;
    uint256 public ghostTotalIn;
    uint256 public ghostTotalOut;
    uint256 public ghostManagerFeeClaimed;
    uint256 public ghostManagerFeesObserved;
    uint256 public ghostTrades;
    uint256 public ghostEpochs;
    uint256 public ghostEmergencyExits;

    constructor(
        PourAlphaVault vault_,
        InvAlphaERC20 kntq_,
        InvAlphaDividendVault divVault_,
        PourBuybackVault buybackVault_,
        InvAlphaV4Helper v4Helper_,
        address manager_,
        address operator_,
        address whale_,
        address[] memory actors_,
        address[] memory tokens_,
        PoolKey[] memory keys_,
        uint256 managerSeed
    ) {
        vault = vault_;
        kntq = kntq_;
        divVault = divVault_;
        buybackVault = buybackVault_;
        v4Helper = v4Helper_;
        manager = manager_;
        operator = operator_;
        whale = whale_;
        actors = actors_;
        tokens = tokens_;
        keys = keys_;
        lastObservedHwm = vault_.highWaterMarkNavPerShare();
        ghostTotalIn = managerSeed;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function requestDeposit(uint256 actorSeed, uint256 amountSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint256 amt = bound(amountSeed, 10 ether, 500 ether);
        kntq.mint(actor, amt);
        vm.startPrank(actor);
        kntq.approve(address(vault), amt);
        vault.requestDeposit(amt);
        vm.stopPrank();
        ghostTotalIn += amt;
    }

    function cancelDeposit(uint256 actorSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint256 amt = vault.pendingDepositKntq(actor);
        if (amt == 0) return;
        vm.prank(actor);
        vault.cancelDeposit();
        ghostTotalOut += amt;
    }

    function requestRedeem(uint256 actorSeed, uint256 bpsSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint256 bal = vault.sharesOf(actor);
        if (bal == 0 || block.timestamp < vault.shareUnlockAt(actor)) return;
        uint256 shares = (bal * bound(bpsSeed, 100, 10_000)) / 10_000;
        if (shares == 0) return;
        vm.prank(actor);
        try vault.requestRedeem(shares) {} catch {}
    }

    function cancelRedeem(uint256 actorSeed) external {
        address actor = actors[actorSeed % actors.length];
        if (vault.pendingRedeemShares(actor) == 0) return;
        vm.prank(actor);
        vault.cancelRedeem();
    }

    function buyToken(uint256 tokenSeed, uint256 amountSeed) external {
        if (vault.operatorPaused()) {
            vm.prank(manager);
            vault.resumeOperator();
        }
        address tok = tokens[tokenSeed % tokens.length];
        uint256 liquid = vault.tradingKntq();
        if (liquid < 1 ether) return;
        uint256 maxBuy = liquid > 100 ether ? 100 ether : liquid;
        uint256 amt = bound(amountSeed, 1 ether, maxBuy);
        uint256 beforeKntq = vault.tradingKntq();
        vm.prank(operator);
        try vault.trade(tok, true, amt, 1, block.timestamp + 60) {
            uint256 spent = beforeKntq - vault.tradingKntq();
            ghostTotalOut += spent; // KNTQ moved into PoolManager
            ++ghostTrades;
        } catch {}
    }

    function sellToken(uint256 tokenSeed, uint256 bpsSeed) external {
        if (vault.operatorPaused()) {
            vm.prank(manager);
            vault.resumeOperator();
        }
        address tok = tokens[tokenSeed % tokens.length];
        uint256 bal = vault.positionTokenBalance(tok);
        if (bal < 1e12) return;
        uint256 sellAmt = (bal * bound(bpsSeed, 1000, 10_000)) / 10_000;
        if (sellAmt == 0) return;
        uint256 beforeKntq = vault.tradingKntq();
        vm.prank(operator);
        try vault.trade(tok, false, sellAmt, 1, block.timestamp + 60) {
            uint256 received = vault.tradingKntq() - beforeKntq;
            ghostTotalIn += received; // KNTQ returned from PoolManager
            ++ghostTrades;
        } catch {}
    }

    function movePoolPrice(uint256 tokenSeed, uint256 dirSeed, uint256 amountSeed) external {
        uint256 idx = tokenSeed % tokens.length;
        PoolKey memory key = keys[idx];
        address tok = tokens[idx];
        if (dirSeed % 2 == 0) {
            uint256 amt = bound(amountSeed, 50 ether, 2000 ether);
            kntq.mint(whale, amt);
            bool zfo = Currency.unwrap(key.currency0) == address(kntq);
            vm.startPrank(whale);
            kntq.approve(address(v4Helper), amt);
            v4Helper.swap(key, zfo, amt);
            vm.stopPrank();
        } else {
            uint256 amt = bound(amountSeed, 50 ether, 2000 ether);
            InvAlphaERC20(tok).mint(whale, amt);
            bool zfo = Currency.unwrap(key.currency0) == tok;
            vm.startPrank(whale);
            IERC20(tok).approve(address(v4Helper), amt);
            v4Helper.swap(key, zfo, amt);
            vm.stopPrank();
        }
    }

    function harvestDividends(uint256, uint256 amountSeed) external {
        if (vault.totalShares() == 0) return;
        address tok = tokens[0]; // Registered HARD_ASSET_DIVIDEND pool with KNTQ reward.
        uint256 amt = bound(amountSeed, 1 ether, 25 ether);
        kntq.mint(address(divVault), amt);
        divVault.setClaimable(tok, address(vault), amt);
        vault.harvestDividends(tok);
        ghostTotalIn += amt;
    }

    function donateDust(uint256 kindSeed, uint256 tokenSeed, uint256 amountSeed) external {
        if (kindSeed % 2 == 0) {
            uint256 amt = bound(amountSeed, 1, 1 ether);
            kntq.mint(address(vault), amt);
            ghostTotalIn += amt;
        } else {
            address tok = tokens[tokenSeed % tokens.length];
            uint256 amt = bound(amountSeed, 1, 10 ether);
            InvAlphaERC20(tok).mint(address(vault), amt);
        }
    }

    function settleEpoch() external {
        if (!vault.canSettleEpoch()) return;
        uint256 feeBefore = vault.managerFeeClaimable();
        uint256 burnBefore = buybackVault.pendingErc20(address(kntq));
        vault.settleEpoch();
        uint256 feeDelta = vault.managerFeeClaimable() - feeBefore;
        uint256 burnDelta = buybackVault.pendingErc20(address(kntq)) - burnBefore;
        ghostManagerFeesObserved += feeDelta;
        ghostTotalOut += burnDelta;
        uint256 hwm = vault.highWaterMarkNavPerShare();
        if (hwm > lastObservedHwm) {
            lastObservedHwm = hwm;
        }
        ++ghostEpochs;
    }

    function claimRedeem(uint256 actorSeed) external {
        address actor = actors[actorSeed % actors.length];
        if (vault.claimableRedeemKntq(actor) == 0) return;
        vm.prank(actor);
        uint256 out = vault.claimRedeem();
        ghostTotalOut += out;
    }

    function claimManagerFees() external {
        if (vault.managerFeeClaimable() == 0) return;
        vm.prank(manager);
        uint256 out = vault.claimManagerFees();
        ghostManagerFeeClaimed += out;
        ghostTotalOut += out;
    }

    function emergencyExit(uint256 actorSeed) external {
        address actor = actors[actorSeed % actors.length];
        if (vault.pendingRedeemShares(actor) == 0) return;
        uint256 readyAt = vault.redeemRequestedAt(actor) + vault.EMERGENCY_EXIT_DELAY();
        if (block.timestamp < readyAt) {
            vm.warp(readyAt);
        }
        uint256 beforeKntq = kntq.balanceOf(actor);
        vm.prank(actor);
        vault.emergencyProRataRedeem();
        uint256 out = kntq.balanceOf(actor) - beforeKntq;
        ghostTotalOut += out;
        ++ghostEmergencyExits;
    }

    function warpTime(uint256 secSeed) external {
        vm.warp(block.timestamp + bound(secSeed, 1 hours, 36 hours));
    }
}

contract PourAlphaVaultInvariantsTest is StdInvariant, Test {
    IPoolManager internal poolManager;
    InvAlphaV4Helper internal v4Helper;
    InvAlphaERC20 internal kntq;
    InvAlphaWHYPE internal whype;
    InvAlphaV3Router internal v3Router;
    AssetRegistry internal registry;
    PourBuybackVault internal buybackVault;
    InvAlphaDividendVault internal divVault;
    InvAlphaHook internal hook;
    PourAlphaVault internal vaultImpl;
    PourAlphaVaultFactory internal factory;
    PourAlphaVault internal vault;
    AlphaVaultHandler internal handler;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal manager = makeAddr("manager");
    address internal operator = makeAddr("operator");
    address internal whale = makeAddr("whale");
    address internal creator = makeAddr("creator");

    function setUp() public {
        vm.warp(1_750_000_000);
        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        v4Helper = new InvAlphaV4Helper(poolManager);
        kntq = new InvAlphaERC20("Kinetiq", "KNTQ");
        whype = new InvAlphaWHYPE();
        v3Router = new InvAlphaV3Router();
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
        divVault = new InvAlphaDividendVault(address(kntq));
        hook = new InvAlphaHook();
        vaultImpl = new PourAlphaVault();
        factory = new PourAlphaVaultFactory(
            address(vaultImpl),
            address(kntq),
            address(poolManager),
            address(hook),
            address(divVault),
            address(buybackVault),
            governance
        );

        uint256 seed = 500 ether;
        kntq.mint(manager, seed);
        vm.startPrank(manager);
        kntq.approve(address(factory), seed);
        vault = PourAlphaVault(factory.createVault("Invariant Vault", true, operator, seed, 2500, 1500, 60));
        vm.stopPrank();

        address lp = makeAddr("lp");
        kntq.mint(lp, 10_000_000 ether);
        vm.prank(lp);
        kntq.approve(address(v4Helper), type(uint256).max);

        address[] memory tokens = new address[](3);
        PoolKey[] memory keys = new PoolKey[](3);
        for (uint256 i; i < 3; ++i) {
            InvAlphaERC20 tok =
                new InvAlphaERC20(string.concat("Meme", vm.toString(i)), string.concat("M", vm.toString(i)));
            tok.mint(lp, 10_000_000 ether);
            vm.prank(lp);
            tok.approve(address(v4Helper), type(uint256).max);
            (address c0, address c1) =
                address(tok) < address(kntq) ? (address(tok), address(kntq)) : (address(kntq), address(tok));
            PoolKey memory key = PoolKey({
                currency0: Currency.wrap(c0),
                currency1: Currency.wrap(c1),
                fee: 0,
                tickSpacing: 60,
                hooks: IHooks(address(0))
            });
            poolManager.initialize(key, TickMath.getSqrtPriceAtTick(0));
            vm.prank(lp);
            v4Helper.addLiquidity(key, -6000, 6000, 20_000 ether);
            hook.registerPool(
                key,
                address(tok),
                address(kntq),
                creator,
                i == 0 ? VaultMode.HARD_ASSET_DIVIDEND : VaultMode.BUYBACK_BURN,
                i == 0 ? address(kntq) : address(0)
            );
            tokens[i] = address(tok);
            keys[i] = key;
        }
        vm.warp(block.timestamp + 120);

        address[] memory actors = new address[](5);
        actors[0] = manager;
        for (uint256 i = 1; i < 5; ++i) {
            actors[i] = makeAddr(string.concat("actor", vm.toString(i)));
        }

        handler = new AlphaVaultHandler(
            vault, kntq, divVault, buybackVault, v4Helper, manager, operator, whale, actors, tokens, keys, seed
        );

        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = AlphaVaultHandler.requestDeposit.selector;
        selectors[1] = AlphaVaultHandler.cancelDeposit.selector;
        selectors[2] = AlphaVaultHandler.requestRedeem.selector;
        selectors[3] = AlphaVaultHandler.cancelRedeem.selector;
        selectors[4] = AlphaVaultHandler.buyToken.selector;
        selectors[5] = AlphaVaultHandler.sellToken.selector;
        selectors[6] = AlphaVaultHandler.movePoolPrice.selector;
        selectors[7] = AlphaVaultHandler.harvestDividends.selector;
        selectors[8] = AlphaVaultHandler.settleEpoch.selector;
        selectors[9] = AlphaVaultHandler.claimRedeem.selector;
        selectors[10] = AlphaVaultHandler.claimManagerFees.selector;
        selectors[11] = AlphaVaultHandler.emergencyExit.selector;
        selectors[12] = AlphaVaultHandler.warpTime.selector;
        selectors[13] = AlphaVaultHandler.donateDust.selector;

        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_vaultKntqSolvency() public view {
        uint256 liabilities = vault.tradingKntq() + vault.totalPendingDepositsKntq() + vault.totalClaimableRedeemKntq()
            + vault.managerFeeClaimable();
        assertGe(kntq.balanceOf(address(vault)), liabilities, "vault undercollateralized");
        assertEq(
            kntq.balanceOf(address(vault)) + handler.ghostTotalOut(), handler.ghostTotalIn(), "KNTQ conservation broken"
        );
        address[] memory openPos = vault.getOpenPositions();
        assertLe(openPos.length, vault.MAX_OPEN_POSITIONS(), "max open positions breached");
        uint256 sumCostBasis;
        for (uint256 i; i < openPos.length; ++i) {
            address posTok = openPos[i];
            sumCostBasis += vault.positionCostBasisKntq(posTok);
            assertGe(
                IERC20(posTok).balanceOf(address(vault)),
                vault.positionTokenBalance(posTok),
                "open token balance undercollateralized"
            );
        }
        assertEq(vault.totalOpenCostBasisKntq(), sumCostBasis, "open cost basis ledger drift");
    }

    function invariant_pendingDepositsSegregated() public view {
        uint256 sumPendingDeposits;
        uint256 sumClaimableRedeems;
        uint256 sumShares;
        uint256 count = handler.actorCount();
        for (uint256 i; i < count; ++i) {
            address actor = handler.actors(i);
            sumPendingDeposits += vault.pendingDepositKntq(actor);
            sumClaimableRedeems += vault.claimableRedeemKntq(actor);
            sumShares += vault.sharesOf(actor) + vault.pendingRedeemShares(actor);
        }
        assertEq(vault.totalPendingDepositsKntq(), sumPendingDeposits, "pending deposits drift");
        assertEq(vault.totalClaimableRedeemKntq(), sumClaimableRedeems, "claimable redeems drift");
        assertEq(vault.totalShares(), sumShares, "totalShares drift");
    }

    function invariant_hwmNeverDecreases() public view {
        assertGe(vault.highWaterMarkNavPerShare(), handler.lastObservedHwm(), "HWM decreased");
    }

    function invariant_zeroManagerTheft() public view {
        assertLe(handler.ghostManagerFeeClaimed(), handler.ghostManagerFeesObserved(), "manager over-claimed fees");
        assertEq(
            vault.managerFeeClaimable() + handler.ghostManagerFeeClaimed(),
            handler.ghostManagerFeesObserved(),
            "manager fee ledger drift"
        );
    }
}
