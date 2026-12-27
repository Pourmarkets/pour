// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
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
import {AssetRegistry} from "../../src/AssetRegistry.sol";
import {DailyArena} from "../../src/DailyArena.sol";
import {HardAssetDividendVault} from "../../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../../src/HardAssetFiller.sol";
import {LaunchFactory} from "../../src/LaunchFactory.sol";
import {LaunchHook} from "../../src/LaunchHook.sol";
import {MemeToken} from "../../src/MemeToken.sol";
import {PourBuybackVault} from "../../src/PourBuybackVault.sol";
import {ReferralVault} from "../../src/ReferralVault.sol";
import {SocialFeeVault} from "../../src/SocialFeeVault.sol";
import {ZapRouter} from "../../src/ZapRouter.sol";
import {
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    IWHYPE,
    LaunchParams,
    SplitRecipient,
    VaultMode
} from "../../src/interfaces/IPourInterfaces.sol";
import {VanityCloneLib} from "../../src/libraries/VanityCloneLib.sol";

contract InvariantMockRewardERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract InvariantMockWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_WITHDRAW_FAILED");
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

contract InvariantMockSwapRouter02 is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED_IN_FILLER_PATH");
    }
}

contract InvariantMockMontraRegistry is IMontraRegistry {
    function isRegistered(address) external pure override returns (bool) {
        return false;
    }
}

