// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {LaunchParams, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../src/libraries/LaunchHookMath.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

/// @title LaunchPour
/// @notice Safe, dry-run-by-default launch script for the `$POUR` pool (`VaultMode.POUR_SPLIT`, Mode 5).
contract LaunchPour is Script {
    uint256 private constant BPS_DENOMINATOR = LaunchHookMath.BPS_DENOMINATOR;
    uint256 private constant MAX_SALT_NONCES = 500_000;
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");

    /// @notice Injectable launch inputs allowing deterministic testing without mutating process env vars.
    struct LaunchPourInput {
        address factory;
        uint256 launcherPk;
        address launcher;
        string marketingWalletRaw;
        address marketingWallet;
        string treasuryWalletRaw;
        address treasuryWallet;
        string name;
        string symbol;
        address quoteAsset;
        uint16 totalFeeBps;
        uint16 burnBps;
        uint16 dividendBps;
        uint16 marketingBps;
        uint16 treasuryBps;
        bool antiSniperEnabled;
        uint256 devBuyQuote;
        uint256 minDevTokensOut;
        bytes32 userSalt;
        bool lockFee;
        bool confirmLaunch;
    }

    /// @notice Validated configuration resolved from on-chain state and operator inputs.
    struct ValidatedConfig {
        address factory;
        address hook;
        address memeTokenImpl;
        address governance;
        address keeper;
        address launcher;
        address marketingWallet;
        address treasuryWallet;
        string name;
        string symbol;
        address quoteAsset;
        uint16 totalFeeBps;
        bool antiSniperEnabled;
        uint256 devBuyQuote;
        uint256 minDevTokensOut;
        bool lockFee;
        bool confirmLaunch;
    }

    /// @notice Loads launch inputs from environment variables and executes dry-run or confirmed launch.
    function run() external returns (address token, bytes32 poolId, bool launched) {
        LaunchPourInput memory input = _loadInputFromEnv();
        return executeLaunch(input);
    }

    /// @notice Validates all safety invariants, wallet checksums, role separations, and fixed `$POUR` split bps.
    function validateConfig(LaunchPourInput memory input) public view returns (ValidatedConfig memory cfg) {
        require(input.factory != address(0) && input.factory.code.length > 0, "POUR_LAUNCH:ZERO_FACTORY");

        address launcher = input.launcherPk != 0 ? vm.addr(input.launcherPk) : input.launcher;
        require(launcher != address(0), "POUR_LAUNCH:ZERO_LAUNCHER");

        LaunchFactory factory = LaunchFactory(payable(input.factory));
        address governance = factory.governance();
        address hookAddr = address(factory.launchHook());
        address memeTokenImpl = factory.memeTokenImpl();
        address keeper =
            HardAssetDividendVault(payable(address(LaunchHook(payable(hookAddr)).dividendVault()))).keeper();

        require(launcher != governance, "POUR_LAUNCH:LAUNCHER_IS_GOVERNANCE");

        address marketing = _resolveWallet(
            input.marketingWalletRaw,
            input.marketingWallet,
            "POUR_LAUNCH:ZERO_MARKETING_WALLET",
            "POUR_LAUNCH:MARKETING_NOT_CHECKSUMMED"
        );
        address treasury = _resolveWallet(
            input.treasuryWalletRaw,
            input.treasuryWallet,
            "POUR_LAUNCH:ZERO_TREASURY_WALLET",
            "POUR_LAUNCH:TREASURY_NOT_CHECKSUMMED"
        );

        require(marketing != treasury, "POUR_LAUNCH:IDENTICAL_SPLIT_WALLETS");
        require(marketing != governance, "POUR_LAUNCH:MARKETING_IS_GOVERNANCE");
        require(treasury != governance, "POUR_LAUNCH:TREASURY_IS_GOVERNANCE");
        require(marketing != keeper, "POUR_LAUNCH:MARKETING_IS_KEEPER");
        require(treasury != keeper, "POUR_LAUNCH:TREASURY_IS_KEEPER");
        require(input.quoteAsset == address(0), "POUR_LAUNCH:QUOTE_MUST_BE_HYPE");
        require(
            input.totalFeeBps == 100 || input.totalFeeBps == 200 || input.totalFeeBps == 300
                || input.totalFeeBps == 500,
            "POUR_LAUNCH:INVALID_FEE_TIER"
        );
        require(
            input.burnBps == LaunchHookMath.POUR_SPLIT_BURN_BPS
                && input.dividendBps == LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS
                && input.marketingBps == LaunchHookMath.POUR_SPLIT_MARKETING_BPS
                && input.treasuryBps == LaunchHookMath.POUR_SPLIT_TREASURY_BPS
                && uint256(input.burnBps) + input.dividendBps + input.marketingBps + input.treasuryBps
                    == BPS_DENOMINATOR,
            "POUR_LAUNCH:INVALID_POUR_SPLIT_BPS"
        );

        cfg = ValidatedConfig({
            factory: input.factory,
            hook: hookAddr,
            memeTokenImpl: memeTokenImpl,
            governance: governance,
            keeper: keeper,
            launcher: launcher,
            marketingWallet: marketing,
            treasuryWallet: treasury,
            name: input.name,
            symbol: input.symbol,
            quoteAsset: input.quoteAsset,
            totalFeeBps: input.totalFeeBps,
            antiSniperEnabled: input.antiSniperEnabled,
            devBuyQuote: input.devBuyQuote,
            minDevTokensOut: input.minDevTokensOut,
            lockFee: input.lockFee,
            confirmLaunch: input.confirmLaunch
        });
    }

    /// @notice Verifies a caller-supplied `userSalt` or deterministically mines one predicting `0x...901d`.
    /// @dev Matches `LaunchFactory._resolveEffectiveSalt` when `saltSig` is empty (`abi.encodePacked`).
    function mineOrVerifySalt(address factoryAddr, address launcher, bytes32 requestedUserSalt)
        public
        view
        returns (bytes32 userSalt, address predictedToken)
    {
        require(factoryAddr != address(0) && factoryAddr.code.length > 0, "POUR_LAUNCH:ZERO_FACTORY");
        require(launcher != address(0), "POUR_LAUNCH:ZERO_LAUNCHER");

        address memeTokenImpl = LaunchFactory(payable(factoryAddr)).memeTokenImpl();
        if (requestedUserSalt != bytes32(0)) {
            bytes32 effectiveSalt = keccak256(abi.encodePacked(launcher, requestedUserSalt));
            predictedToken = VanityCloneLib.predictClone(memeTokenImpl, effectiveSalt, factoryAddr);
            require(
                VanityCloneLib.hasSuffix(
                    predictedToken, VanityCloneLib.DEFAULT_VANITY_SUFFIX, VanityCloneLib.DEFAULT_VANITY_MASK
                ),
                "POUR_LAUNCH:INVALID_VANITY_SALT"
            );
            return (requestedUserSalt, predictedToken);
        }

        for (uint256 i = 1; i <= MAX_SALT_NONCES; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = keccak256(abi.encodePacked(launcher, userSalt));
            predictedToken = VanityCloneLib.predictClone(memeTokenImpl, effectiveSalt, factoryAddr);
            if (VanityCloneLib.hasSuffix(
                    predictedToken, VanityCloneLib.DEFAULT_VANITY_SUFFIX, VanityCloneLib.DEFAULT_VANITY_MASK
                )) {
                return (userSalt, predictedToken);
            }
        }
        revert("POUR_LAUNCH:VANITY_SALT_NOT_FOUND");
    }

    /// @notice Validates inputs, mines or verifies the vanity salt, and constructs `LaunchParams`.
    function prepareLaunch(LaunchPourInput memory input)
        public
        view
        returns (ValidatedConfig memory cfg, LaunchParams memory params, bytes32 userSalt, address predictedToken)
    {
        cfg = validateConfig(input);
        (userSalt, predictedToken) = mineOrVerifySalt(cfg.factory, cfg.launcher, input.userSalt);

        SplitRecipient[] memory teamSplits = new SplitRecipient[](2);
        teamSplits[0] = SplitRecipient({account: cfg.marketingWallet, bps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS});
        teamSplits[1] = SplitRecipient({account: cfg.treasuryWallet, bps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS});

        params = LaunchParams({
            name: cfg.name,
            symbol: cfg.symbol,
            quoteAsset: address(0),
            totalFeeBps: cfg.totalFeeBps,
            antiSniperEnabled: cfg.antiSniperEnabled,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: teamSplits,
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: cfg.devBuyQuote,
            minDevTokensOut: cfg.minDevTokensOut
        });
    }

    /// @notice Prints the full launch summary and executes only when `input.confirmLaunch == true`.
    function executeLaunch(LaunchPourInput memory input) public returns (address token, bytes32 poolId, bool launched) {
        (ValidatedConfig memory cfg, LaunchParams memory params, bytes32 userSalt, address predictedToken) =
            prepareLaunch(input);
        _logSummary(cfg, userSalt, predictedToken);

        if (!cfg.confirmLaunch) {
            console2.log("Status: DRY RUN ONLY (set CONFIRM_POUR_LAUNCH=yes to broadcast)");
            return (predictedToken, bytes32(0), false);
        }

        if (input.launcherPk != 0) {
            vm.startBroadcast(input.launcherPk);
        } else {
            vm.startBroadcast(cfg.launcher);
        }

        (token, poolId) = LaunchFactory(payable(cfg.factory)).launch{value: cfg.devBuyQuote}(params);
        require(token == predictedToken, "POUR_LAUNCH:PREDICTED_TOKEN_MISMATCH");
        require(
            VanityCloneLib.hasSuffix(token, VanityCloneLib.DEFAULT_VANITY_SUFFIX, VanityCloneLib.DEFAULT_VANITY_MASK),
            "POUR_LAUNCH:INVALID_VANITY_SALT"
        );

        if (cfg.lockFee) {
            LaunchHook(payable(cfg.hook)).lockFeePermanently(poolId);
        }

        vm.stopBroadcast();

        console2.log("Status:   LAUNCHED");
        console2.log("Token:   ", token);
        console2.log("PoolId:  ", vm.toString(poolId));
        return (token, poolId, true);
    }

    function _loadInputFromEnv() internal view returns (LaunchPourInput memory input) {
        uint256 feeBpsRaw = vm.envOr("POUR_LAUNCH_FEE_BPS", uint256(100));
        require(
            feeBpsRaw == 100 || feeBpsRaw == 200 || feeBpsRaw == 300 || feeBpsRaw == 500, "POUR_LAUNCH:INVALID_FEE_TIER"
        );

        string memory confirm = vm.envOr("CONFIRM_POUR_LAUNCH", string(""));
        uint256 launcherPk = vm.envOr("POUR_LAUNCHER_PRIVATE_KEY", uint256(0));

        input = LaunchPourInput({
            factory: vm.envOr("POUR_LAUNCH_FACTORY", address(0)),
            launcherPk: launcherPk,
            launcher: launcherPk != 0 ? vm.addr(launcherPk) : address(0),
            marketingWalletRaw: vm.envOr("POUR_MARKETING_WALLET", string("")),
            marketingWallet: address(0),
            treasuryWalletRaw: vm.envOr("POUR_TREASURY_WALLET", string("")),
            treasuryWallet: address(0),
            name: vm.envOr("POUR_LAUNCH_NAME", string("POUR")),
            symbol: vm.envOr("POUR_LAUNCH_SYMBOL", string("POUR")),
            quoteAsset: address(0),
            // Validated above to be one of `{100, 200, 300, 500}`.
            // forge-lint: disable-next-line(unsafe-typecast)
            totalFeeBps: uint16(feeBpsRaw),
            burnBps: LaunchHookMath.POUR_SPLIT_BURN_BPS,
            dividendBps: LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS,
            marketingBps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS,
            treasuryBps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS,
            antiSniperEnabled: vm.envOr("POUR_LAUNCH_ANTI_SNIPER", false),
            devBuyQuote: vm.envOr("POUR_LAUNCH_DEV_BUY_WEI", uint256(0)),
            minDevTokensOut: vm.envOr("POUR_LAUNCH_MIN_DEV_OUT", uint256(0)),
            userSalt: vm.envOr("POUR_LAUNCH_USER_SALT", bytes32(0)),
            lockFee: vm.envOr("POUR_LAUNCH_LOCK_FEE", true),
            confirmLaunch: keccak256(bytes(confirm)) == CONFIRM_YES_HASH
        });
    }

    function _resolveWallet(string memory raw, address fallbackAddr, string memory zeroErr, string memory checksumErr)
        internal
        pure
        returns (address parsed)
    {
        if (bytes(raw).length > 0) {
            parsed = vm.parseAddress(raw);
            require(parsed != address(0), zeroErr);
            require(keccak256(bytes(raw)) == keccak256(bytes(vm.toString(parsed))), checksumErr);
            return parsed;
        }
        require(fallbackAddr != address(0), zeroErr);
        return fallbackAddr;
    }

    function _logSummary(ValidatedConfig memory cfg, bytes32 userSalt, address predictedToken) internal pure {
        console2.log("=== POUR_SPLIT Launch Summary ===");
        console2.log("Factory:            ", cfg.factory);
        console2.log("LaunchHook:         ", cfg.hook);
        console2.log("Launcher:           ", cfg.launcher);
        console2.log("Name:               ", cfg.name);
        console2.log("Symbol:             ", cfg.symbol);
        console2.log("Fee tier (bps):     ", uint256(cfg.totalFeeBps));
        console2.log("Quote asset:        HYPE (0x0000000000000000000000000000000000000000)");
        console2.log("Anti-sniper:        ", cfg.antiSniperEnabled);
        console2.log("Dev buy (wei):      ", cfg.devBuyQuote);
        console2.log("Marketing wallet:   ", cfg.marketingWallet, "(1500 bps)");
        console2.log("Treasury wallet:    ", cfg.treasuryWallet, "(1500 bps)");
        console2.log("Burn share (bps):   ", uint256(LaunchHookMath.POUR_SPLIT_BURN_BPS));
        console2.log("Dividend HYPE (bps):", uint256(LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS));
        console2.log("Lock fee permanently:", cfg.lockFee);
        console2.log("User salt:          ", vm.toString(userSalt));
        console2.log("Predicted token:    ", predictedToken);
    }
}
