// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {
    IPermissionedRegistry,
    IPermissionedResolver,
    IVerifiableFactory,
    ENSv2Roles
} from "./interfaces/IENSv2.sol";

/// @title LienVault
/// @notice Holds a borrower's ENSv2 name while a Lien loan is open. While locked, the name resolves
///         through a PermissionedResolver the vault controls: its Hedera payment address points at
///         the borrower's LienSplit and nobody but the vault can change it. The borrower keeps
///         editing its text profile (ENSIP-26 agent records etc.), so the agent keeps working.
///
///         Why a vault-owned resolver: ENSv2 resolver roles are not scoped per name (a resolver is
///         already per account), so the borrower's own resolver would still let it rewrite the
///         address. The vault deploys a fresh resolver through the ENSv2 VerifiableFactory for each
///         loan, keeps the address/data/link roles, and grants the borrower only safe roles.
///
///         Trust assumption (stated openly): Lien relays Hedera loan state to Sepolia by signing an
///         EIP-712 `LoanClosed` message. Every closure is also posted to HCS so anyone can audit it.
contract LienVault is EIP712, IERC1155Receiver {
    enum Status {
        None,
        Expected,
        Received,
        Locked,
        Released,
        Seized
    }

    struct Loan {
        address borrower;
        IPermissionedRegistry registry;
        uint256 labelHash; // any id for the name in its registry (labelhash works)
        bytes dnsName; // DNS-encoded full name, e.g. \x05alice\x03eth\x00
        bytes splitAddress; // 20-byte EVM address of the borrower's LienSplit on Hedera
        bytes paymentPreference; // ENSIP-31 `payment-preference` value (ERC-7930 entries)
        address originalResolver;
        address lockResolver;
        uint64 fundBy; // if Lien never marks the loan funded by then, the borrower can reclaim
        uint64 seizeAfter; // earliest time the lender may seize on default
        bool funded;
        Status status;
    }

    /// ENSIP-11 coin types for Hedera EVM chains (0x80000000 | chainId).
    uint256 public constant COIN_HEDERA_MAINNET = 0x80000000 | 295;
    uint256 public constant COIN_HEDERA_TESTNET = 0x80000000 | 296;

    /// Root role the borrower keeps on the lock resolver (contenthash has no per-record scope).
    uint256 public constant BORROWER_ROOT_ROLES = ENSv2Roles.RESOLVER_SET_CONTENTHASH;
    /// Coin type of the one address record the borrower may edit itself (ETH, coin type 60).
    uint256 public constant BORROWER_COIN_TYPE = 60;

    /// Text records the borrower may edit directly, each delegated with Enhanced Access Control as a
    /// per-record ("setter") role: the borrower's agent profile, never the vault's `lien.*` records.
    /// The borrower never gets SET_ADDRESS for Hedera, SET_DATA (payment-preference) or LINK (which
    /// could alias the name to other records).
    string[] internal _borrowerTextKeys;

    bytes32 public constant LOAN_CLOSED_TYPEHASH = keccak256("LoanClosed(uint256 loanId,uint256 deadline)");

    address public immutable lender; // Lien's Sepolia operator
    address public signer; // key that signs LoanClosed (may equal lender)
    /// Lien's record key: the one account allowed to edit `lien.repay` on a locked name (EAC
    /// per-record role). Usually the fleet hot key, so the vault owner key stays offline.
    address public recordAgent;
    mapping(uint256 loanId => address) public repayAgentOf;

    /// The repayment rule on the name: Lien's Hedera account, the split and the share. Customers'
    /// pay-by-name checks read it; only `recordAgent` may write it while the loan is open.
    string public constant REPAY_KEY = "lien.repay";
    IVerifiableFactory public immutable factory;
    address public immutable resolverImpl;

    mapping(uint256 loanId => Loan) internal _loans;
    mapping(address registry => bool) public allowedRegistry;

    event LockExpected(uint256 indexed loanId, address indexed borrower, address registry, uint256 labelHash);
    event NameReceived(uint256 indexed loanId, uint256 tokenId);
    event NameLocked(uint256 indexed loanId, address lockResolver, bytes splitAddress);
    event LoanFunded(uint256 indexed loanId);
    event NameReleased(uint256 indexed loanId, address indexed borrower);
    event NameSeized(uint256 indexed loanId, address indexed to);
    event BorrowerRecordSet(uint256 indexed loanId, string key);

    error NotLender();
    error NotBorrower();
    error BadStatus(Status have);
    error UnknownRegistry();
    error WrongName();
    error WrongSender();
    error ProtectedRecord();
    error TooEarly();
    error Expired();
    error BadSignature();

    modifier onlyLender() {
        if (msg.sender != lender) revert NotLender();
        _;
    }

    constructor(
        address _lender,
        address _signer,
        IVerifiableFactory _factory,
        address _resolverImpl,
        string[] memory borrowerTextKeys
    ) EIP712("LienVault", "1") {
        lender = _lender;
        signer = _signer;
        recordAgent = _lender;
        factory = _factory;
        resolverImpl = _resolverImpl;
        for (uint256 i; i < borrowerTextKeys.length; i++) {
            if (_isLienKey(bytes(borrowerTextKeys[i]))) revert ProtectedRecord();
            _borrowerTextKeys.push(borrowerTextKeys[i]);
        }
    }

    function borrowerTextKeys() external view returns (string[] memory) {
        return _borrowerTextKeys;
    }

    // ---------------------------------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------------------------------

    function setAllowedRegistry(address registry, bool allowed) external onlyLender {
        allowedRegistry[registry] = allowed;
    }

    function setSigner(address _signer) external onlyLender {
        signer = _signer;
    }

    function setRecordAgent(address _agent) external onlyLender {
        recordAgent = _agent;
    }

    // ---------------------------------------------------------------------------------------------
    // Lock flow: expect -> borrower transfers name -> activate -> (lender) markFunded
    // ---------------------------------------------------------------------------------------------

    function expectLock(
        uint256 loanId,
        address borrower,
        address registry,
        uint256 labelHash,
        bytes calldata dnsName,
        bytes calldata splitAddress,
        bytes calldata paymentPreference,
        uint64 fundBy,
        uint64 seizeAfter
    ) external onlyLender {
        if (!allowedRegistry[registry]) revert UnknownRegistry();
        Loan storage l = _loans[loanId];
        if (l.status != Status.None) revert BadStatus(l.status);
        require(splitAddress.length == 20, "split must be 20 bytes");
        l.borrower = borrower;
        l.registry = IPermissionedRegistry(registry);
        l.labelHash = labelHash;
        l.dnsName = dnsName;
        l.splitAddress = splitAddress;
        l.paymentPreference = paymentPreference;
        l.fundBy = fundBy;
        l.seizeAfter = seizeAfter;
        l.status = Status.Expected;
        emit LockExpected(loanId, borrower, registry, labelHash);
    }

    /// @dev The borrower sends its name with `data = abi.encode(loanId)`.
    function onERC1155Received(address, address from, uint256 id, uint256 value, bytes calldata data)
        external
        returns (bytes4)
    {
        uint256 loanId = abi.decode(data, (uint256));
        Loan storage l = _loans[loanId];
        if (l.status != Status.Expected) revert BadStatus(l.status);
        if (msg.sender != address(l.registry)) revert UnknownRegistry();
        if (from != l.borrower) revert WrongSender();
        if (value != 1) revert WrongName();
        // Token ids carry version bits in the low 32 bits; the canonical id is the labelhash with
        // those bits zeroed, so compare the upper bits (the version can change during a transfer).
        if (id >> 32 != l.labelHash >> 32) revert WrongName();
        l.status = Status.Received;
        emit NameReceived(loanId, id);
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert("batch not supported");
    }

    /// @notice Deploys the lock resolver, writes the locked records and points the name at it.
    ///         Anyone can call it once the vault holds the name.
    function activate(uint256 loanId, string calldata label) external returns (address lockResolver) {
        Loan storage l = _loans[loanId];
        if (l.status != Status.Received) revert BadStatus(l.status);
        if (uint256(keccak256(bytes(label))) >> 32 != l.labelHash >> 32) revert WrongName();

        l.originalResolver = l.registry.getResolver(label);

        bytes[] memory calls = new bytes[](5);
        calls[0] = abi.encodeCall(IPermissionedResolver.setAddress, (l.dnsName, COIN_HEDERA_TESTNET, l.splitAddress));
        calls[1] = abi.encodeCall(IPermissionedResolver.setAddress, (l.dnsName, COIN_HEDERA_MAINNET, l.splitAddress));
        calls[2] = abi.encodeCall(IPermissionedResolver.setText, (l.dnsName, "lien.status", "locked"));
        calls[3] = abi.encodeCall(IPermissionedResolver.setText, (l.dnsName, "lien.loan", _toString(loanId)));
        calls[4] = abi.encodeCall(IPermissionedResolver.setData, (l.dnsName, "payment-preference", l.paymentPreference));

        IPermissionedResolver.Grant[] memory grants = new IPermissionedResolver.Grant[](1);
        grants[0] = IPermissionedResolver.Grant({account: address(this), roleBitmap: ENSv2Roles.RESOLVER_ALL});

        // Initialise with grants only, then write the records as the vault (the role holder), so the
        // writes never depend on who msg.sender is inside the factory's initialise call.
        lockResolver = factory.deployProxy(
            resolverImpl,
            uint256(keccak256(abi.encode(address(this), loanId))),
            abi.encodeCall(IPermissionedResolver.initialize, (grants, new bytes[](0)))
        );
        IPermissionedResolver r = IPermissionedResolver(lockResolver);
        r.multicall(calls);
        _grantBorrowerRoles(r, l.borrower);
        // Enhanced Access Control: Lien's record key may edit exactly one record, lien.repay.
        r.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setText, (hex"00", REPAY_KEY, "")), recordAgent);
        repayAgentOf[loanId] = recordAgent;

        l.lockResolver = lockResolver;
        l.registry.setResolver(l.labelHash, lockResolver);
        l.status = Status.Locked;
        emit NameLocked(loanId, lockResolver, l.splitAddress);
    }

    function markFunded(uint256 loanId) external onlyLender {
        Loan storage l = _loans[loanId];
        if (l.status != Status.Locked) revert BadStatus(l.status);
        l.funded = true;
        emit LoanFunded(loanId);
    }

    // ---------------------------------------------------------------------------------------------
    // Borrower passthroughs for records the borrower can't write directly
    // ---------------------------------------------------------------------------------------------

    /// @dev Enhanced Access Control, per record: one setter-scoped role for each delegated text key
    ///      and for the ETH address, plus contenthash at root.
    function _grantBorrowerRoles(IPermissionedResolver r, address borrower) internal {
        for (uint256 i; i < _borrowerTextKeys.length; i++) {
            r.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setText, (hex"00", _borrowerTextKeys[i], "")), borrower);
        }
        r.grantSetterRoles(abi.encodeCall(IPermissionedResolver.setAddress, (hex"00", BORROWER_COIN_TYPE, "")), borrower);
        r.grantRootRoles(BORROWER_ROOT_ROLES, borrower);
    }

    function _revokeBorrowerRoles(IPermissionedResolver r, address borrower) internal {
        for (uint256 i; i < _borrowerTextKeys.length; i++) {
            r.revokeRoles(uint256(keccak256(bytes(_borrowerTextKeys[i]))), ENSv2Roles.RESOLVER_SET_TEXT, borrower);
        }
        r.revokeRoles(uint256(keccak256(abi.encodePacked(BORROWER_COIN_TYPE))), ENSv2Roles.RESOLVER_SET_ADDRESS, borrower);
        r.revokeRootRoles(BORROWER_ROOT_ROLES, borrower);
    }

    /// @dev `lien.*` text keys belong to the vault and Lien (lock status, loan id).
    function _isLienKey(bytes memory key) internal pure returns (bool) {
        return key.length >= 5 && key[0] == "l" && key[1] == "i" && key[2] == "e" && key[3] == "n" && key[4] == ".";
    }

    /// @notice Text records outside the delegated list. `lien.*` keys are protected.
    function setBorrowerText(uint256 loanId, string calldata key, string calldata value) external {
        Loan storage l = _loanForBorrower(loanId);
        if (_isLienKey(bytes(key))) revert ProtectedRecord();
        IPermissionedResolver(l.lockResolver).setText(l.dnsName, key, value);
        emit BorrowerRecordSet(loanId, key);
    }

    /// @notice ENSIP-24 data records (e.g. ENSIP-28 `accounts[...]` with consent proofs).
    ///         `payment-preference` is protected while the loan is open.
    function setBorrowerData(uint256 loanId, string calldata key, bytes calldata value) external {
        Loan storage l = _loanForBorrower(loanId);
        if (keccak256(bytes(key)) == keccak256("payment-preference")) revert ProtectedRecord();
        IPermissionedResolver(l.lockResolver).setData(l.dnsName, key, value);
        emit BorrowerRecordSet(loanId, key);
    }

    /// @notice Address records for other chains. The Hedera coin types are protected.
    function setBorrowerAddress(uint256 loanId, uint256 coinType, bytes calldata addressBytes) external {
        Loan storage l = _loanForBorrower(loanId);
        if (coinType == COIN_HEDERA_TESTNET || coinType == COIN_HEDERA_MAINNET) revert ProtectedRecord();
        IPermissionedResolver(l.lockResolver).setAddress(l.dnsName, coinType, addressBytes);
        emit BorrowerRecordSet(loanId, "addr");
    }

    function _loanForBorrower(uint256 loanId) internal view returns (Loan storage l) {
        l = _loans[loanId];
        if (msg.sender != l.borrower) revert NotBorrower();
        if (l.status != Status.Locked) revert BadStatus(l.status);
    }

    // ---------------------------------------------------------------------------------------------
    // Exit paths
    // ---------------------------------------------------------------------------------------------

    /// @notice Releases the name once Lien signs that the Hedera split shows zero debt.
    ///         Anyone may submit the signature (usually Lien's keeper or the borrower).
    function release(uint256 loanId, uint256 deadline, bytes calldata signature) external {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(LOAN_CLOSED_TYPEHASH, loanId, deadline)));
        if (ECDSA.recover(digest, signature) != signer) revert BadSignature();
        _release(loanId, Status.Released, _loans[loanId].borrower);
    }

    /// @notice If Lien locked the name but never funded the loan, the borrower takes it back.
    function reclaimUnfunded(uint256 loanId) external {
        Loan storage l = _loans[loanId];
        if (msg.sender != l.borrower) revert NotBorrower();
        if (l.funded) revert BadStatus(l.status);
        if (block.timestamp <= l.fundBy) revert TooEarly();
        _release(loanId, Status.Released, l.borrower);
    }

    /// @notice Hard default: after `seizeAfter`, the lender takes the name.
    function seize(uint256 loanId, address to) external onlyLender {
        Loan storage l = _loans[loanId];
        if (!l.funded) revert BadStatus(l.status);
        if (block.timestamp < l.seizeAfter) revert TooEarly();
        _release(loanId, Status.Seized, to);
    }

    function _release(uint256 loanId, Status outcome, address to) internal {
        Loan storage l = _loans[loanId];
        if (l.status != Status.Locked && l.status != Status.Received) revert BadStatus(l.status);

        if (l.status == Status.Locked) {
            IPermissionedResolver r = IPermissionedResolver(l.lockResolver);
            // Revoke the borrower's per-record roles first, then restore the original resolver.
            _revokeBorrowerRoles(r, l.borrower);
            r.revokeRoles(uint256(keccak256(bytes(REPAY_KEY))), ENSv2Roles.RESOLVER_SET_TEXT, repayAgentOf[loanId]);
            r.setText(l.dnsName, REPAY_KEY, ""); // the rule ends with the loan
            r.setText(l.dnsName, "lien.status", outcome == Status.Seized ? "seized" : "released");
            l.registry.setResolver(l.labelHash, l.originalResolver);
            // Hand the lock resolver over to whoever gets the name, so its records stay usable.
            r.grantRootRoles(ENSv2Roles.RESOLVER_ALL, to);
            r.revokeRootRoles(ENSv2Roles.RESOLVER_ALL, address(this));
        }

        l.status = outcome;
        // ENSv2 refuses safeTransferFrom while accounts other than the owner hold roles on the name;
        // the vault never grants registry roles to anyone, so the transfer is clean.
        uint256 tokenId = l.registry.getTokenId(l.labelHash);
        l.registry.safeTransferFrom(address(this), to, tokenId, 1, "");
        if (outcome == Status.Seized) emit NameSeized(loanId, to);
        else emit NameReleased(loanId, to);
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    function getLoan(uint256 loanId) external view returns (Loan memory) {
        return _loans[loanId];
    }

    function hashLoanClosed(uint256 loanId, uint256 deadline) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(LOAN_CLOSED_TYPEHASH, loanId, deadline)));
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    function _toString(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 t = v; t != 0; t /= 10) len++;
        bytes memory b = new bytes(len);
        while (v != 0) {
            b[--len] = bytes1(uint8(48 + (v % 10)));
            v /= 10;
        }
        return string(b);
    }
}