contract InvariantHookCreate2Deployer {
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

contract InvariantDirectQuoteSwapper is IUnlockCallback {
    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    function swapExactQuoteForToken(
        PoolKey calldata key,
        address quoteAsset,
        address token,
        bool tokenIsCurrency0,
        uint256 quoteIn,
        address recipient
    ) external returns (uint256 tokenOut) {
        require(IERC20(quoteAsset).transferFrom(msg.sender, address(this), quoteIn), "XFER_IN_FAIL");
        bytes memory res = poolManager.unlock(abi.encode(key, quoteAsset, token, tokenIsCurrency0, quoteIn, recipient));
        tokenOut = abi.decode(res, (uint256));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            PoolKey memory key,
            address quoteAsset,
            address token,
            bool tokenIsCurrency0,
            uint256 quoteIn,
            address recipient
        ) = abi.decode(data, (PoolKey, address, address, bool, uint256, address));

        Currency quoteCurrency = Currency.wrap(quoteAsset);
        poolManager.sync(quoteCurrency);
        require(IERC20(quoteAsset).transfer(address(poolManager), quoteIn), "SETTLE_XFER_FAIL");
        require(poolManager.settle() == quoteIn, "SETTLE_MISMATCH");

        bool zeroForOne = !tokenIsCurrency0;
        BalanceDelta delta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(quoteIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        int128 outDelta = zeroForOne ? delta.amount1() : delta.amount0();
        require(outDelta > 0, "ZERO_OUT");
        // Verified `outDelta > 0` immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 tokenOut = uint256(int256(outDelta));
        poolManager.take(Currency.wrap(token), recipient, tokenOut);
        return abi.encode(tokenOut);
    }
}

/// @notice Bounded multi-actor stateful fuzz handler driving swaps, transfers, dividend clips, claims, and arena epochs.
contract PourHandler is Test {
    uint256 internal constant REWARD_RATE_E18 = 25e6; // 1 HYPE -> 25.000000 6-decimal XAUT0/USDC units
    uint32 internal constant FILLER_MAX_AGE = 30 days;
    uint16 internal constant FILLER_SPREAD_BPS = 100;

    IPoolManager public immutable poolManager;
    AssetRegistry public immutable registry;
    LaunchHook public immutable hook;
    LaunchFactory public immutable factory;
    ZapRouter public immutable zapRouter;
    HardAssetFiller public immutable filler;
    HardAssetDividendVault public immutable dividendVault;
    ReferralVault public immutable referralVault;
    SocialFeeVault public immutable socialFeeVault;
    DailyArena public immutable dailyArena;
    PourBuybackVault public immutable pourBuybackVault;
    InvariantDirectQuoteSwapper public immutable directSwapper;

    address public immutable memeToken;
    address public immutable rewardToken;
    address public immutable quoteToken;
    address public immutable socialToken;
    address public immutable keeper;
    address public immutable treasury;
    bytes32 public immutable socialHandleHash;
    uint256 internal immutable oauthAttestorPk;
    PoolId public immutable poolId;
    PoolKey internal _poolKey;
    PoolId public immutable socialPoolId;
    PoolKey internal _socialPoolKey;
    bool public immutable socialTokenIsCurrency0;

    address[] public actors;
    address[] public referrers;
    address[] public activeHolders;
    mapping(address account => uint256 indexPlusOne) internal holderIndexPlusOne;

    uint256 public ghostBuys;
    uint256 public ghostSells;
    uint256 public ghostTransfers;
    uint256 public ghostConversions;
    uint256 public ghostDividendClaims;
    uint256 public ghostReferralClaims;
    uint256 public ghostEpochBursts;
    uint256 public ghostTokenWinnerProposals;
    uint256 public ghostTopReferrerProposals;
    uint256 public ghostArenaPrizeClaims;
    uint256 public ghostArenaSettlements;
    uint256 public ghostQualifyingArenaSettlements;
    uint256 public ghostSocialQuoteBuys;
    uint256 public ghostSocialClaims;
    uint256 public ghostTeamFeePushes;

    struct HandlerConfig {
        IPoolManager poolManager;
        AssetRegistry registry;
        LaunchHook hook;
        LaunchFactory factory;
        ZapRouter zapRouter;
        HardAssetFiller filler;
        HardAssetDividendVault dividendVault;
        ReferralVault referralVault;
        SocialFeeVault socialFeeVault;
        DailyArena dailyArena;
        PourBuybackVault pourBuybackVault;
        InvariantDirectQuoteSwapper directSwapper;
        address memeToken;
        address rewardToken;
        address quoteToken;
        address socialToken;
        address keeper;
        address treasury;
        bytes32 socialHandleHash;
        uint256 oauthAttestorPk;
        PoolId poolId;
        PoolKey poolKey;
        PoolId socialPoolId;
        PoolKey socialPoolKey;
    }

    constructor(HandlerConfig memory cfg, address[] memory actors_, address[] memory referrers_) {
        poolManager = cfg.poolManager;
        registry = cfg.registry;
        hook = cfg.hook;
        factory = cfg.factory;
        zapRouter = cfg.zapRouter;
        filler = cfg.filler;
        dividendVault = cfg.dividendVault;
        referralVault = cfg.referralVault;
        socialFeeVault = cfg.socialFeeVault;
        dailyArena = cfg.dailyArena;
        pourBuybackVault = cfg.pourBuybackVault;
        directSwapper = cfg.directSwapper;
        memeToken = cfg.memeToken;
        rewardToken = cfg.rewardToken;
        quoteToken = cfg.quoteToken;
        socialToken = cfg.socialToken;
        keeper = cfg.keeper;
        treasury = cfg.treasury;
        socialHandleHash = cfg.socialHandleHash;
        oauthAttestorPk = cfg.oauthAttestorPk;
        poolId = cfg.poolId;
        _poolKey = cfg.poolKey;
        socialPoolId = cfg.socialPoolId;
        _socialPoolKey = cfg.socialPoolKey;
        socialTokenIsCurrency0 = cfg.socialToken < cfg.quoteToken;

        uint256 actorLen = actors_.length;
        for (uint256 i; i < actorLen; ++i) {
            actors.push(actors_[i]);
            _syncHolder(actors_[i]);
        }
        uint256 refLen = referrers_.length;
        for (uint256 i; i < refLen; ++i) {
            referrers.push(referrers_[i]);
        }
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function activeHolderCount() external view returns (uint256) {
        return activeHolders.length;
    }

    function buyHype(uint256 actorSeed, uint256 refSeed, uint256 amountSeed) external {
        address actor = actors[actorSeed % actors.length];
        address ref = _pickReferrer(actor, refSeed);
        uint256 amount = bound(amountSeed, 0.3 ether, 5 ether);

        _executeBuy(actor, ref, amount);
    }

    function runQualifyingEpochBurst(uint256 amountSeed, uint256 refSeed) external {
        uint256 actorLen = actors.length;
        uint256 burstBuyers = dailyArena.MIN_UNIQUE_BUYERS_TOKEN();
        require(actorLen >= burstBuyers, "INSUFFICIENT_ACTORS");

        uint256 startIdx = amountSeed % actorLen;
        uint256 buyAmt = bound(amountSeed, 0.26 ether, 0.5 ether);
        uint256 refLen = referrers.length;
        uint256 refBase = refSeed % refLen;
        address refPrimary = referrers[refBase];
        address refSecondary = referrers[(refBase + 1) % refLen];
        address refTertiary = referrers[(refBase + 2) % refLen];

        // 15 distinct buyers (>= 0.25 HYPE each) with 6 on refPrimary and 5 on refSecondary
        // guarantees token + top-referrer qualification inside the active DailyArena epoch.
        for (uint256 i; i < burstBuyers; ++i) {
            address actor = actors[(startIdx + i) % actorLen];
            address ref = i < 6 ? refPrimary : (i < 11 ? refSecondary : refTertiary);
            _executeBuy(actor, ref, buyAmt);
        }

        unchecked {
            ++ghostEpochBursts;
        }
    }

    function sellMeme(uint256 holderSeed, uint256 refSeed, uint256 bpsSeed) external {
        uint256 holderLen = activeHolders.length;
        if (holderLen == 0) return;

        address actor = activeHolders[holderSeed % holderLen];
        uint256 balance = IERC20(memeToken).balanceOf(actor);
        if (balance < 1e15) return;

        uint256 bps = bound(bpsSeed, 100, 7500);
        uint256 sellAmt = (balance * bps) / 10_000;
        if (sellAmt < 1e15) return;

        // Skip dust sells when PoolManager holds near-zero native HYPE so rounding cannot produce 0 output.
        if (address(poolManager).balance < 1e12) return;

        address ref = _pickReferrer(actor, refSeed);

        vm.startPrank(actor, actor);
        IERC20(memeToken).approve(address(zapRouter), sellAmt);
        zapRouter.sellExactMeme(_poolKey, sellAmt, 1, ref, false, 0, block.timestamp + 60);
        vm.stopPrank();

        _syncHolder(actor);

        unchecked {
            ++ghostSells;
        }
    }

    function transferMeme(uint256 fromHolderSeed, uint256 toSeed, uint256 bpsSeed) external {
        uint256 holderLen = activeHolders.length;
        if (holderLen == 0) return;

        address from = activeHolders[fromHolderSeed % holderLen];
        address to = actors[toSeed % actors.length]; // Deliberately includes self-transfers (`from == to`).
        uint256 balance = IERC20(memeToken).balanceOf(from);
        if (balance == 0) return;

        uint256 bps = bound(bpsSeed, 1, 10_000);
        uint256 amount = (balance * bps) / 10_000;
        if (amount == 0) return;

        vm.prank(from);
        require(IERC20(memeToken).transfer(to, amount), "TRANSFER_FAILED");

        _syncHolder(from);
        _syncHolder(to);

        unchecked {
            ++ghostTransfers;
        }
    }

    function convertDividends() external {
        if (hook.pendingPoolCreatorFees(poolId) > 0) {
            hook.flushPoolCreatorFees(poolId);
        }

        (,,, uint256 eligibleSupply, uint256 pendingQuote,,, uint40 lastConvertAt,,) =
            dividendVault.tokenStates(memeToken);
        AssetConfig memory quoteCfg = registry.getAssetConfig(address(0));
        AssetConfig memory rewardCfg = registry.getAssetConfig(rewardToken);

        if (eligibleSupply == 0 || pendingQuote < quoteCfg.minConvertAmount) return;

        uint256 nextAllowed = uint256(lastConvertAt) + uint256(rewardCfg.cooldownSeconds);
        if (lastConvertAt != 0 && vm.getBlockTimestamp() < nextAllowed) {
            vm.warp(nextAllowed);
        }

        // Refresh keeper reference rate so multi-day arena warps never trigger rate staleness.
        vm.prank(keeper);
        filler.setRate(address(0), rewardToken, REWARD_RATE_E18, FILLER_MAX_AGE, FILLER_SPREAD_BPS);

        uint256 clip = pendingQuote > quoteCfg.maxClipQuote ? quoteCfg.maxClipQuote : pendingQuote;
        vm.prank(keeper);
        dividendVault.convertAndDistribute(memeToken, clip, 1, vm.getBlockTimestamp() + 60);

        unchecked {
            ++ghostConversions;
        }
    }

    function claimDividends(uint256 holderSeed) external {
        address target;
        uint256 holderLen = activeHolders.length;
        if (holderLen > 0) {
            address candidate = activeHolders[holderSeed % holderLen];
            if (dividendVault.pendingReward(memeToken, candidate) > 0) {
                target = candidate;
            }
        }

        if (target == address(0)) {
            uint256 actorLen = actors.length;
            uint256 start = holderSeed % actorLen;
            for (uint256 i; i < actorLen; ++i) {
                address candidate = actors[(start + i) % actorLen];
                if (dividendVault.pendingReward(memeToken, candidate) > 0) {
                    target = candidate;
                    break;
                }
            }
        }

        if (target == address(0)) return;

        vm.prank(target);
        dividendVault.claim(memeToken);

        unchecked {
            ++ghostDividendClaims;
        }
    }

    function claimReferrals(uint256 refSeed) external {
        uint256 refLen = referrers.length;
        uint256 start = refSeed % refLen;

        for (uint256 i; i < refLen; ++i) {
            address ref = referrers[(start + i) % refLen];
            if (hook.pendingReferralFees(ref, address(0)) > 0) {
                hook.flushReferralFees(ref, address(0));
            }
            if (referralVault.claimable(ref, address(0)) > 0) {
                vm.prank(ref);
                referralVault.claim(address(0));
                unchecked {
                    ++ghostReferralClaims;
                }
                return;
            }
        }
    }

    function claimArenaPrizes(uint256 refSeed) external {
        uint256 refLen = referrers.length;
        uint256 start = refSeed % refLen;

        for (uint256 i; i < refLen; ++i) {
            address ref = referrers[(start + i) % refLen];
            if (dailyArena.claimablePrizes(ref) > 0) {
                vm.prank(ref);
                dailyArena.claimPrize();
                unchecked {
                    ++ghostArenaPrizeClaims;
                }
                return;
            }
        }
    }

    function buySocialQuote(uint256 actorSeed, uint256 amountSeed) external {
        address actor = actors[actorSeed % actors.length];
        uint256 amount = bound(amountSeed, 1 ether, 50 ether);

        InvariantMockRewardERC20(quoteToken).mint(actor, amount);
        vm.startPrank(actor, actor);
        IERC20(quoteToken).approve(address(directSwapper), amount);
        directSwapper.swapExactQuoteForToken(
            _socialPoolKey, quoteToken, socialToken, socialTokenIsCurrency0, amount, actor
        );
        vm.stopPrank();

        if (hook.pendingPoolCreatorFees(socialPoolId) > 0) {
            hook.flushPoolCreatorFees(socialPoolId);
        }
        if (hook.pendingPourFees(quoteToken) > 0 || hook.pendingTreasuryFees(quoteToken) > 0) {
            hook.flushProtocolFees(quoteToken);
        }
        if (hook.pendingPourFees(address(0)) > 0 || hook.pendingTreasuryFees(address(0)) > 0) {
            hook.flushProtocolFees(address(0));
        }
        if (hook.pendingArenaAssetPot(quoteToken) > 0) {
            hook.flushArenaAssetPot(quoteToken);
        }

        unchecked {
            ++ghostSocialQuoteBuys;
        }
    }

    function claimSocialAndTeamFees(uint256 modeSeed) external {
        uint256 mode = modeSeed % 3;
        if (mode == 0) {
            if (socialFeeVault.unclaimed(socialToken, socialHandleHash, quoteToken) == 0) return;
            address bound = socialFeeVault.boundWallet(socialHandleHash);
            if (bound == address(0)) {
                address recipient = actors[0];
                uint256 nonce = socialFeeVault.nonces(socialHandleHash);
                uint256 deadline = block.timestamp + 120;
                bytes32 structHash = keccak256(
                    abi.encode(
                        socialFeeVault.CLAIM_TYPEHASH(),
                        socialToken,
                        socialHandleHash,
                        uint256(4242),
                        quoteToken,
                        recipient,
                        nonce,
                        deadline
                    )
                );
                bytes32 digest = keccak256(abi.encodePacked("\x19\x01", socialFeeVault.domainSeparator(), structHash));
                (uint8 v, bytes32 r, bytes32 s) = vm.sign(oauthAttestorPk, digest);
                socialFeeVault.claimWithAttestation(
                    socialToken, socialHandleHash, 4242, quoteToken, recipient, deadline, abi.encodePacked(r, s, v)
                );
            } else {
                vm.prank(bound);
                socialFeeVault.claimBound(socialToken, socialHandleHash, quoteToken);
            }
            unchecked {
                ++ghostSocialClaims;
            }
        } else if (mode == 1) {
            if (hook.pendingPourFees(address(0)) > 0 || hook.pendingTreasuryFees(address(0)) > 0) {
                hook.flushProtocolFees(address(0));
            }
            if (hook.teamClaimable(treasury, address(0)) > 0) {
                hook.pushTeamFees(treasury, address(0));
                unchecked {
                    ++ghostTeamFeePushes;
                }
            }
        } else {
            if (hook.pendingPourFees(quoteToken) > 0 || hook.pendingTreasuryFees(quoteToken) > 0) {
                hook.flushProtocolFees(quoteToken);
            }
            if (hook.teamClaimable(treasury, quoteToken) > 0) {
                hook.pushTeamFees(treasury, quoteToken);
                unchecked {
                    ++ghostTeamFeePushes;
                }
            }
        }
    }

    function warpAndSettleArena() external {
        uint256 epoch = dailyArena.currentEpoch();

        if (hook.pendingArenaPot(epoch) > 0) {
            hook.flushArenaPot(epoch);
        }

        if (dailyArena.epochPot(epoch) == 0 && dailyArena.epochTokenFees(epoch, memeToken) == 0) {
            return;
        }

        uint256 epochEnd = (epoch + 1) * dailyArena.EPOCH_DURATION();
        vm.warp(epochEnd + 1);

        if (dailyArena.tokenScore(epoch, memeToken) > dailyArena.leadingTokenScore(epoch)) {
            dailyArena.proposeTokenWinner(epoch, memeToken);
            unchecked {
                ++ghostTokenWinnerProposals;
            }
        }

        uint256 refLen = referrers.length;
        for (uint256 i; i < refLen; ++i) {
            address ref = referrers[i];
            if (dailyArena.referrerScore(epoch, ref) > 0) {
                try dailyArena.proposeTopReferrer(epoch, ref) {
                    unchecked {
                        ++ghostTopReferrerProposals;
                    }
                } catch {}
            }
        }

        vm.warp(epochEnd + dailyArena.CHALLENGE_WINDOW() + 1);
        if (!dailyArena.epochFinalized(epoch)) {
            uint256 buybackBefore = hook.tokenBuybackPending(memeToken, address(0));
            uint256 claimableBefore = dailyArena.totalClaimablePrizes();
            dailyArena.finalizeEpoch(epoch);
            unchecked {
                ++ghostArenaSettlements;
                if (
                    hook.tokenBuybackPending(memeToken, address(0)) > buybackBefore
                        && dailyArena.totalClaimablePrizes() > claimableBefore
                ) {
                    ++ghostQualifyingArenaSettlements;
                }
            }
        }
    }

    function _executeBuy(address actor, address ref, uint256 amount) internal {
        if (actor.balance < amount) {
            vm.deal(actor, actor.balance + 50 ether);
        }

        vm.prank(actor, actor);
        zapRouter.buyExactHype{value: amount}(_poolKey, 1, ref, 0, block.timestamp + 60);

        _syncHolder(actor);

        unchecked {
            ++ghostBuys;
        }
    }

    function _syncHolder(address account) internal {
        uint256 bal = IERC20(memeToken).balanceOf(account);
        uint256 idxPlusOne = holderIndexPlusOne[account];

        if (bal > 0 && idxPlusOne == 0) {
            activeHolders.push(account);
            holderIndexPlusOne[account] = activeHolders.length;
        } else if (bal == 0 && idxPlusOne != 0) {
            uint256 removeIdx = idxPlusOne - 1;
            uint256 lastIdx = activeHolders.length - 1;
            if (removeIdx != lastIdx) {
                address moved = activeHolders[lastIdx];
                activeHolders[removeIdx] = moved;
                holderIndexPlusOne[moved] = idxPlusOne;
            }
            activeHolders.pop();
            delete holderIndexPlusOne[account];
        }
    }

    function _pickReferrer(address actor, uint256 refSeed) internal view returns (address) {
        uint256 mode = refSeed % 8;
        if (mode == 0) return address(0);
        if (mode == 1) return actor; // Exercises self-referral neutralization path.
        return referrers[refSeed % referrers.length];
    }
}

contract PourInvariantsTest is StdInvariant, Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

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
    ZapRouter internal zapRouter;
    InvariantHookCreate2Deployer internal hookDeployer;
    InvariantMockWHYPE internal whype;
    InvariantMockSwapRouter02 internal v3Router;
    InvariantMockMontraRegistry internal montraRegistry;
    InvariantMockRewardERC20 internal rewardToken;
    InvariantMockRewardERC20 internal quoteToken;
    InvariantDirectQuoteSwapper internal directSwapper;

    PourHandler internal handler;
    address internal memeToken;
    address internal socialToken;

    uint256 internal constant OAUTH_ATTESTOR_PK = 0xA77E5701;
    bytes32 internal constant SOCIAL_HANDLE_HASH = keccak256("pour_invariant_creator");

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = vm.addr(OAUTH_ATTESTOR_PK);
    address internal creator = makeAddr("creator");

    function setUp() public {
        vm.warp(1_700_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new InvariantMockWHYPE();
        v3Router = new InvariantMockSwapRouter02();
        montraRegistry = new InvariantMockMontraRegistry();
        rewardToken = new InvariantMockRewardERC20("Tether Gold", "XAUT0", 6);
        quoteToken = new InvariantMockRewardERC20("Invariant KNTQ", "IKNTQ", 18);
        directSwapper = new InvariantDirectQuoteSwapper(poolManager);

        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), makeAddr("whype"));
        referralVault = new ReferralVault();
        socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        filler = new HardAssetFiller(governance, treasury, keeper);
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
        hookDeployer = new InvariantHookCreate2Deployer();

        bytes memory hookCreationCode = abi.encodePacked(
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
        bytes32 initCodeHash = keccak256(hookCreationCode);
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
        hook = LaunchHook(payable(hookDeployer.deploy(hookSalt, hookCreationCode)));

        zapRouter = new ZapRouter(address(poolManager), address(hook), address(v3Router), address(whype));
        factory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            address(0),
            makeAddr("pourQuoteAsset")
        );

        factory.setZapRouterOnce(address(zapRouter));
        hook.setLaunchFactoryOnce(address(factory));
        hook.setZapRouterOnce(address(zapRouter));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        pourBuybackVault.setHookOnce(address(hook));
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
                minConvertAmount: 0.02 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(rewardToken),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1e6,
                maxClipQuote: 10_000e6,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(quoteToken),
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
        filler.setRateBounds(address(0), address(rewardToken), 1e4, 1e10);
        filler.setRate(address(0), address(rewardToken), 25e6, 30 days, 100);
        vm.stopPrank();

        // Seed abundant 6-decimal hard-asset inventory in HardAssetFiller.
        rewardToken.mint(address(filler), 1_000_000_000e6);

        // Launch a Mode-A native HYPE -> 6-decimal XAUT0 dividend pool with a small atomic dev buy.
        vm.deal(creator, 100 ether);
        (bytes32 userSalt,) = _mineClientSalt(creator, 1);
        LaunchParams memory params = LaunchParams({
            name: "Invariant Bullion",
            symbol: "IBUL",
            quoteAsset: address(0),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
            dividendRewardAsset: address(rewardToken),
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 1 ether,
            minDevTokensOut: 1
        });

        vm.prank(creator);
        bytes32 rawPoolId;
        (memeToken, rawPoolId) = factory.launch{value: 1 ether}(params);
        PoolId poolId = PoolId.wrap(rawPoolId);

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        PoolKey memory poolKey =
            PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        // Launch a second ERC-20-quoted X_HANDLE_SOCIAL pool so SocialFeeVault, PourBuybackVault ERC-20,
        // LaunchHook teamClaimable, and DailyArena pendingAssetPot are all non-vacuously exercised.
        (bytes32 socialSalt,) = _mineClientSalt(creator, uint256(userSalt) + 1);
        vm.prank(creator);
        bytes32 rawSocialPoolId;
        (socialToken, rawSocialPoolId) = factory.launch(
            LaunchParams({
                name: "Invariant Social",
                symbol: "ISOC",
                quoteAsset: address(quoteToken),
                totalFeeBps: 200,
                antiSniperEnabled: false,
                vaultMode: VaultMode.X_HANDLE_SOCIAL,
                dividendRewardAsset: address(0),
                xHandleHash: SOCIAL_HANDLE_HASH,
                teamSplits: new SplitRecipient[](0),
                ctoOriginAddress: address(0),
                userSalt: socialSalt,
                saltSig: "",
                saltDeadline: 0,
                devBuyQuote: 0,
                minDevTokensOut: 0
            })
        );
        PoolId socialPoolId = PoolId.wrap(rawSocialPoolId);
        (Currency sc0, Currency sc1, uint24 sFee, int24 sTickSpacing, IHooks sHooks) = hook.poolKeys(socialPoolId);
        PoolKey memory socialPoolKey =
            PoolKey({currency0: sc0, currency1: sc1, fee: sFee, tickSpacing: sTickSpacing, hooks: sHooks});

        address[] memory actors = new address[](19);
        actors[0] = creator;
        vm.deal(creator, 10_000 ether);
        for (uint256 i; i < 18; ++i) {
            actors[i + 1] = makeAddr(string.concat("actor", vm.toString(i)));
            vm.deal(actors[i + 1], 10_000 ether);
        }

        address[] memory referrers = new address[](6);
        for (uint256 i; i < 6; ++i) {
            referrers[i] = makeAddr(string.concat("referrer", vm.toString(i)));
        }

        handler = new PourHandler(
            PourHandler.HandlerConfig({
                poolManager: poolManager,
                registry: registry,
                hook: hook,
                factory: factory,
                zapRouter: zapRouter,
                filler: filler,
                dividendVault: dividendVault,
                referralVault: referralVault,
                socialFeeVault: socialFeeVault,
                dailyArena: dailyArena,
                pourBuybackVault: pourBuybackVault,
                directSwapper: directSwapper,
                memeToken: memeToken,
                rewardToken: address(rewardToken),
                quoteToken: address(quoteToken),
                socialToken: socialToken,
                keeper: keeper,
                treasury: treasury,
                socialHandleHash: SOCIAL_HANDLE_HASH,
                oauthAttestorPk: OAUTH_ATTESTOR_PK,
                poolId: poolId,
                poolKey: poolKey,
                socialPoolId: socialPoolId,
                socialPoolKey: socialPoolKey
            }),
            actors,
            referrers
        );

        bytes4[] memory selectors = new bytes4[](11);
        selectors[0] = PourHandler.buyHype.selector;
        selectors[1] = PourHandler.runQualifyingEpochBurst.selector;
        selectors[2] = PourHandler.sellMeme.selector;
        selectors[3] = PourHandler.transferMeme.selector;
        selectors[4] = PourHandler.convertDividends.selector;
        selectors[5] = PourHandler.claimDividends.selector;
        selectors[6] = PourHandler.claimReferrals.selector;
        selectors[7] = PourHandler.warpAndSettleArena.selector;
        selectors[8] = PourHandler.claimArenaPrizes.selector;
        selectors[9] = PourHandler.buySocialQuote.selector;
        selectors[10] = PourHandler.claimSocialAndTeamFees.selector;

        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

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
            if ((uint160(predicted) & VanityCloneLib.DEFAULT_VANITY_MASK) == VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                return (userSalt, predicted);
            }
        }
        revert("VANITY_SALT_NOT_FOUND");
    }

    /*//////////////////////////////////////////////////////////////
                       8 STRICT PROTOCOL INVARIANTS
    //////////////////////////////////////////////////////////////*/

    function invariant_dividendVaultSolvencyAndExclusions() public view {
        (,,, uint256 eligibleSupply, uint256 pendingQuote, uint256 totalConverted, uint256 totalClaimed,,,) =
            dividendVault.tokenStates(memeToken);

        assertLe(totalClaimed, totalConverted, "totalClaimed exceeded totalConverted");
        assertGe(
            rewardToken.balanceOf(address(dividendVault)),
            totalConverted - totalClaimed,
            "dividend vault reward balance undercollateralized"
        );
        assertGe(address(dividendVault).balance, pendingQuote, "dividend vault HYPE balance below pendingQuote");

        uint256 sumHolderBalances;
        uint256 actorCount = handler.actorCount();
        for (uint256 i; i < actorCount; ++i) {
            address actor = handler.actors(i);
            sumHolderBalances += dividendVault.holderBalance(memeToken, actor);
        }
        assertEq(eligibleSupply, sumHolderBalances, "eligibleSupply drifted from sum of tracked holder balances");

        assertEq(dividendVault.pendingReward(memeToken, address(poolManager)), 0, "PoolManager must earn 0 dividends");
        assertEq(dividendVault.pendingReward(memeToken, address(hook)), 0, "LaunchHook must earn 0 dividends");
        assertEq(dividendVault.pendingReward(memeToken, address(factory)), 0, "LaunchFactory must earn 0 dividends");
        assertEq(dividendVault.pendingReward(memeToken, address(zapRouter)), 0, "ZapRouter must earn 0 dividends");
    }

    function invariant_referralVaultSolvency() public view {
        assertGe(
            address(referralVault).balance,
            referralVault.totalUnclaimed(address(0)),
            "referral vault HYPE balance below totalUnclaimed"
        );
    }

    function invariant_dailyArenaSolvency() public view {
        uint256 currentEpochPot = dailyArena.epochPot(dailyArena.currentEpoch());
        assertGe(
            address(dailyArena).balance,
            dailyArena.totalClaimablePrizes() + currentEpochPot + dailyArena.totalPendingWinnerBuybacks(),
            "daily arena HYPE balance below liabilities"
        );
        assertGe(
            quoteToken.balanceOf(address(dailyArena)),
            dailyArena.pendingAssetPot(address(quoteToken)),
            "daily arena ERC20 balance below pendingAssetPot"
        );
    }

    function invariant_socialFeeVaultSolvency() public view {
        assertGe(
            address(socialFeeVault).balance,
            socialFeeVault.unclaimed(socialToken, SOCIAL_HANDLE_HASH, address(0)),
            "social fee vault HYPE balance below unclaimed"
        );
        assertGe(
            quoteToken.balanceOf(address(socialFeeVault)),
            socialFeeVault.unclaimed(socialToken, SOCIAL_HANDLE_HASH, address(quoteToken)),
            "social fee vault ERC20 balance below unclaimed"
        );
    }

    function invariant_pourBuybackVaultSolvency() public view {
        assertGe(
            address(pourBuybackVault).balance,
            pourBuybackVault.pendingHype(),
            "pour buyback vault HYPE balance below pendingHype"
        );
        assertGe(
            quoteToken.balanceOf(address(pourBuybackVault)),
            pourBuybackVault.pendingErc20(address(quoteToken)),
            "pour buyback vault ERC20 balance below pendingErc20"
        );
    }

    function invariant_launchHookSolvency() public view {
        assertGe(
            address(hook).balance,
            hook.teamClaimable(treasury, address(0)) + hook.tokenBuybackPending(memeToken, address(0)),
            "launch hook HYPE balance below teamClaimable + tokenBuybackPending"
        );
        assertGe(
            quoteToken.balanceOf(address(hook)),
            hook.teamClaimable(treasury, address(quoteToken))
                + hook.tokenBuybackPending(socialToken, address(quoteToken)),
            "launch hook ERC20 balance below teamClaimable + tokenBuybackPending"
        );
    }

    function invariant_factoryAndRouterHoldZeroStrandedAssets() public view {
        assertEq(address(factory).balance, 0, "LaunchFactory holds stranded HYPE");
        assertEq(address(zapRouter).balance, 0, "ZapRouter holds stranded HYPE");
        assertEq(IERC20(memeToken).balanceOf(address(factory)), 0, "LaunchFactory holds stranded MemeToken");
        assertEq(IERC20(memeToken).balanceOf(address(zapRouter)), 0, "ZapRouter holds stranded MemeToken");
    }

    function invariant_memeTokenFixedSupplyConserved() public view {
        assertEq(IERC20(memeToken).totalSupply(), 1_000_000_000 ether, "MemeToken fixed supply drifted");
    }

    /// @notice Non-vacuity verification confirming the handler genuinely exercises every conversion, claim, and arena path.
    function test_handlerExercisesFullVaultAndArenaLifecycle() public {
        handler.runQualifyingEpochBurst(1, 0);
        handler.sellMeme(0, 2, 2500);
        handler.transferMeme(0, 3, 2000);
        handler.convertDividends();
        // Advance 1 hour inside the same UTC epoch so linear dividends accrue without crossing midnight before settlement.
        vm.warp(block.timestamp + 1 hours);
        handler.claimDividends(0);
        handler.claimReferrals(0);
        handler.warpAndSettleArena();
        handler.claimArenaPrizes(0);
        handler.buySocialQuote(0, 20 ether);

        assertGt(
            socialFeeVault.unclaimed(socialToken, SOCIAL_HANDLE_HASH, address(quoteToken)),
            0,
            "expected social fee accrual > 0"
        );
        assertGt(pourBuybackVault.pendingHype(), 0, "expected buyback vault HYPE accrual > 0");
        assertGt(pourBuybackVault.pendingErc20(address(quoteToken)), 0, "expected buyback vault ERC20 accrual > 0");
        assertGt(dailyArena.pendingAssetPot(address(quoteToken)), 0, "expected arena ERC20 pendingAssetPot > 0");
        assertGt(hook.teamClaimable(treasury, address(0)), 0, "expected hook HYPE teamClaimable > 0");
        assertGt(hook.teamClaimable(treasury, address(quoteToken)), 0, "expected hook ERC20 teamClaimable > 0");

        handler.claimSocialAndTeamFees(0);
        handler.claimSocialAndTeamFees(1);
        handler.claimSocialAndTeamFees(2);

        assertGt(handler.ghostBuys(), 0, "expected buys > 0");
        assertGt(handler.ghostSells(), 0, "expected sells > 0");
        assertGt(handler.ghostTransfers(), 0, "expected transfers > 0");
        assertGt(handler.ghostConversions(), 0, "expected dividend conversions > 0");
        assertGt(handler.ghostDividendClaims(), 0, "expected dividend claims > 0");
        assertGt(handler.ghostReferralClaims(), 0, "expected referral claims > 0");
        assertGt(handler.ghostTokenWinnerProposals(), 0, "expected token winner proposals > 0");
        assertGt(handler.ghostTopReferrerProposals(), 0, "expected top referrer proposals > 0");
        assertGt(handler.ghostArenaSettlements(), 0, "expected arena settlements > 0");
        assertGt(handler.ghostQualifyingArenaSettlements(), 0, "expected qualifying arena settlements > 0");
        assertGt(handler.ghostArenaPrizeClaims(), 0, "expected arena prize claims > 0");
        assertGt(handler.ghostSocialQuoteBuys(), 0, "expected social quote buys > 0");
        assertGt(handler.ghostSocialClaims(), 0, "expected social claims > 0");
        assertGt(handler.ghostTeamFeePushes(), 0, "expected team fee pushes > 0");
        assertGt(hook.tokenBuybackPending(memeToken, address(0)), 0, "expected arena buyback routed to LaunchHook");

        invariant_dividendVaultSolvencyAndExclusions();
        invariant_referralVaultSolvency();
        invariant_dailyArenaSolvency();
        invariant_socialFeeVaultSolvency();
        invariant_pourBuybackVaultSolvency();
        invariant_launchHookSolvency();
        invariant_factoryAndRouterHoldZeroStrandedAssets();
        invariant_memeTokenFixedSupplyConserved();
    }
}
