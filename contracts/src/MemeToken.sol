// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IDividendHook, IMemeToken} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title MemeToken
/// @notice Zero-tax, fixed-supply ERC-20 implementation deployed as EIP-1167 minimal proxy clones.
contract MemeToken is ERC20, IMemeToken {
    /// @notice Immutable total token supply minted once during clone initialization (`1,000,000,000` tokens).
    uint256 public constant FIXED_SUPPLY = 1_000_000_000 ether;

    /// @dev Guard preventing initialization of the implementation contract or re-initialization of a clone.
    bool private _initialized;

    /// @notice Optional dividend vault notified on every non-zero mint and transfer (`address(0)` disables hook).
    address public dividendVault;

    /// @dev Clone-local ERC-20 name stored outside the constructor so minimal proxies initialize cleanly.
    string private _tokenName;

    /// @dev Clone-local ERC-20 symbol stored outside the constructor so minimal proxies initialize cleanly.
    string private _tokenSymbol;

    /// @notice Locks the implementation contract against direct initialization.
    constructor() ERC20("", "") {
        _initialized = true;
    }

    /// @inheritdoc IMemeToken
    // `dividendVault_` is intentionally optional (`address(0)` disables dividend hooks for non-dividend modes).
    // forge-lint: disable-next-line(missing-zero-check)
    function initialize(string calldata name_, string calldata symbol_, address initialHolder, address dividendVault_)
        external
        override
    {
        if (_initialized) revert PourErrors.AlreadyInitialized();
        if (initialHolder == address(0)) revert PourErrors.ZeroAddress();

        _initialized = true;
        _tokenName = name_;
        _tokenSymbol = symbol_;
        dividendVault = dividendVault_;

        // Mint after setting `dividendVault` so the vault tracks `initialHolder` from block one.
        _mint(initialHolder, FIXED_SUPPLY);
    }

    /// @inheritdoc ERC20
    function name() public view override returns (string memory) {
        return _tokenName;
    }

    /// @inheritdoc ERC20
    function symbol() public view override returns (string memory) {
        return _tokenSymbol;
    }

    /// @inheritdoc ERC20
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        address vault = dividendVault;
        if (vault != address(0) && value > 0 && from != to) {
            IDividendHook(vault).onTokenTransfer(from, to, value);
        }
    }
}
