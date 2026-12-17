// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IMontraRegistry} from "../interfaces/IPourInterfaces.sol";
import {PourErrors} from "../libraries/PourErrors.sol";

/// @title IMontraProtocolDirectory
/// @notice Minimal read interface for the canonical Montra Protocol Directory contract.
interface IMontraProtocolDirectory {
    /// @notice Resolves a named Montra protocol contract address by key (e.g., `bytes32("lens")`).
    function get(bytes32 key) external view returns (address);

    /// @notice Returns true if `hook` is a known hook recognized by the Montra protocol directory.
    function isKnownHook(address hook) external view returns (bool);
}

/// @title MontraRegistryAdapter
/// @notice Trustless, immutable `IMontraRegistry` adapter verifying Montra origin tokens via live directory and lens queries.
contract MontraRegistryAdapter is IMontraRegistry {
    /// @notice Directory lookup key resolving the active Montra Lens contract.
    // Fixed ASCII literal `"lens"` right-padded into `bytes32` per Montra Directory spec.
    // forge-lint: disable-next-line(unsafe-typecast)
    bytes32 public constant LENS_KEY = bytes32("lens");

    /// @notice Function selector for Montra Lens `tokenView(address)` (`0x72d9d212`).
    // Standard 4-byte ABI selector extraction from `keccak256`.
    // forge-lint: disable-next-line(unsafe-typecast)
    bytes4 public constant TOKEN_VIEW_SELECTOR = bytes4(keccak256("tokenView(address)"));

    /// @notice Canonical Montra Protocol Directory queried for lens resolution and hook verification.
    address public immutable montraDirectory;

    /// @notice Deploys the trustless adapter bound permanently to `montraDirectory_`.
    /// @param montraDirectory_ Canonical deployed Montra Protocol Directory contract address.
    constructor(address montraDirectory_) {
        if (montraDirectory_ == address(0) || montraDirectory_.code.length == 0) {
            revert PourErrors.ZeroAddress();
        }
        montraDirectory = montraDirectory_;
    }

    /// @notice Safely resolves the active Montra Lens address from `montraDirectory`.
    /// @return lens Resolved Montra Lens address, or `address(0)` on call failure or malformed ABI encoding.
    function resolveLens() public view returns (address lens) {
        (
            bool ok,
            bytes memory ret
            // Read-only staticcall to immutable Montra directory; may be invoked inside view loops.
            // forge-lint: disable-next-line(calls-loop)
        ) = montraDirectory.staticcall(abi.encodeCall(IMontraProtocolDirectory.get, (LENS_KEY)));
        if (!ok || ret.length != 32) return address(0);

        // `ret.length == 32` verified above; upper 96 bits verified zero before narrowing to `uint160`.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 word = uint256(bytes32(ret));
        if (word >> 160 != 0) return address(0);
        // forge-lint: disable-next-line(unsafe-typecast)
        lens = address(uint160(word));
    }

    /// @notice Queries the live Montra Lens for `token` and verifies its pool key and canonical Montra hook.
    /// @param token Candidate Montra origin token address to verify.
    /// @return registered True if `token` belongs to a verified Montra pool with a known Montra hook.
    /// @return key Verified Uniswap V4 `PoolKey` returned by the Montra Lens (empty when `registered` is false).
    function getMontraPoolKey(address token) public view returns (bool registered, PoolKey memory key) {
        if (token == address(0) || token.code.length == 0) return (false, key);

        address lens = resolveLens();
        if (lens == address(0) || lens.code.length == 0) return (false, key);

        // Read-only staticcall to Montra Lens; non-mutating and safe in view callers.
        // forge-lint: disable-next-line(calls-loop)
        (bool ok, bytes memory ret) = lens.staticcall(abi.encodeWithSelector(TOKEN_VIEW_SELECTOR, token));
        if (!ok || ret.length < 160) return (false, key);

        uint256 w0;
        uint256 w1;
        uint256 w2;
        uint256 w3;
        uint256 w4;
        // Read the first five 32-byte PoolKey words without abi.decode so dirty upper bits return false instead of reverting.
        assembly ("memory-safe") {
            let ptr := add(ret, 0x20)
            w0 := mload(ptr)
            w1 := mload(add(ptr, 0x20))
            w2 := mload(add(ptr, 0x40))
            w3 := mload(add(ptr, 0x60))
            w4 := mload(add(ptr, 0x80))
        }

        if ((w0 >> 160 != 0) || (w1 >> 160 != 0) || (w2 >> 24 != 0) || (w4 >> 160 != 0)) {
            return (false, key);
        }

        // Two's-complement ABI word for `int24` tick spacing, explicitly range-checked immediately below.
        // forge-lint: disable-next-line(unsafe-typecast)
        int256 tickSpacingWord = int256(w3);
        if (tickSpacingWord < type(int24).min || tickSpacingWord > type(int24).max) {
            return (false, key);
        }

        // Upper bits of `w0`, `w1`, `w2`, `w4` and bounds of `tickSpacingWord` were explicitly checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        address c0 = address(uint160(w0));
        // forge-lint: disable-next-line(unsafe-typecast)
        address c1 = address(uint160(w1));
        // forge-lint: disable-next-line(unsafe-typecast)
        uint24 fee = uint24(w2);
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 tickSpacing = int24(tickSpacingWord);
        // forge-lint: disable-next-line(unsafe-typecast)
        address hookAddr = address(uint160(w4));

        if ((c0 != token && c1 != token) || c0 >= c1 || hookAddr == address(0)) {
            return (false, key);
        }

        (
            bool hookOk,
            bytes memory hookRet
            // Read-only staticcall to immutable Montra directory; `hookRet.length == 32` checked before `bytes32` cast.
            // forge-lint: disable-next-line(calls-loop)
        ) = montraDirectory.staticcall(abi.encodeCall(IMontraProtocolDirectory.isKnownHook, (hookAddr)));
        // forge-lint: disable-next-line(unsafe-typecast)
        if (!hookOk || hookRet.length != 32 || uint256(bytes32(hookRet)) != 1) {
            return (false, key);
        }

        key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(hookAddr)
        });
        return (true, key);
    }

    /// @inheritdoc IMontraRegistry
    function isRegistered(address token) external view override returns (bool registered) {
        (registered,) = getMontraPoolKey(token);
    }

    /// @notice Batch-checks whether each token address in `tokens` is a verified Montra origin token.
    /// @param tokens Array of candidate token addresses to verify.
    /// @return results Boolean verification result per input token, preserving index order.
    function isRegisteredBatch(address[] calldata tokens) external view returns (bool[] memory results) {
        uint256 len = tokens.length;
        results = new bool[](len);
        for (uint256 i; i < len; ++i) {
            (results[i],) = getMontraPoolKey(tokens[i]);
        }
    }
}
