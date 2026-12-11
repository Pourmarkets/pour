// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IMontraProtocolDirectory, MontraRegistryAdapter} from "../src/adapters/MontraRegistryAdapter.sol";
import {IMontraRegistry} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockMontraToken {}

contract MockMontraDirectory {
    bytes32 private constant LENS_KEY = bytes32("lens");

    address public lensAddr;
    bool public revertGet;
    bool public useRawGet;
    bytes public rawGetReturn;

    mapping(address hook => bool) public knownHooks;
    bool public revertIsKnownHook;
    bool public useRawHook;
    bytes public rawHookReturn;

    function setLens(address lens_) external {
        lensAddr = lens_;
        useRawGet = false;
        revertGet = false;
    }

    function setRawGet(bytes memory raw_) external {
        rawGetReturn = raw_;
        useRawGet = true;
        revertGet = false;
    }

    function setRevertGet(bool shouldRevert) external {
        revertGet = shouldRevert;
    }

    function setKnownHook(address hook, bool known) external {
        knownHooks[hook] = known;
        useRawHook = false;
        revertIsKnownHook = false;
    }

    function setRawHook(bytes memory raw_) external {
        rawHookReturn = raw_;
        useRawHook = true;
        revertIsKnownHook = false;
    }

    function setRevertIsKnownHook(bool shouldRevert) external {
        revertIsKnownHook = shouldRevert;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (data.length < 4) revert("SHORT_CALLDATA");
        bytes4 selector = bytes4(data[:4]);

        if (selector == IMontraProtocolDirectory.get.selector) {
            if (revertGet) revert("DIR_GET_REVERT");
            if (useRawGet) return rawGetReturn;
            if (data.length < 36) revert("SHORT_GET_ARG");
            bytes32 key = abi.decode(data[4:], (bytes32));
            address resolved = key == LENS_KEY ? lensAddr : address(0);
            return abi.encode(resolved);
        }

        if (selector == IMontraProtocolDirectory.isKnownHook.selector) {
            if (revertIsKnownHook) revert("DIR_HOOK_REVERT");
            if (useRawHook) return rawHookReturn;
            if (data.length < 36) revert("SHORT_HOOK_ARG");
            address hook = abi.decode(data[4:], (address));
            return abi.encode(knownHooks[hook]);
        }

        revert("UNSUPPORTED_SELECTOR");
    }
}

contract MockMontraLens {
    bytes4 private constant TOKEN_VIEW_SELECTOR = bytes4(keccak256("tokenView(address)"));

    mapping(address token => bytes) private _rawResponses;
    mapping(address token => bool) private _reverts;

    function setTokenViewRaw(address token, bytes memory rawResponse) external {
        _rawResponses[token] = rawResponse;
        _reverts[token] = false;
    }

    function setTokenViewReverts(address token, bool shouldRevert) external {
        _reverts[token] = shouldRevert;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        if (data.length < 36 || bytes4(data[:4]) != TOKEN_VIEW_SELECTOR) {
            revert("BAD_LENS_CALL");
        }
        address token = abi.decode(data[4:], (address));
        if (_reverts[token]) revert("TOKEN_VIEW_REVERT");
        return _rawResponses[token];
    }
}

