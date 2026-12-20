// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract HardAssetFillerTest is Test {
    HardAssetFiller internal filler;
    address internal governance = makeAddr("governance");
    address internal treasury = makeAddr("treasury");
    address internal keeper = makeAddr("keeper");
    address internal reward = makeAddr("reward");

    function setUp() public {
        vm.warp(1_750_000_000);
        filler = new HardAssetFiller(governance, treasury, keeper);
        vm.prank(governance);
        filler.setRateBounds(address(0), reward, 50 ether, 200 ether);
    }

    function test_keeper_rate_move_capped_at_15_pct_while_governance_can_reset_across_gaps() public {
        assertEq(filler.MAX_KEEPER_RATE_MOVE_BPS(), 1500);

        // Initial rate (prevRate == 0) succeeds for keeper anywhere inside governance bounds.
        vm.prank(keeper);
        filler.setRate(address(0), reward, 100 ether, 3600, 50);

        // Exactly +15% and -15% moves succeed for keeper.
        vm.prank(keeper);
        filler.setRate(address(0), reward, 115 ether, 3600, 50);

        // >15% upward move (115 * 1.15 = 132.25 -> 133 reverts).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), reward, 133 ether, 3600, 50);

        // >15% downward move (115 * 0.85 = 97.75 -> 97 reverts).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), reward, 97 ether, 3600, 50);

        // Governance can reset across >15% gaps while still inside rateBounds.
        vm.prank(governance);
        filler.setRate(address(0), reward, 180 ether, 3600, 50);
        (uint256 updatedRate,,,) = filler.rates(address(0), reward);
        assertEq(updatedRate, 180 ether);

        // Out-of-bounds rate still reverts even for governance.
        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), reward, 201 ether, 3600, 50);
    }
}
