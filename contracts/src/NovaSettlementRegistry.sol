// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title NovaSettlementRegistry
/// @notice Append-only, fund-less audit log of Nova Burst match settlements.
/// @dev The off-chain settlement agent executes USDC payments through HSP
///      (HashKey Settlement Platform) on a separate payment chain and then
///      records the outcome here. This contract never holds or moves funds;
///      it only stores a tamper-evident record per match.
contract NovaSettlementRegistry {
    /// @notice A recorded match settlement.
    struct MatchRecord {
        bytes32 matchId; // keccak of the off-chain match id
        address winner; // winner's payment-agent address (address(0) for a draw)
        bytes32 settlementHash; // keccak256 of the canonical JSON settlement plan
        uint256 pot; // USDC base units (6 decimals)
        uint256 bonus; // loser bonus paid to winner (6 decimals)
        uint256 totalItemSpend; // item micropayments in the match (6 decimals)
        uint64 paymentChainId; // chain where HSP payments settled (e.g. 11155111)
        uint32 paymentCount; // number of HSP payments in the match
        uint64 settledAt; // block.timestamp, set by the contract
    }

    /// @notice Emitted when a match settlement is recorded.
    /// @param paymentTxs Transaction hashes of the HSP payments on the payment chain
    ///        (kept only in the event, not in storage).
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

    /// @notice Emitted when a settler is added or removed.
    event SettlerUpdated(address indexed settler, bool allowed);

    /// @notice Caller is not an allowed settler.
    error NotSettler();
    /// @notice Caller is not the owner.
    error NotOwner();
    /// @notice A settlement for this matchId already exists.
    error AlreadyRecorded();
    /// @notice matchId must be non-zero.
    error ZeroMatchId();

    /// @notice Contract owner, allowed to manage settlers.
    address public owner;

    /// @notice Addresses allowed to record settlements.
    mapping(address => bool) public settlers;

    mapping(bytes32 => MatchRecord) private _matches;
    uint256 private _matchCount;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlySettler() {
        if (!settlers[msg.sender]) revert NotSettler();
        _;
    }

    /// @param initialSettler Address of the off-chain settlement agent.
    constructor(address initialSettler) {
        owner = msg.sender;
        settlers[initialSettler] = true;
        emit SettlerUpdated(initialSettler, true);
    }

    /// @notice Record the settlement of a match. Each matchId can be recorded once.
    /// @dev `r.settledAt` is ignored and overwritten with `block.timestamp`.
    /// @param r The match record.
    /// @param paymentTxs HSP payment tx hashes on the payment chain (event only).
    function recordSettlement(MatchRecord calldata r, bytes32[] calldata paymentTxs)
        external
        onlySettler
    {
        if (r.matchId == bytes32(0)) revert ZeroMatchId();
        if (_matches[r.matchId].settledAt != 0) revert AlreadyRecorded();

        MatchRecord memory rec = r;
        rec.settledAt = uint64(block.timestamp);
        _matches[r.matchId] = rec;
        unchecked {
            ++_matchCount;
        }

        emit MatchSettled(
            r.matchId,
            r.winner,
            r.settlementHash,
            r.pot,
            r.bonus,
            r.totalItemSpend,
            r.paymentChainId,
            paymentTxs
        );
    }

    /// @notice Get the stored record for a match (all-zero if not recorded).
    function getMatch(bytes32 matchId) external view returns (MatchRecord memory) {
        return _matches[matchId];
    }

    /// @notice Whether a settlement for `matchId` has been recorded.
    function isRecorded(bytes32 matchId) external view returns (bool) {
        return _matches[matchId].settledAt != 0;
    }

    /// @notice Number of recorded matches.
    function matchCount() external view returns (uint256) {
        return _matchCount;
    }

    /// @notice Allow or revoke a settler. Only the owner may call.
    function setSettler(address settler, bool allowed) external onlyOwner {
        settlers[settler] = allowed;
        emit SettlerUpdated(settler, allowed);
    }
}
