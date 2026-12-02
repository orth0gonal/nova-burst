// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {NovaMandate} from "../src/NovaMandate.sol";

/// @notice Minimal ERC-20 with EIP-2612 permit, mirroring USDC's permit semantics.
contract MockPermitToken {
    bytes32 private constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );

    string public constant name = "USD Coin";
    string public constant version = "2";
    uint8 public constant decimals = 6;

    bytes32 public immutable DOMAIN_SEPARATOR;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => uint256) public nonces;

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256(bytes(name)),
                keccak256(bytes(version)),
                block.chainid,
                address(this)
            )
        );
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allowance");
        require(balanceOf[from] >= amount, "balance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function permit(
        address owner,
        address spender,
        uint256 value,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        require(deadline >= block.timestamp, "expired");
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                DOMAIN_SEPARATOR,
                keccak256(
                    abi.encode(PERMIT_TYPEHASH, owner, spender, value, nonces[owner]++, deadline)
                )
            )
        );
        address signer = ecrecover(digest, v, r, s);
        require(signer != address(0) && signer == owner, "invalid signature");
        allowance[owner][spender] = value;
    }
}

contract NovaMandateTest is Test {
    event MandateOpened(address indexed owner, uint256 budget, uint256 deadline);
    event MandateRevoked(address indexed owner);
    event MatchRegistered(bytes32 indexed matchId, address[] participants);
    event Pulled(
        address indexed owner,
        address indexed to,
        uint256 amount,
        bytes32 indexed matchId,
        bytes32 paymentId
    );

    bytes32 private constant PERMIT_TYPEHASH = keccak256(
        "Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"
    );

    MockPermitToken internal usdc;
    NovaMandate internal mandate;

    uint256 internal playerKey = 0xA11CE;
    address internal player;
    uint256 internal opponentKey = 0xB0B;
    address internal opponent;
    address internal outsider = makeAddr("outsider");
    address internal settler = makeAddr("settler");
    address internal escrow = makeAddr("escrow");
    address internal treasury = makeAddr("treasury");
    address internal stranger = makeAddr("stranger");

    uint256 internal constant BUDGET = 5_000_000; // 5 USDC
    bytes32 internal constant MATCH = keccak256("match-1");
    uint256 internal deadline;

    function setUp() public {
        vm.warp(1_800_000_000);
        player = vm.addr(playerKey);
        opponent = vm.addr(opponentKey);
        usdc = new MockPermitToken();
        mandate = new NovaMandate(address(usdc), settler, escrow, treasury);
        usdc.mint(player, 100_000_000);
        usdc.mint(opponent, 100_000_000);
        deadline = block.timestamp + 1 hours;
    }

    // ---------- helpers ----------

    function _sign(uint256 pk, uint256 value, uint256 dl)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        address owner = vm.addr(pk);
        bytes32 structHash = keccak256(
            abi.encode(PERMIT_TYPEHASH, owner, address(mandate), value, usdc.nonces(owner), dl)
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (v, r, s) = vm.sign(pk, digest);
    }

    function _open(uint256 pk, uint256 budget, uint256 dl) internal {
        (uint8 v, bytes32 r, bytes32 s) = _sign(pk, budget, dl);
        mandate.openMandate(vm.addr(pk), budget, dl, v, r, s);
    }

    function _register() internal {
        address[] memory ps = new address[](2);
        ps[0] = player;
        ps[1] = opponent;
        vm.prank(settler);
        mandate.registerMatch(MATCH, ps);
    }

    function _setup() internal {
        _open(playerKey, BUDGET, deadline);
        _register();
    }

    function _pull(address to, uint256 amount, bytes32 paymentId) internal {
        vm.prank(settler);
        mandate.pull(player, to, amount, MATCH, paymentId);
    }

    // ---------- constructor / admin ----------

    function test_Constructor() public view {
        assertEq(address(mandate.token()), address(usdc));
        assertEq(mandate.settler(), settler);
        assertEq(mandate.escrow(), escrow);
        assertEq(mandate.treasury(), treasury);
        assertEq(mandate.admin(), address(this));
    }

    function test_AdminSetsSettler() public {
        mandate.setSettler(stranger);
        assertEq(mandate.settler(), stranger);

        vm.prank(settler);
        vm.expectRevert(NovaMandate.NotAdmin.selector);
        mandate.setSettler(settler);
    }

    // ---------- open ----------

    function test_OpenViaPermit() public {
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, BUDGET, deadline);
        vm.expectEmit(true, false, false, true, address(mandate));
        emit MandateOpened(player, BUDGET, deadline);
        vm.prank(stranger); // anyone can relay the signature
        mandate.openMandate(player, BUDGET, deadline, v, r, s);

        NovaMandate.Mandate memory m = mandate.getMandate(player);
        assertEq(m.budget, BUDGET);
        assertEq(m.spent, 0);
        assertEq(m.expiry, deadline);
        assertTrue(m.active);
        assertEq(usdc.allowance(player, address(mandate)), BUDGET);
        assertEq(mandate.remaining(player), BUDGET);
    }

    function test_OpenAfterFrontRunPermit() public {
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, BUDGET, deadline);
        // Griefer submits the permit straight to the token first.
        vm.prank(stranger);
        usdc.permit(player, address(mandate), BUDGET, deadline, v, r, s);

        mandate.openMandate(player, BUDGET, deadline, v, r, s);
        assertTrue(mandate.getMandate(player).active);
        assertEq(mandate.remaining(player), BUDGET);
    }

    function test_RevertWhen_PermitSignatureReused() public {
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, BUDGET, deadline);
        mandate.openMandate(player, BUDGET, deadline, v, r, s);
        vm.prank(player);
        mandate.revoke();

        // Replaying the original signature cannot reopen the revoked mandate.
        vm.expectRevert(NovaMandate.PermitAlreadyUsed.selector);
        mandate.openMandate(player, BUDGET, deadline, v, r, s);
    }

    function test_RevertWhen_LeftoverAllowanceWithoutSignature() public {
        vm.prank(player);
        usdc.approve(address(mandate), BUDGET);
        (uint8 v, bytes32 r, bytes32 s) = _sign(opponentKey, BUDGET, deadline); // wrong signer
        vm.expectRevert(NovaMandate.PermitInvalid.selector);
        mandate.openMandate(player, BUDGET, deadline, v, r, s);
    }

    function test_RevertWhen_OpenBadParams() public {
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, BUDGET, block.timestamp);
        vm.expectRevert(NovaMandate.DeadlineInPast.selector);
        mandate.openMandate(player, BUDGET, block.timestamp, v, r, s);

        uint256 huge = uint256(type(uint128).max) + 1;
        vm.expectRevert(NovaMandate.BudgetTooLarge.selector);
        mandate.openMandate(player, huge, deadline, v, r, s);
    }

    function test_NewMandateReplacesOldAndResetsSpent() public {
        _setup();
        _pull(escrow, 2_000_000, keccak256("p1"));
        assertEq(mandate.remaining(player), 3_000_000);

        _open(playerKey, 1_000_000, deadline + 1 hours);
        NovaMandate.Mandate memory m = mandate.getMandate(player);
        assertEq(m.budget, 1_000_000);
        assertEq(m.spent, 0);
        assertEq(m.expiry, deadline + 1 hours);
    }

    // ---------- pull: happy paths ----------

    function test_PullToEscrow() public {
        _setup();
        vm.expectEmit(true, true, true, true, address(mandate));
        emit Pulled(player, escrow, 1_000_000, MATCH, keccak256("stake"));
        _pull(escrow, 1_000_000, keccak256("stake"));
        assertEq(usdc.balanceOf(escrow), 1_000_000);
        assertEq(mandate.getMandate(player).spent, 1_000_000);
        assertTrue(mandate.paymentUsed(keccak256("stake")));
    }

    function test_PullToTreasury() public {
        _setup();
        _pull(treasury, 50_000, keccak256("item"));
        assertEq(usdc.balanceOf(treasury), 50_000);
    }

    function test_PullToParticipant() public {
        _setup();
        uint256 before = usdc.balanceOf(opponent);
        _pull(opponent, 500_000, keccak256("bonus"));
        assertEq(usdc.balanceOf(opponent), before + 500_000);
    }

    function test_RegisterMatch() public {
        address[] memory ps = new address[](2);
        ps[0] = player;
        ps[1] = opponent;
        vm.expectEmit(true, false, false, true, address(mandate));
        emit MatchRegistered(MATCH, ps);
        vm.prank(settler);
        mandate.registerMatch(MATCH, ps);
        assertTrue(mandate.isParticipant(MATCH, player));
        assertTrue(mandate.isParticipant(MATCH, opponent));
        assertFalse(mandate.isParticipant(MATCH, outsider));

        vm.prank(settler);
        vm.expectRevert(NovaMandate.MatchAlreadyRegistered.selector);
        mandate.registerMatch(MATCH, ps);
    }

    // ---------- pull: rejections ----------

    function test_RevertWhen_RecipientNotParticipant() public {
        _setup();
        vm.prank(settler);
        vm.expectRevert(NovaMandate.RecipientNotAllowed.selector);
        mandate.pull(player, outsider, 1, MATCH, keccak256("x"));
    }

    function test_RevertWhen_RecipientIsOwner() public {
        _setup();
        vm.prank(settler);
        vm.expectRevert(NovaMandate.RecipientIsOwner.selector);
        mandate.pull(player, player, 1, MATCH, keccak256("x"));
    }

    function test_RevertWhen_OwnerNotInMatch() public {
        _open(playerKey, BUDGET, deadline);
        address[] memory ps = new address[](1);
        ps[0] = opponent;
        vm.prank(settler);
        mandate.registerMatch(MATCH, ps);

        vm.prank(settler);
        vm.expectRevert(NovaMandate.OwnerNotParticipant.selector);
        mandate.pull(player, escrow, 1, MATCH, keccak256("x"));
    }

    function test_RevertWhen_OverBudget() public {
        _setup();
        _pull(escrow, BUDGET - 1, keccak256("p1"));
        vm.prank(settler);
        vm.expectRevert(NovaMandate.BudgetExceeded.selector);
        mandate.pull(player, escrow, 2, MATCH, keccak256("p2"));
        _pull(escrow, 1, keccak256("p3")); // exactly at budget is fine
        assertEq(mandate.remaining(player), 0);
    }

    function test_RevertWhen_Expired() public {
        _setup();
        vm.warp(deadline); // expiry itself is still valid
        _pull(escrow, 1, keccak256("p1"));
        vm.warp(deadline + 1);
        vm.prank(settler);
        vm.expectRevert(NovaMandate.MandateExpired.selector);
        mandate.pull(player, escrow, 1, MATCH, keccak256("p2"));
    }

    function test_RevertWhen_RevokedByOwner() public {
        _setup();
        vm.expectEmit(true, false, false, true, address(mandate));
        emit MandateRevoked(player);
        vm.prank(player);
        mandate.revoke();

        assertFalse(mandate.getMandate(player).active);
        vm.prank(settler);
        vm.expectRevert(NovaMandate.MandateNotActive.selector);
        mandate.pull(player, escrow, 1, MATCH, keccak256("x"));
    }

    function test_RevertWhen_RevokedWithPermit() public {
        _setup();
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, 0, deadline);
        vm.prank(stranger);
        mandate.revokeWithPermit(player, deadline, v, r, s);

        assertFalse(mandate.getMandate(player).active);
        assertEq(usdc.allowance(player, address(mandate)), 0);
        vm.prank(settler);
        vm.expectRevert(NovaMandate.MandateNotActive.selector);
        mandate.pull(player, escrow, 1, MATCH, keccak256("x"));
    }

    function test_RevokeWithPermitAfterFrontRun() public {
        _setup();
        (uint8 v, bytes32 r, bytes32 s) = _sign(playerKey, 0, deadline);
        usdc.permit(player, address(mandate), 0, deadline, v, r, s);
        mandate.revokeWithPermit(player, deadline, v, r, s);
        assertFalse(mandate.getMandate(player).active);
    }

    function test_RevertWhen_RevokeWithBadPermitAndAllowance() public {
        _setup();
        (uint8 v, bytes32 r, bytes32 s) = _sign(opponentKey, 0, deadline);
        vm.expectRevert(NovaMandate.AllowanceNotZero.selector);
        mandate.revokeWithPermit(player, deadline, v, r, s);
        assertTrue(mandate.getMandate(player).active);
    }

    function test_RevertWhen_PaymentIdReplayed() public {
        _setup();
        _pull(escrow, 100, keccak256("p1"));
        vm.prank(settler);
        vm.expectRevert(NovaMandate.PaymentIdUsed.selector);
        mandate.pull(player, escrow, 100, MATCH, keccak256("p1"));
    }

    function test_RevertWhen_ZeroAmount() public {
        _setup();
        vm.prank(settler);
        vm.expectRevert(NovaMandate.ZeroAmount.selector);
        mandate.pull(player, escrow, 0, MATCH, keccak256("x"));
    }

    function test_RevertWhen_NotSettler() public {
        _setup();
        vm.prank(stranger);
        vm.expectRevert(NovaMandate.NotSettler.selector);
        mandate.pull(player, escrow, 1, MATCH, keccak256("x"));

        address[] memory ps = new address[](1);
        ps[0] = stranger;
        vm.prank(stranger);
        vm.expectRevert(NovaMandate.NotSettler.selector);
        mandate.registerMatch(keccak256("m2"), ps);
    }

    // ---------- remaining ----------

    function test_Remaining() public {
        assertEq(mandate.remaining(player), 0); // no mandate
        _setup();
        assertEq(mandate.remaining(player), BUDGET);
        _pull(escrow, 1_250_000, keccak256("p1"));
        assertEq(mandate.remaining(player), BUDGET - 1_250_000);
        vm.warp(deadline + 1);
        assertEq(mandate.remaining(player), 0); // expired
        vm.warp(deadline);
        vm.prank(player);
        mandate.revoke();
        assertEq(mandate.remaining(player), 0); // revoked
    }
}
