// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ERC-20 + EIP-2612 surface used by NovaMandate (Circle USDC implements it).
interface IERC20Permit {
    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;

    function allowance(address owner, address spender) external view returns (uint256);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function nonces(address owner) external view returns (uint256);

    // solhint-disable-next-line func-name-mixedcase
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @title NovaMandate
/// @notice One-signature USDC spending mandate for Nova Burst. A player signs a single
///         gasless EIP-2612 `permit` (spender = this contract, value = budget,
///         deadline = mandate expiry); afterwards the game's settlement agent can pull
///         USDC from the player's wallet mid-match without wallet pop-ups, within limits
///         enforced on-chain.
/// @dev Trust model: the settler is trusted to decide match outcomes (who won, so who
///      receives a bonus) and to register match rosters. It can NEVER move more than the
///      player's signed budget, pull after the mandate expires or is revoked, replay a
///      paymentId, or send funds anywhere other than `escrow`, `treasury` or a registered
///      participant of the same match (never back to the payer). Every pull and roster is
///      emitted as an event for public audit. Players can exit at any time with `revoke`
///      (or a zero-value permit via `revokeWithPermit`).
///      `openMandate` only accepts a permit signature once: if the permit was front-run,
///      the contract re-verifies the owner's signature against the token's EIP-712 domain
///      for the nonce that was consumed, so a leftover allowance alone can never be used to
///      (re)open a mandate.
contract NovaMandate {
    /// @notice A player's spending mandate.
    struct Mandate {
        uint128 budget; // USDC base units (6 decimals) the player signed for
        uint128 spent; // amount already pulled under this mandate
        uint64 expiry; // unix timestamp; equals the permit deadline
        bool active; // false after revocation
    }

    /// @dev EIP-2612 Permit typehash.
    bytes32 private constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );

    /// @notice Emitted when a mandate is opened (or replaced).
    event MandateOpened(address indexed owner, uint256 budget, uint256 deadline);
    /// @notice Emitted when a mandate is revoked.
    event MandateRevoked(address indexed owner);
    /// @notice Emitted when the settler registers a match roster.
    event MatchRegistered(bytes32 indexed matchId, address[] participants);
    /// @notice Emitted on every pull of funds under a mandate.
    event Pulled(
        address indexed owner,
        address indexed to,
        uint256 amount,
        bytes32 indexed matchId,
        bytes32 paymentId
    );
    /// @notice Emitted when the admin changes the settler.
    event SettlerUpdated(address indexed previousSettler, address indexed newSettler);

    /// @notice Caller is not the admin.
    error NotAdmin();
    /// @notice Caller is not the settler.
    error NotSettler();
    /// @notice An address argument must be non-zero.
    error ZeroAddress();
    /// @notice Budget must be non-zero.
    error ZeroBudget();
    /// @notice Budget does not fit in uint128.
    error BudgetTooLarge();
    /// @notice Permit deadline is not in the future.
    error DeadlineInPast();
    /// @notice Permit deadline does not fit in uint64.
    error DeadlineTooLarge();
    /// @notice Permit failed and the owner's signature / allowance does not back the mandate.
    error PermitInvalid();
    /// @notice This permit signature was already used to open a mandate.
    error PermitAlreadyUsed();
    /// @notice Revoke permit failed and the allowance is still non-zero.
    error AllowanceNotZero();
    /// @notice matchId must be non-zero.
    error ZeroMatchId();
    /// @notice Match has no participants.
    error EmptyParticipants();
    /// @notice This matchId was already registered.
    error MatchAlreadyRegistered();
    /// @notice Pull amount must be non-zero.
    error ZeroAmount();
    /// @notice Owner has no active mandate.
    error MandateNotActive();
    /// @notice Mandate expiry has passed.
    error MandateExpired();
    /// @notice Pull would exceed the signed budget.
    error BudgetExceeded();
    /// @notice Owner is not a registered participant of the match.
    error OwnerNotParticipant();
    /// @notice Funds cannot be pulled back to the payer.
    error RecipientIsOwner();
    /// @notice Recipient is not escrow, treasury or a participant of the match.
    error RecipientNotAllowed();
    /// @notice paymentId was already used.
    error PaymentIdUsed();
    /// @notice token.transferFrom returned false.
    error TransferFailed();

