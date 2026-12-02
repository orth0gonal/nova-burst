// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {NovaSettlementRegistry} from "../src/NovaSettlementRegistry.sol";

contract NovaSettlementRegistryTest is Test {
    event MatchSettled(
        bytes32 indexed matchId,
        address indexed winner,
        bytes32 settlementHash,
        uint256 pot,
        uint256 bonus,
        uint256 totalItemSpend,
        uint64 paymentChainId,
        bytes32[] paymentTxs
    );
    event SettlerUpdated(address indexed settler, bool allowed);

    NovaSettlementRegistry internal registry;
    address internal owner = address(this);
    address internal settler = makeAddr("settler");
    address internal stranger = makeAddr("stranger");
    address internal winner = makeAddr("winner");

    function setUp() public {
        registry = new NovaSettlementRegistry(settler);
    }

    function _record(bytes32 matchId) internal pure returns (NovaSettlementRegistry.MatchRecord memory r) {
        r = NovaSettlementRegistry.MatchRecord({
            matchId: matchId,
            winner: address(0xBEEF),
            settlementHash: keccak256("plan"),
            pot: 2_000_000,
            bonus: 500_000,
            totalItemSpend: 120_000,
            paymentChainId: 11155111,
            paymentCount: 3,
            settledAt: 0
        });
    }

    function _txs() internal pure returns (bytes32[] memory txs) {
        txs = new bytes32[](3);
        txs[0] = keccak256("tx0");
        txs[1] = keccak256("tx1");
        txs[2] = keccak256("tx2");
    }

    function test_Constructor() public view {
        assertEq(registry.owner(), owner);
        assertTrue(registry.settlers(settler));
        assertEq(registry.matchCount(), 0);
    }

    function test_SettlerCanRecord_EmitsEvent() public {
        bytes32 id = keccak256("match-1");
        NovaSettlementRegistry.MatchRecord memory r = _record(id);
        r.winner = winner;
        r.settledAt = 42; // must be overwritten
        bytes32[] memory txs = _txs();

        vm.warp(1_800_000_000);
        vm.expectEmit(true, true, false, true, address(registry));
        emit MatchSettled(id, winner, r.settlementHash, r.pot, r.bonus, r.totalItemSpend, r.paymentChainId, txs);

        vm.prank(settler);
        registry.recordSettlement(r, txs);

        assertTrue(registry.isRecorded(id));
        assertEq(registry.matchCount(), 1);
        NovaSettlementRegistry.MatchRecord memory got = registry.getMatch(id);
        assertEq(got.matchId, id);
        assertEq(got.winner, winner);
        assertEq(got.settlementHash, r.settlementHash);
        assertEq(got.pot, r.pot);
        assertEq(got.bonus, r.bonus);
        assertEq(got.totalItemSpend, r.totalItemSpend);
        assertEq(got.paymentChainId, r.paymentChainId);
        assertEq(got.paymentCount, r.paymentCount);
        assertEq(got.settledAt, uint64(1_800_000_000));
    }

    function test_DrawWithZeroWinner() public {
        bytes32 id = keccak256("draw");
        NovaSettlementRegistry.MatchRecord memory r = _record(id);
        r.winner = address(0);
        vm.prank(settler);
        registry.recordSettlement(r, new bytes32[](0));
        assertEq(registry.getMatch(id).winner, address(0));
        assertTrue(registry.isRecorded(id));
    }

    function test_RevertWhen_NotSettler() public {
        vm.prank(stranger);
        vm.expectRevert(NovaSettlementRegistry.NotSettler.selector);
        registry.recordSettlement(_record(keccak256("m")), _txs());
    }

    function test_RevertWhen_Duplicate() public {
        bytes32 id = keccak256("dup");
        vm.startPrank(settler);
        registry.recordSettlement(_record(id), _txs());
        vm.expectRevert(NovaSettlementRegistry.AlreadyRecorded.selector);
        registry.recordSettlement(_record(id), _txs());
        vm.stopPrank();
        assertEq(registry.matchCount(), 1);
    }

    function test_RevertWhen_ZeroMatchId() public {
        vm.prank(settler);
        vm.expectRevert(NovaSettlementRegistry.ZeroMatchId.selector);
        registry.recordSettlement(_record(bytes32(0)), _txs());
    }

    function test_OwnerCanAddAndRemoveSettler() public {
        vm.expectEmit(true, false, false, true, address(registry));
        emit SettlerUpdated(stranger, true);
        registry.setSettler(stranger, true);
        assertTrue(registry.settlers(stranger));

        vm.prank(stranger);
        registry.recordSettlement(_record(keccak256("s")), _txs());

        vm.expectEmit(true, false, false, true, address(registry));
        emit SettlerUpdated(stranger, false);
        registry.setSettler(stranger, false);
        assertFalse(registry.settlers(stranger));

        vm.prank(stranger);
        vm.expectRevert(NovaSettlementRegistry.NotSettler.selector);
        registry.recordSettlement(_record(keccak256("s2")), _txs());
    }

    function test_RevertWhen_NonOwnerSetsSettler() public {
        vm.prank(stranger);
        vm.expectRevert(NovaSettlementRegistry.NotOwner.selector);
        registry.setSettler(stranger, true);

        vm.prank(settler);
        vm.expectRevert(NovaSettlementRegistry.NotOwner.selector);
        registry.setSettler(settler, false);
    }

    function test_UnrecordedMatchIsEmpty() public view {
        assertFalse(registry.isRecorded(keccak256("none")));
        assertEq(registry.getMatch(keccak256("none")).settledAt, 0);
    }
}
