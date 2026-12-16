// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {FundFiller} from "../script/FundFiller.s.sol";

contract MockMintableERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract FundFillerTest is Test {
    FundFiller private script;

    function setUp() public {
        script = new FundFiller();
    }

    function test_parseTokenAmountHandlesWholeAndFractionalUnits() public view {
        assertEq(script.parseTokenAmount("0", 8), 0);
        assertEq(script.parseTokenAmount("", 8), 0);
        assertEq(script.parseTokenAmount("5", 8), 5e8);
        assertEq(script.parseTokenAmount("0.05", 8), 5_000_000);
        assertEq(script.parseTokenAmount("1.25", 6), 1_250_000);
        assertEq(script.parseTokenAmount(" 2.5 ", 18), 2.5 ether);
        assertEq(script.parseTokenAmount("0.000001", 6), 1);
    }

    function test_parseTokenAmountRevertsOnInvalidInputOrTooManyDecimals() public {
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        script.parseTokenAmount("1.0000001", 6);

        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        script.parseTokenAmount("1.2.3", 18);

        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        script.parseTokenAmount("-5", 18);

        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        script.parseTokenAmount("abc", 18);
    }

    function test_formatHype4() public view {
        assertEq(script.formatHype4(0), "0.0000");
        assertEq(script.formatHype4(0.005 ether), "0.0050");
        assertEq(script.formatHype4(12.3456 ether), "12.3456");
    }

    function test_safeTxOutputModeBuildsExactTransferCalldataAndValuation() public {
        address governance = makeAddr("governance");
        address treasury = makeAddr("treasury");
        address keeper = makeAddr("keeper");

        HardAssetFiller filler = new HardAssetFiller(governance, treasury, keeper);

        // Deploy a mock ERC20 at canonical UBTC address on local chain to test Safe calldata output without RPC.
        address ubtc = script.ELYSIUM_UBTC();
        MockMintableERC20 mockUbtc = new MockMintableERC20("Unit Bitcoin", "UBTC", 8);
        vm.etch(ubtc, address(mockUbtc).code);

        // Seed a filler rate for fallback HYPE valuation: 100,000 satoshis (0.001 BTC) per HYPE => 0.05 BTC = 50 HYPE.
        vm.prank(governance);
        filler.setRate(address(0), ubtc, 100_000, 3600, 50);

        vm.setEnv("POUR_HARD_ASSET_FILLER", vm.toString(address(filler)));
        vm.setEnv("POUR_TREASURY", vm.toString(treasury));
        vm.setEnv("POUR_POOL_MANAGER", vm.toString(address(0)));
        vm.setEnv("FUND_FILLER_PRINT_SAFE_TXS", "true");
        vm.setEnv("FUND_UBTC", "0.05");
        vm.setEnv("FUND_XAUT0", "0");
        vm.setEnv("FUND_EQTSLA", "0");
        vm.setEnv("FUND_EQSPCX", "0");
        vm.setEnv("FUND_WNVDAX", "0");
        vm.setEnv("FUND_WSPYX", "0");
        vm.setEnv("FUND_WQQQX", "0");

        FundFiller.FundingItem[] memory items = script.run();
        assertEq(items.length, 1);
        assertEq(items[0].token, ubtc);
        assertEq(items[0].rawAmount, 5_000_000);
        assertEq(items[0].approxHypeWei, 50 ether);
        assertEq(items[0].transferCalldata, abi.encodeCall(IERC20.transfer, (address(filler), 5_000_000)));
    }
}
