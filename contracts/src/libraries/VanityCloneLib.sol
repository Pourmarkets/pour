// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {PourErrors} from "./PourErrors.sol";

/// @title VanityCloneLib
/// @notice Deterministic EIP-1167 minimal proxy deployment helpers with vanity suffix verification.
library VanityCloneLib {
    /// @notice Default 16-bit vanity address suffix (`0x...901d`).
    uint256 internal constant DEFAULT_VANITY_SUFFIX = 0x901d;

    /// @notice Bitmask covering the lowest 16 bits for the default 4-hex vanity suffix.
    uint256 internal constant DEFAULT_VANITY_MASK = 0xffff;

    /// @notice Predicts the deterministic EIP-1167 clone address for `(implementation, salt, deployer)`.
    /// @param implementation Logic contract address delegated to by the clone.
    /// @param salt CREATE2 salt used for deterministic deployment.
    /// @param deployer Contract address executing `CREATE2`.
    /// @return predicted Deterministic address of the clone.
    function predictClone(address implementation, bytes32 salt, address deployer)
        internal
        pure
        returns (address predicted)
    {
        return Clones.predictDeterministicAddress(implementation, salt, deployer);
    }

    /// @notice Returns true if `addr` matches `suffix` under `mask`.
    /// @param addr Address to test.
    /// @param suffix Expected trailing bits.
    /// @param mask Bitmask isolating the suffix bits to compare.
    function hasSuffix(address addr, uint256 suffix, uint256 mask) internal pure returns (bool) {
        return (uint256(uint160(addr)) & mask) == (suffix & mask);
    }

    /// @notice Deterministically deploys an EIP-1167 clone of `implementation` using `salt`.
    /// @param implementation Non-zero logic contract address.
    /// @param salt CREATE2 salt used for deployment.
    /// @return instance Deployed clone address.
    function deployClone(address implementation, bytes32 salt) internal returns (address instance) {
        if (implementation == address(0)) revert PourErrors.ZeroAddress();
        return Clones.cloneDeterministic(implementation, salt);
    }

    /// @notice Deterministically deploys an EIP-1167 clone after verifying its predicted vanity suffix.
    /// @param implementation Non-zero logic contract address.
    /// @param salt CREATE2 salt mined for the desired suffix.
    /// @param suffix Expected trailing bits.
    /// @param mask Bitmask isolating the suffix bits to verify.
    /// @return instance Deployed clone address matching `(suffix, mask)`.
    function deployVanityClone(address implementation, bytes32 salt, uint256 suffix, uint256 mask)
        internal
        returns (address instance)
    {
        if (implementation == address(0)) revert PourErrors.ZeroAddress();
        address predicted = predictClone(implementation, salt, address(this));
        if (!hasSuffix(predicted, suffix, mask)) revert PourErrors.InvalidVanitySuffix();
        return Clones.cloneDeterministic(implementation, salt);
    }
}
