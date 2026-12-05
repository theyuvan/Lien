// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IHederaTokenService, HederaResponseCodes} from "./interfaces/IHederaTokenService.sol";

/// @title LienSplit
/// @notice A borrower's payment address on Hedera. Customers pay USDC here (it is the x402 `payTo`).
///         `distribute()` sends Lien a fixed share of everything that arrives until the open debt is
///         cleared, and the rest to the borrower. With no debt, everything goes to the borrower, so
///         routing income through the split costs an honest agent nothing.
/// @dev USDC on Hedera is a native HTS token used through its ERC-20 facade (HIP-218 / HIP-376).
///      A plain HTS transfer into this contract runs no code, so splitting happens on `distribute()`,
///      which anyone may call (Lien's keeper calls it on a timer).
contract LienSplit is EIP712 {
    using SafeERC20 for IERC20;

    uint16 public constant MAX_BPS = 10_000;
    address internal constant HTS = address(0x167);

    bytes32 public constant TERMS_TYPEHASH = keccak256(
        "Terms(address split,uint256 loanId,uint256 principal,uint256 debt,uint16 shareBps,uint16 stepShareBps,uint16 defaultShareBps,uint64 dueAt,uint256 deadline)"
    );
    bytes32 public constant DRAW_TYPEHASH =
        keccak256("Draw(address split,uint256 loanId,uint256 amount,bytes32 ref,uint256 nonce,uint256 deadline)");

    IERC20 public immutable usdc;
    address public immutable borrower;
    address public immutable lender;

    uint256 public loanId;
    uint256 public debt;
    uint16 public shareBps; // share applied now (base, or step after a guardian step-up)
    uint16 public baseShareBps; // share the borrower signed for normal times
    uint16 public stepShareBps; // guardian step-up share the borrower pre-agreed to (base <= step <= default)
    uint16 public defaultShareBps;
    uint64 public dueAt;
    uint256 public drawNonce;
    bool public associated;

    uint256 public totalRepaid;
    uint256 public totalToBorrower;
    uint256 public totalReceived;

    event Associated(int64 responseCode);
    event LoanOpened(uint256 indexed loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 defaultShareBps, uint64 dueAt);
    event DebtDrawn(uint256 indexed loanId, uint256 amount, bytes32 ref, uint256 newDebt);
    event Distributed(uint256 indexed loanId, uint256 received, uint256 toLender, uint256 toBorrower, uint256 debtLeft, bool defaulted);
    event LoanRepaid(uint256 indexed loanId, uint256 totalRepaid);
    event ShareChanged(uint256 indexed loanId, uint16 shareBps, bool stepped);

    error NotLender();
    error LoanAlreadyOpen();
    error NoOpenLoan();
    error BadTerms();
    error Expired();
    error BadSignature();

    modifier onlyLender() {
        if (msg.sender != lender) revert NotLender();
        _;
    }

    /// @param _associate set false only on networks without the HTS system contract (local tests).
    constructor(IERC20 _usdc, address _borrower, address _lender, bool _associate) EIP712("LienSplit", "1") {
        usdc = _usdc;
        borrower = _borrower;
        lender = _lender;
        if (_associate) _associateSelf();
    }

    /// @notice Retry association if it failed at construction (e.g. the factory lacked gas).
    function associate() external {
        _associateSelf();
    }

    function _associateSelf() internal {
        if (associated) return;
        (bool ok, bytes memory ret) =
            HTS.call(abi.encodeWithSelector(IHederaTokenService.associateToken.selector, address(this), address(usdc)));
        int64 code = ok && ret.length >= 32 ? abi.decode(ret, (int64)) : int64(0);
        if (code == HederaResponseCodes.SUCCESS || code == HederaResponseCodes.TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT) {
            associated = true;
        }
        emit Associated(code);
    }

    // ---------------------------------------------------------------------------------------------
    // Loans
    // ---------------------------------------------------------------------------------------------

    /// @notice Opens a loan. The borrower's EIP-712 signature over the exact terms is required, and the
    ///         principal moves from the lender to the borrower in the same transaction, so a debt can
    ///         only exist if the money actually moved. The lender must have approved this split for
    ///         `principal` USDC beforehand (HTS allowance via the ERC-20 facade).
    function openLoan(
        uint256 _loanId,
        uint256 principal,
        uint256 _debt,
        uint16 _shareBps,
        uint16 _stepShareBps,
        uint16 _defaultShareBps,
        uint64 _dueAt,
        uint256 deadline,
        bytes calldata borrowerSig
    ) external onlyLender {
        if (debt != 0) revert LoanAlreadyOpen();
        if (block.timestamp > deadline) revert Expired();
        if (
            principal == 0 || _debt < principal || _shareBps == 0 || _stepShareBps < _shareBps
                || _defaultShareBps < _stepShareBps || _defaultShareBps > MAX_BPS || _dueAt <= block.timestamp
        ) revert BadTerms();

        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    TERMS_TYPEHASH,
                    address(this),
                    _loanId,
                    principal,
                    _debt,
                    _shareBps,
                    _stepShareBps,
                    _defaultShareBps,
                    _dueAt,
                    deadline
                )
            )
        );
        if (ECDSA.recover(digest, borrowerSig) != borrower) revert BadSignature();

        loanId = _loanId;
        debt = _debt;
        shareBps = _shareBps;
        baseShareBps = _shareBps;
        stepShareBps = _stepShareBps;
        defaultShareBps = _defaultShareBps;
        dueAt = _dueAt;
        totalRepaid = 0;

        usdc.safeTransferFrom(lender, borrower, principal);
        emit LoanOpened(_loanId, principal, _debt, _shareBps, _defaultShareBps, _dueAt);
    }

    /// @notice Lien Pay: Lien paid a seller for the borrower; the borrower signed for the amount.
    ///         Adds to the open loan's debt (amount already includes Lien's fee).
    function drawDebt(uint256 amount, bytes32 ref, uint256 deadline, bytes calldata borrowerSig) external onlyLender {
        if (debt == 0) revert NoOpenLoan();
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(DRAW_TYPEHASH, address(this), loanId, amount, ref, drawNonce, deadline))
        );
        if (ECDSA.recover(digest, borrowerSig) != borrower) revert BadSignature();
        drawNonce++;
        debt += amount;
        emit DebtDrawn(loanId, amount, ref, debt);
    }

    // ---------------------------------------------------------------------------------------------
    // Guardian: switch between the two shares the borrower signed for. Lien can never pick a share
    // the borrower did not agree to; it only chooses when the step-up applies (e.g. income fell).
    // ---------------------------------------------------------------------------------------------

    function stepUp() external onlyLender {
        if (debt == 0) revert NoOpenLoan();
        shareBps = stepShareBps;
        emit ShareChanged(loanId, shareBps, true);
    }

    function stepDown() external onlyLender {
        if (debt == 0) revert NoOpenLoan();
        shareBps = baseShareBps;
        emit ShareChanged(loanId, shareBps, false);
    }

    // ---------------------------------------------------------------------------------------------
    // Splitting
    // ---------------------------------------------------------------------------------------------

    /// @notice Splits the current USDC balance. Callable by anyone.
    function distribute() external returns (uint256 toLender, uint256 toBorrower) {
        uint256 bal = usdc.balanceOf(address(this));
        if (bal == 0) return (0, 0);
        totalReceived += bal;

        bool defaulted;
        if (debt > 0) {
            defaulted = block.timestamp > dueAt;
            uint256 bps = defaulted ? defaultShareBps : shareBps;
            toLender = (bal * bps) / MAX_BPS;
            if (toLender > debt) toLender = debt;
            debt -= toLender;
            totalRepaid += toLender;
            if (toLender > 0) usdc.safeTransfer(lender, toLender);
        }
        toBorrower = bal - toLender;
        if (toBorrower > 0) {
            totalToBorrower += toBorrower;
            usdc.safeTransfer(borrower, toBorrower);
        }
        emit Distributed(loanId, bal, toLender, toBorrower, debt, defaulted);
        if (toLender > 0 && debt == 0) emit LoanRepaid(loanId, totalRepaid);
    }

    /// @notice Current share the split would apply, for UIs and the keeper.
    function currentShareBps() external view returns (uint16) {
        if (debt == 0) return 0;
        return block.timestamp > dueAt ? defaultShareBps : shareBps;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