    /// @notice The EIP-2612 token (USDC) being pulled.
    IERC20Permit public immutable token;
    /// @notice Escrow address (match pot); always an allowed recipient.
    address public immutable escrow;
    /// @notice Treasury address (item purchases); always an allowed recipient.
    address public immutable treasury;
    /// @notice Admin, allowed to change the settler.
    address public immutable admin;
    /// @notice The settlement agent allowed to register matches and pull funds.
    address public settler;

    /// @notice Whether a paymentId has been consumed (replay guard).
    mapping(bytes32 => bool) public paymentUsed;

    mapping(address => Mandate) private _mandates;
    mapping(bytes32 => bool) private _matchRegistered;
    mapping(bytes32 => mapping(address => bool)) private _participants;
    mapping(bytes32 => bool) private _usedPermits;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlySettler() {
        if (msg.sender != settler) revert NotSettler();
        _;
    }

    /// @param token_ EIP-2612 token (Circle USDC).
    /// @param settler_ Settlement agent EOA.
    /// @param escrow_ Escrow recipient for match stakes.
    /// @param treasury_ Treasury recipient for item purchases.
    constructor(address token_, address settler_, address escrow_, address treasury_) {
        if (
            token_ == address(0) || settler_ == address(0) || escrow_ == address(0)
                || treasury_ == address(0)
        ) revert ZeroAddress();
        token = IERC20Permit(token_);
        settler = settler_;
        escrow = escrow_;
        treasury = treasury_;
        admin = msg.sender;
        emit SettlerUpdated(address(0), settler_);
    }

    /// @notice Replace the settler. Only the admin may call.
    function setSettler(address newSettler) external onlyAdmin {
        if (newSettler == address(0)) revert ZeroAddress();
        emit SettlerUpdated(settler, newSettler);
        settler = newSettler;
    }

    /// @notice Open (or replace) `owner`'s mandate from their EIP-2612 permit signature.
    /// @dev Callable by anyone; the permit signature is the authorization. If the permit
    ///      call reverts (e.g. it was front-run), the signature is re-verified against the
    ///      consumed nonce and the allowance must still cover `budget`. Each signature can
    ///      open a mandate once. Replacing a mandate resets `spent`.
    /// @param budget Permit value; the maximum total that can ever be pulled.
    /// @param deadline Permit deadline; becomes the mandate expiry.
    function openMandate(
        address owner,
        uint256 budget,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (owner == address(0)) revert ZeroAddress();
        if (budget == 0) revert ZeroBudget();
        if (budget > type(uint128).max) revert BudgetTooLarge();
        if (deadline <= block.timestamp) revert DeadlineInPast();
        if (deadline > type(uint64).max) revert DeadlineTooLarge();

        bool permitted;
        try token.permit(owner, address(this), budget, deadline, v, r, s) {
            permitted = true;
        } catch {}

        // Either path consumed nonce n; the permit we act on is the one signed for n.
        uint256 nonce = token.nonces(owner);
        if (nonce == 0) revert PermitInvalid();
        bytes32 digest = _permitDigest(owner, budget, nonce - 1, deadline);

        if (!permitted) {
            // Front-run: prove the owner signed exactly this permit and it is still in force.
            if (ecrecover(digest, v, r, s) != owner) revert PermitInvalid();
            if (token.allowance(owner, address(this)) < budget) revert PermitInvalid();
        }
        if (_usedPermits[digest]) revert PermitAlreadyUsed();
        _usedPermits[digest] = true;

        // Both casts are bounded by the BudgetTooLarge / DeadlineTooLarge checks above.
        _mandates[owner] = Mandate({
            // forge-lint: disable-next-line(unsafe-typecast)
            budget: uint128(budget),
            spent: 0,
            // forge-lint: disable-next-line(unsafe-typecast)
            expiry: uint64(deadline),
            active: true
        });
        emit MandateOpened(owner, budget, deadline);
    }

