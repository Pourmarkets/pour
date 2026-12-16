// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {PoolConfig, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract DummyErc20 is ERC20 {
    constructor(string memory n, string memory s) ERC20(n, s) {}
}

contract DummyContract {}

contract MinimalMockHook {
    address public launchFactory;
    mapping(PoolId => bool) public poolAuthorized;
    mapping(address => PoolId) public tokenToPoolId;
    mapping(PoolId => PoolConfig) private _configs;

    constructor(address factory_) {
        launchFactory = factory_;
    }

    function authorizePool(address token, bytes32 poolId, address quoteAsset) external {
        PoolId id = PoolId.wrap(poolId);
        poolAuthorized[id] = true;
        tokenToPoolId[token] = id;
        _configs[id] = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: address(1),
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: true,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
    }

    function poolConfigs(PoolId id)
        external
        view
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
        PoolConfig storage c = _configs[id];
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

contract PourBuybackTimelockTest is Test {
    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal stranger = makeAddr("stranger");

    PourBuybackVault internal vault;
    MinimalMockHook internal hook;
    DummyErc20 internal pourToken;
    DummyErc20 internal fakeToken;
    DummyErc20 internal usdcToken;
    DummyContract internal router;

    bytes32 internal pourPoolId = keccak256("POUR_HYPE_POOL");
    bytes32 internal usdcPoolId = keccak256("POUR_USDC_POOL");
    uint256 internal constant START_TS = 1_700_000_000;

    function setUp() public {
        vm.warp(START_TS);
        AssetRegistry registry = new AssetRegistry(governance, makeAddr("poolManager"));
        DummyContract swapRouter = new DummyContract();
        DummyContract whype = new DummyContract();
        router = new DummyContract();
        pourToken = new DummyErc20("POUR", "POUR");
        fakeToken = new DummyErc20("Fake", "FAKE");
        usdcToken = new DummyErc20("USDC Token", "USDCT");

        hook = new MinimalMockHook(makeAddr("launchFactory"));
        hook.authorizePool(address(pourToken), pourPoolId, address(0));
        hook.authorizePool(address(usdcToken), usdcPoolId, address(0x1234));

        vault = new PourBuybackVault(
            governance, keeper, address(registry), address(swapRouter), address(whype), 25 ether, 10 minutes
        );
        vault.setHookOnce(address(hook));
    }

    function test_timelock_enforces_48h_delay_cancel_governance_and_factory_pool_auth() public {
        uint256 delay = vault.CONFIG_TIMELOCK();
        assertEq(delay, 48 hours);

        // Only governance can propose, cancel, or execute.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.proposeBuybackRouter(address(router));

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.proposePourPool(address(pourToken), pourPoolId);

        // Buyback router proposal: early execute reverts, cancel clears, re-propose + 48h executes.
        vm.prank(governance);
        vm.expectEmit(true, true, false, true);
        emit PourBuybackVault.BuybackRouterProposed(address(0), address(router), START_TS + delay);
        vault.proposeBuybackRouter(address(router));

        vm.warp(START_TS + delay - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeBuybackRouter();

        vm.prank(governance);
        vm.expectEmit(true, false, false, false);
        emit PourBuybackVault.BuybackRouterProposalCancelled(address(router));
        vault.cancelBuybackRouterProposal();
        assertEq(vault.pendingBuybackRouter(), address(0));

        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.executeBuybackRouter();

        uint256 t1 = START_TS + delay;
        vm.warp(t1);
        vm.prank(governance);
        vault.proposeBuybackRouter(address(router));

        vm.warp(t1 + delay);
        vm.prank(governance);
        vault.executeBuybackRouter();
        assertEq(vault.buybackRouter(), address(router));

        // Non-LaunchFactory token or non-HYPE pool MUST revert PoolNotAuthorized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.proposePourPool(address(fakeToken), keccak256("FAKE_POOL"));

        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.proposePourPool(address(usdcToken), usdcPoolId);

        // Authorized $POUR pool proposal: early execute reverts, cancel clears, re-propose + 48h locks permanently.
        uint256 t2 = t1 + delay;
        vm.prank(governance);
        vm.expectEmit(true, true, false, true);
        emit PourBuybackVault.PourPoolProposed(address(pourToken), pourPoolId, t2 + delay);
        vault.proposePourPool(address(pourToken), pourPoolId);

        vm.warp(t2 + delay - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executePourPool();

        vm.prank(governance);
        vm.expectEmit(true, true, false, false);
        emit PourBuybackVault.PourPoolProposalCancelled(address(pourToken), pourPoolId);
        vault.cancelPourPoolProposal();
        assertEq(vault.pendingPourToken(), address(0));

        uint256 t3 = t2 + delay;
        vm.warp(t3);
        vm.prank(governance);
        vault.proposePourPool(address(pourToken), pourPoolId);

        vm.warp(t3 + delay);
        vm.prank(governance);
        vault.executePourPool();
        assertTrue(vault.configLocked());
        assertEq(vault.pourToken(), address(pourToken));
        assertEq(vault.pourPoolId(), pourPoolId);

        // Post-lock proposals revert ConfigLocked.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.proposePourPool(address(pourToken), pourPoolId);

        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.proposeBuybackRouter(address(router));
    }
}
