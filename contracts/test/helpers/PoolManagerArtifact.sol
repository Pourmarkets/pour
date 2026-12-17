// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";

/// @dev Compiles Uniswap v4 `PoolManager` under 0.8.26 so `deployCode("PoolManager.sol:PoolManager", ...)` resolves cleanly.
contract PoolManagerArtifact is PoolManager {
    constructor(address initialOwner) PoolManager(initialOwner) {}
}