    /// @notice Revoke `owner`'s mandate with a zero-value permit signature.
    /// @dev Callable by anyone. If the permit reverts (front-run), the allowance must be 0.
    function revokeWithPermit(address owner, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
    {
        try token.permit(owner, address(this), 0, deadline, v, r, s) {}
        catch {
            if (token.allowance(owner, address(this)) != 0) revert AllowanceNotZero();
        }
        _mandates[owner].active = false;
        emit MandateRevoked(owner);
    }

    /// @notice Revoke the caller's own mandate.
    /// @dev The token allowance is left in place but can no longer be used by this
    ///      contract, and cannot be reused to reopen a mandate without a fresh signature.
    function revoke() external {
        _mandates[msg.sender].active = false;
        emit MandateRevoked(msg.sender);
    }

    /// @notice Register the participants of a match. Each matchId can be registered once.
    function registerMatch(bytes32 matchId, address[] calldata participants)
        external
        onlySettler
    {
        if (matchId == bytes32(0)) revert ZeroMatchId();
        if (participants.length == 0) revert EmptyParticipants();
        if (_matchRegistered[matchId]) revert MatchAlreadyRegistered();
        _matchRegistered[matchId] = true;
        for (uint256 i = 0; i < participants.length; ++i) {
            if (participants[i] == address(0)) revert ZeroAddress();
            _participants[matchId][participants[i]] = true;
        }
        emit MatchRegistered(matchId, participants);
    }

    /// @notice Whether `who` is a registered participant of `matchId`.
    function isParticipant(bytes32 matchId, address who) public view returns (bool) {
        return _participants[matchId][who];
    }

    /// @notice Pull `amount` USDC from `owner` to `to` under `owner`'s mandate.
    /// @param matchId Registered match that `owner` (and a participant `to`) belongs to.
    /// @param paymentId Unique id of this payment; each id can be used once.
    function pull(address owner, address to, uint256 amount, bytes32 matchId, bytes32 paymentId)
        external
        onlySettler
    {
        if (amount == 0) revert ZeroAmount();
        Mandate storage m = _mandates[owner];
        if (!m.active) revert MandateNotActive();
        if (block.timestamp > m.expiry) revert MandateExpired();
        if (amount > uint256(m.budget) - uint256(m.spent)) revert BudgetExceeded();
        if (!_participants[matchId][owner]) revert OwnerNotParticipant();
        if (to == owner) revert RecipientIsOwner();
        if (to != escrow && to != treasury && !_participants[matchId][to]) {
            revert RecipientNotAllowed();
        }
        if (paymentUsed[paymentId]) revert PaymentIdUsed();

        // amount <= budget - spent <= uint128 max, so the cast and sum cannot overflow.
        // forge-lint: disable-next-line(unsafe-typecast)
        m.spent += uint128(amount);
        paymentUsed[paymentId] = true;

        if (!token.transferFrom(owner, to, amount)) revert TransferFailed();
        emit Pulled(owner, to, amount, matchId, paymentId);
    }

    /// @notice `owner`'s mandate.
    function getMandate(address owner) external view returns (Mandate memory) {
        return _mandates[owner];
    }

    /// @notice Amount still pullable: budget - spent if active and not expired, else 0.
    function remaining(address owner) external view returns (uint256) {
        Mandate memory m = _mandates[owner];
        if (!m.active || block.timestamp > m.expiry) return 0;
        return uint256(m.budget) - uint256(m.spent);
    }

    function _permitDigest(address owner, uint256 value, uint256 nonce, uint256 deadline)
        private
        view
        returns (bytes32)
    {
        bytes32 structHash =
            keccak256(abi.encode(PERMIT_TYPEHASH, owner, address(this), value, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
    }
}