contract MontraRegistryAdapterTest is Test {
    bytes32 internal constant LENS_KEY = bytes32("lens");
    bytes4 internal constant TOKEN_VIEW_SELECTOR = 0x72d9d212;
    uint24 internal constant DYNAMIC_FEE_FLAG = 0x800000;
    int24 internal constant DEFAULT_TICK_SPACING = 200;

    MockMontraDirectory internal directory;
    MockMontraLens internal lens;
    MontraRegistryAdapter internal adapter;

    address internal montraHook = makeAddr("montraHook");
    MockMontraToken internal tokenA;
    MockMontraToken internal tokenB;

    function setUp() public {
        directory = new MockMontraDirectory();
        lens = new MockMontraLens();
        directory.setLens(address(lens));
        directory.setKnownHook(montraHook, true);

        adapter = new MontraRegistryAdapter(address(directory));
        tokenA = new MockMontraToken();
        tokenB = new MockMontraToken();
    }

    function _encodePoolWords(uint256 w0, uint256 w1, uint256 w2, uint256 w3, uint256 w4)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(w0, w1, w2, w3, w4);
    }

    function _encodeValidPool(address c0, address c1, uint24 fee, int24 tickSpacing, address hook)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(c0, c1, fee, tickSpacing, hook);
    }

    function _assertEmptyKey(PoolKey memory key) internal pure {
        assertEq(Currency.unwrap(key.currency0), address(0));
        assertEq(Currency.unwrap(key.currency1), address(0));
        assertEq(key.fee, 0);
        assertEq(key.tickSpacing, 0);
        assertEq(address(key.hooks), address(0));
    }

    function test_constructor_revertsZeroAddressAndEoa() public {
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new MontraRegistryAdapter(address(0));

        address eoa = makeAddr("eoaDirectory");
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new MontraRegistryAdapter(eoa);
    }

    function test_constructor_setsDirectoryAndConstants() public view {
        assertEq(adapter.montraDirectory(), address(directory));
        assertEq(adapter.LENS_KEY(), LENS_KEY);
        assertEq(adapter.TOKEN_VIEW_SELECTOR(), TOKEN_VIEW_SELECTOR);
        assertEq(adapter.resolveLens(), address(lens));
        assertTrue(IMontraRegistry(address(adapter)).isRegistered(address(tokenA)) == false);
    }

    function test_registeredToken_whenTokenIsCurrency1AndNativeQuote() public {
        address tok = address(tokenA);
        lens.setTokenViewRaw(tok, _encodeValidPool(address(0), tok, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook));

        assertTrue(adapter.isRegistered(tok));

        (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(tok);
        assertTrue(registered);
        assertEq(Currency.unwrap(key.currency0), address(0));
        assertEq(Currency.unwrap(key.currency1), tok);
        assertEq(key.fee, DYNAMIC_FEE_FLAG);
        assertEq(key.tickSpacing, DEFAULT_TICK_SPACING);
        assertEq(address(key.hooks), montraHook);
    }

    function test_registeredToken_whenTokenIsCurrency0AndExtendedPayload() public {
        (address low, address high) =
            address(tokenA) < address(tokenB) ? (address(tokenA), address(tokenB)) : (address(tokenB), address(tokenA));

        bytes memory prefix = _encodeValidPool(low, high, 3000, 60, montraHook);
        // Simulate live 1,600-byte Montra Lens struct payload (160-byte PoolKey prefix + 1,440 bytes trailing fields).
        bytes memory extended = abi.encodePacked(prefix, new bytes(1440));
        assertEq(extended.length, 1600);

        lens.setTokenViewRaw(low, extended);

        assertTrue(adapter.isRegistered(low));
        (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(low);
        assertTrue(registered);
        assertEq(Currency.unwrap(key.currency0), low);
        assertEq(Currency.unwrap(key.currency1), high);
        assertEq(key.fee, 3000);
        assertEq(key.tickSpacing, 60);
        assertEq(address(key.hooks), montraHook);
    }

    function test_unregistered_zeroPrecompileEoaAndRevertingLensNeverRevert() public {
        address eoa = makeAddr("eoaToken");
        address precompile = address(1);
        address revertingToken = address(tokenA);
        lens.setTokenViewReverts(revertingToken, true);

        address[4] memory candidates = [address(0), precompile, eoa, revertingToken];
        for (uint256 i; i < candidates.length; ++i) {
            assertFalse(adapter.isRegistered(candidates[i]));
            (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(candidates[i]);
            assertFalse(registered);
            _assertEmptyKey(key);
        }
    }

    function test_spoofedPoolKey_differentTokenReturnsFalse() public {
        address claimed = address(tokenA);
        address realToken = address(tokenB);

        lens.setTokenViewRaw(
            claimed, _encodeValidPool(address(0), realToken, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook)
        );

        assertFalse(adapter.isRegistered(claimed));
        (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(claimed);
        assertFalse(registered);
        _assertEmptyKey(key);
    }

    function test_spoofedPoolKey_unsortedOrEqualCurrenciesReturnFalse() public {
        (address low, address high) =
            address(tokenA) < address(tokenB) ? (address(tokenA), address(tokenB)) : (address(tokenB), address(tokenA));

        // Reversed ordering: high > low
        lens.setTokenViewRaw(high, _encodeValidPool(high, low, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook));
        assertFalse(adapter.isRegistered(high));

        // Identical currencies: c0 == c1 == low
        lens.setTokenViewRaw(low, _encodeValidPool(low, low, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook));
        assertFalse(adapter.isRegistered(low));
    }

    function test_spoofedPoolKey_unknownOrZeroHookReturnsFalse() public {
        address tok = address(tokenA);
        address unknownHook = makeAddr("unknownHook");

        lens.setTokenViewRaw(
            tok, _encodeValidPool(address(0), tok, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, unknownHook)
        );
        assertFalse(adapter.isRegistered(tok));

        // Even if a malicious directory marks address(0) known, adapter must reject hook == address(0).
        directory.setKnownHook(address(0), true);
        lens.setTokenViewRaw(tok, _encodeValidPool(address(0), tok, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, address(0)));
        assertFalse(adapter.isRegistered(tok));
    }

    function test_malformedLensReturn_shortLengthsReturnFalse() public {
        address tok = address(tokenA);
        uint256[4] memory shortLens = [uint256(0), 32, 128, 159];

        for (uint256 i; i < shortLens.length; ++i) {
            lens.setTokenViewRaw(tok, new bytes(shortLens[i]));
            assertFalse(adapter.isRegistered(tok));
            (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(tok);
            assertFalse(registered);
            _assertEmptyKey(key);
        }
    }

    function test_malformedLensReturn_dirtyUpperAddressAndFeeBitsReturnFalse() public {
        address tok = address(tokenA);
        uint256 tokWord = uint256(uint160(tok));
        uint256 hookWord = uint256(uint160(montraHook));

        // Dirty upper 96 bits on currency0 (while low 160 bits equal address(0) or tok).
        lens.setTokenViewRaw(
            tok,
            _encodePoolWords(
                uint256(1) << 160, tokWord, DYNAMIC_FEE_FLAG, uint256(uint24(DEFAULT_TICK_SPACING)), hookWord
            )
        );
        assertFalse(adapter.isRegistered(tok));

        uint256 highQuoteWord = uint256(uint160(type(uint160).max));
        lens.setTokenViewRaw(
            tok,
            _encodePoolWords(
                tokWord | (uint256(1) << 160), highQuoteWord, DYNAMIC_FEE_FLAG, uint256(int256(200)), hookWord
            )
        );
        assertFalse(adapter.isRegistered(tok));

        // Dirty upper 96 bits on currency1 (while low 160 bits equal tok).
        lens.setTokenViewRaw(
            tok, _encodePoolWords(0, tokWord | (uint256(1) << 255), DYNAMIC_FEE_FLAG, uint256(int256(200)), hookWord)
        );
        assertFalse(adapter.isRegistered(tok));

        // Dirty upper bits on uint24 fee (bit 24 set).
        lens.setTokenViewRaw(
            tok,
            _encodePoolWords(0, tokWord, uint256(DYNAMIC_FEE_FLAG) | (uint256(1) << 24), uint256(int256(200)), hookWord)
        );
        assertFalse(adapter.isRegistered(tok));

        // Dirty upper 96 bits on hooks address.
        lens.setTokenViewRaw(
            tok, _encodePoolWords(0, tokWord, DYNAMIC_FEE_FLAG, uint256(int256(200)), hookWord | (uint256(0xff) << 160))
        );
        assertFalse(adapter.isRegistered(tok));
    }

    function test_tickSpacing_validSignedBoundariesAndRejectsInvalidInt256() public {
        address tok = address(tokenA);
        uint256 tokWord = uint256(uint160(tok));
        uint256 hookWord = uint256(uint160(montraHook));

        // Valid properly sign-extended negative tickSpacing (-200) and int24 extremes.
        int24[3] memory validTicks = [int24(-200), type(int24).min, type(int24).max];
        for (uint256 i; i < validTicks.length; ++i) {
            lens.setTokenViewRaw(tok, _encodeValidPool(address(0), tok, DYNAMIC_FEE_FLAG, validTicks[i], montraHook));
            (bool registered, PoolKey memory key) = adapter.getMontraPoolKey(tok);
            assertTrue(registered);
            assertEq(key.tickSpacing, validTicks[i]);
        }

        // Invalid tickSpacing encodings: zero-extended negative, out-of-range +1 / -1, dirty top bits, int256 min/max.
        uint256[6] memory invalidWords = [
            uint256(uint24(int24(-200))), // 0x00...00ffff38 (missing 256-bit sign extension)
            uint256(int256(type(int24).max) + 1),
            uint256(int256(type(int24).min) - 1),
            (uint256(1) << 255) | uint256(200),
            uint256(type(int256).min),
            uint256(type(int256).max)
        ];

        for (uint256 i; i < invalidWords.length; ++i) {
            lens.setTokenViewRaw(tok, _encodePoolWords(0, tokWord, DYNAMIC_FEE_FLAG, invalidWords[i], hookWord));
            assertFalse(adapter.isRegistered(tok));
        }
    }

    function test_upstreamDirectoryAndLensFailures_neverRevertAndReturnFalse() public {
        address tok = address(tokenA);
        lens.setTokenViewRaw(tok, _encodeValidPool(address(0), tok, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook));
        assertTrue(adapter.isRegistered(tok));

        // 1. Directory get(LENS_KEY) reverts.
        directory.setRevertGet(true);
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        // 2. Directory get(LENS_KEY) returns wrong byte lengths (0, 31, 64).
        directory.setRawGet("");
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        directory.setRawGet(new bytes(31));
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        directory.setRawGet(abi.encode(address(lens), uint256(1)));
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        // 3. Directory get(LENS_KEY) returns dirty upper 96 bits.
        directory.setRawGet(abi.encodePacked(uint256(uint160(address(lens))) | (uint256(1) << 160)));
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        // 4. Directory returns address(0) or an EOA with no bytecode for lens.
        directory.setLens(address(0));
        assertEq(adapter.resolveLens(), address(0));
        assertFalse(adapter.isRegistered(tok));

        address eoaLens = makeAddr("eoaLens");
        directory.setLens(eoaLens);
        assertEq(adapter.resolveLens(), eoaLens);
        assertFalse(adapter.isRegistered(tok));

        // Restore valid lens, now break isKnownHook responses.
        directory.setLens(address(lens));

        // 5. isKnownHook reverts.
        directory.setRevertIsKnownHook(true);
        assertFalse(adapter.isRegistered(tok));

        // 6. isKnownHook returns wrong lengths (0, 64).
        directory.setRawHook("");
        assertFalse(adapter.isRegistered(tok));

        directory.setRawHook(abi.encode(true, uint256(1)));
        assertFalse(adapter.isRegistered(tok));

        // 7. isKnownHook returns dirty boolean (2 instead of 1).
        directory.setRawHook(abi.encode(uint256(2)));
        assertFalse(adapter.isRegistered(tok));

        // Restore valid boolean -> recovers cleanly.
        directory.setKnownHook(montraHook, true);
        assertTrue(adapter.isRegistered(tok));
    }

    function test_isRegisteredBatch_mixedAndEmpty() public {
        address[] memory empty = new address[](0);
        bool[] memory emptyRes = adapter.isRegisteredBatch(empty);
        assertEq(emptyRes.length, 0);

        address validToken = address(tokenA);
        address invalidToken = address(tokenB);
        address eoa = makeAddr("batchEoa");

        lens.setTokenViewRaw(
            validToken, _encodeValidPool(address(0), validToken, DYNAMIC_FEE_FLAG, DEFAULT_TICK_SPACING, montraHook)
        );
        lens.setTokenViewReverts(invalidToken, true);

        address[] memory batch = new address[](4);
        batch[0] = address(0);
        batch[1] = validToken;
        batch[2] = invalidToken;
        batch[3] = eoa;

        bool[] memory results = adapter.isRegisteredBatch(batch);
        assertEq(results.length, 4);
        assertFalse(results[0]);
        assertTrue(results[1]);
        assertFalse(results[2]);
        assertFalse(results[3]);
    }

    function testFuzz_arbitraryAddressNeverReverts(address candidate) public view {
        bool reg = adapter.isRegistered(candidate);
        (bool reg2, PoolKey memory key) = adapter.getMontraPoolKey(candidate);
        assertEq(reg, reg2);
        if (!reg2) {
            _assertEmptyKey(key);
        }
    }

    function testFuzz_malformedUpstreamResponsesNeverRevert(
        bytes memory lensRet,
        bool lensReverts,
        bytes memory hookRet,
        bool hookReverts,
        bytes memory getRet,
        bool getReverts,
        bool useCustomGet
    ) public {
        address tok = address(tokenA);
        if (getReverts) {
            directory.setRevertGet(true);
        } else if (useCustomGet) {
            directory.setRawGet(getRet);
        } else {
            directory.setLens(address(lens));
        }

        if (lensReverts) {
            lens.setTokenViewReverts(tok, true);
        } else {
            lens.setTokenViewRaw(tok, lensRet);
        }

        if (hookReverts) {
            directory.setRevertIsKnownHook(true);
        } else {
            directory.setRawHook(hookRet);
        }

        // Must never revert across any combination of malformed/reverting upstream calls.
        adapter.resolveLens();
        bool reg = adapter.isRegistered(tok);
        (bool reg2,) = adapter.getMontraPoolKey(tok);
        assertEq(reg, reg2);
    }
}
