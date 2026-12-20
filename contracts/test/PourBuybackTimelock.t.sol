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

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract DummyContract {}

contract MinimalMockHook {
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    address public launchFactory;
    mapping(PoolId => bool) public poolAuthorized;
    mapping(address => PoolId) public tokenToPoolId;
    mapping(PoolId => PoolConfig) private _configs;
    uint256 public nextBurnOut = 1000 ether;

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

    function executePourBuybackBurn(bytes32 poolId, address pourToken, uint256, uint256)
        external
        payable
        returns (uint256 pourOut)
    {
        require(poolAuthorized[PoolId.wrap(poolId)], "UNAUTH_POOL");
        pourOut = nextBurnOut;
        DummyErc20(pourToken).mint(DEAD_ADDRESS, pourOut);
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

    bytes32 internal pourPoolId = keccak256("POUR_HYPE_POOL");
    bytes32 internal usdcPoolId = keccak256("POUR_USDC_POOL");
    uint256 internal constant START_TS = 1_700_000_000;

    function setUp() public {
        vm.warp(START_TS);
        AssetRegistry registry =
            new AssetRegistry(governance, makeAddr("poolManager"), makeAddr("v3Factory"), makeAddr("whype"));
        DummyContract swapRouter = new DummyContract();
        DummyContract whype = new DummyContract();
        pourToken = new DummyErc20("POUR", "POUR");
        fakeToken = new DummyErc20("Fake", "FAKE");
        usdcToken = new DummyErc20("USDC Token", "USDCT");

        hook = new MinimalMockHook(makeAddr("launchFactory"));
        hook.authorizePool(address(pourToken), pourPoolId, address(0));
        hook.authorizePool(address(usdcToken), usdcPoolId, address(0x1234));

        vault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            makeAddr("poolManager"),
            address(swapRouter),
            address(whype),
            25 ether,
            15
        );
        vault.setHookOnce(address(hook));
    }

    function test_setPourPoolOnce_enforces_governance_validation_single_lock_and_instant_burn() public {
        // Accrue fees BEFORE setPourPoolOnce: must remain safe and immediately burnable after lock.
        vm.deal(address(this), 20 ether);
        vault.accrueFee{value: 12 ether}(address(0), 12 ether);
        assertEq(vault.pendingHype(), 12 ether);
        assertFalse(vault.configLocked());

        // Pre-lock buyback burn MUST revert PoolNotAuthorized.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.executeBuybackBurn(5 ether, 1, block.timestamp + 60);

        // Non-governance caller MUST revert Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.setPourPoolOnce(address(pourToken), pourPoolId);

        // Zero address / EOA token / zero poolId MUST revert ZeroAddress.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.setPourPoolOnce(address(0), pourPoolId);

        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.setPourPoolOnce(makeAddr("eoaToken"), pourPoolId);

        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.setPourPoolOnce(address(pourToken), bytes32(0));

        // Non-factory token MUST revert PoolNotAuthorized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.setPourPoolOnce(address(fakeToken), keccak256("FAKE_POOL"));

        // Wrong poolId for authorized token MUST revert PoolNotAuthorized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.setPourPoolOnce(address(pourToken), keccak256("WRONG_POOL_ID"));

        // Non-enabled quote asset MUST revert PoolNotAuthorized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.setPourPoolOnce(address(usdcToken), usdcPoolId);

        // Valid governance call locks permanently in a single transaction and emits PourPoolLocked.
        vm.prank(governance);
        vm.expectEmit(true, true, false, false);
        emit PourBuybackVault.PourPoolLocked(address(pourToken), pourPoolId);
        vault.setPourPoolOnce(address(pourToken), pourPoolId);

        assertTrue(vault.configLocked());
        assertEq(vault.pourToken(), address(pourToken));
        assertEq(vault.pourPoolId(), pourPoolId);
        assertEq(vault.pourQuoteAsset(), address(0));

        // Second call MUST revert ConfigLocked permanently.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.setPourPoolOnce(address(pourToken), pourPoolId);

        // Pre-accrued fees burn on the very next executeBuybackBurn with ZERO waiting (same timestamp).
        uint256 deadBefore = pourToken.balanceOf(vault.DEAD_ADDRESS());
        vm.prank(keeper);
        vault.executeBuybackBurn(5 ether, 1000 ether, START_TS + 60);
        assertEq(pourToken.balanceOf(vault.DEAD_ADDRESS()) - deadBefore, 1000 ether);
        assertEq(vault.pendingHype(), 7 ether);
        assertEq(vault.totalPourBurned(), 1000 ether);

        // Second burn inside 15s cooldown reverts CooldownActive, succeeds at exactly +15s.
        vm.warp(START_TS + 14);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeBuybackBurn(5 ether, 1000 ether, START_TS + 60);

        vm.warp(START_TS + 15);
        vm.prank(keeper);
        vault.executeBuybackBurn(5 ether, 1000 ether, START_TS + 60);
        assertEq(pourToken.balanceOf(vault.DEAD_ADDRESS()) - deadBefore, 2000 ether);
        assertEq(vault.pendingHype(), 2 ether);
    }
}
