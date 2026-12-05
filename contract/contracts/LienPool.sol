// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHederaTokenService, HederaResponseCodes} from "./interfaces/IHederaTokenService.sol";

/// @title LienPool
/// @notice Two-layer USDC lending pool on Hedera that funds Lien's loans to AI agents.
///         - Junior layer: Lien's own capital. Takes losses first, earns a premium for that.
///         - Senior layer: other agents' deposits, as transferable shares (this ERC-20, "lsUSDC").
///         Lien (the operator) draws USDC to fund a loan and pays principal + interest back as the
///         borrower's split repays. Lien keeps `feeBps` of the interest as its revenue; the rest goes
///         to the layers. Lender deposits are never Lien's revenue: the books keep them apart.
///
///         Limits the operator's key can't get around: at most `maxUtilBps` of the pool lent out,
///         at most `maxLoanBps` of it in one loan, no new lending while the junior layer is below
///         `minJuniorBps` of the pool, and parameter changes wait `PARAM_DELAY`.
/// @dev    Senior share price = seniorAssets / supply, with OpenZeppelin-style virtual shares and
///         dead shares on the first deposit, and assets are booked (never read from balanceOf), so a
///         donation can't move the price (ERC-4626 inflation attack).
contract LienPool is ERC20 {
    using SafeERC20 for IERC20;

    struct Params {
        uint16 feeBps; // Lien's cut of interest (its revenue)
        uint16 juniorPremiumBps; // share of the senior layer's interest paid to junior for first loss
        uint16 maxUtilBps; // at most this much of the pool lent out
        uint16 maxLoanBps; // at most this much of the pool in one loan
        uint16 minJuniorBps; // new lending pauses while junior < this share of the pool
    }

    struct Withdrawal {
        address owner;
        uint256 shares;
    }

    uint256 public constant PARAM_DELAY = 1 days;
    uint8 internal constant OFFSET = 6; // virtual shares: 10**6 per unit of virtual asset
    uint256 public constant DEAD_SHARES = 1_000;
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    address internal constant HTS = address(0x167);

    IERC20 public immutable usdc;
    address public immutable operator;

    Params public params;
    Params public pendingParams;
    uint256 public pendingParamsAt;
    bool public paused;

    uint256 public juniorAssets; // booked value of the junior layer (cash + its part of loans)
    uint256 public seniorAssets; // booked value of the senior layer
    uint256 public lent; // principal currently out on loans
    uint256 public feesEarned; // all-time interest Lien kept as its fee
    uint256 public seniorLosses; // all-time losses the senior layer took (should stay 0)

    /// Borrowers and the accounts linked to them (ENSIP-28 accounts, common funders) can't deposit:
    /// nobody lends to itself through the pool.
    mapping(address => bool) public blocked;

    Withdrawal[] public queue;
    uint256 public queueHead;

    event Deposited(address indexed from, address indexed receiver, uint256 assets, uint256 shares);
    event WithdrawQueued(uint256 indexed id, address indexed owner, uint256 shares);
    event Withdrawn(address indexed owner, uint256 shares, uint256 assets);
    event JuniorChanged(int256 delta, uint256 juniorAssets);
    event Borrowed(bytes32 indexed loanRef, uint256 amount, uint256 lent);
    event Repaid(bytes32 indexed loanRef, uint256 principal, uint256 interest, uint256 fee, uint256 toJunior, uint256 toSenior);
    event WrittenOff(bytes32 indexed loanRef, uint256 principal, uint256 juniorLoss, uint256 seniorLoss);
    event Blocked(address indexed account, bool blocked);
    event ParamsProposed(Params p, uint256 at);
    event ParamsApplied(Params p);
    event Paused(bool paused);

    error NotOperator();
    error IsBlocked();
    error IsPaused();
    error OverUtilisation();
    error OverLoanCap();
    error JuniorTooThin();
    error InsufficientIdle();
    error TooEarly();
    error BadParams();
    error ZeroAmount();

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    constructor(IERC20 _usdc, address _operator, Params memory _params, bool _associate) ERC20("Lien Senior Share", "lsUSDC") {
        usdc = _usdc;
        operator = _operator;
        _checkParams(_params);
        params = _params;
        if (_associate) {
            (bool ok, bytes memory ret) =
                HTS.call(abi.encodeWithSelector(IHederaTokenService.associateToken.selector, address(this), address(_usdc)));
            int64 code = ok && ret.length >= 32 ? abi.decode(ret, (int64)) : int64(0);
            require(code == HederaResponseCodes.SUCCESS || code == HederaResponseCodes.TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT, "associate");
        }
    }

    /// USDC has 6 decimals; shares carry the virtual-share offset on top (as OpenZeppelin ERC-4626).
    function decimals() public pure override returns (uint8) {
        return 6 + OFFSET;
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    function totalAssets() public view returns (uint256) {
        return juniorAssets + seniorAssets;
    }

    /// USDC not lent out (booked, so donations to the contract don't count).
    function idle() public view returns (uint256) {
        return totalAssets() - lent;
    }

    function utilisationBps() public view returns (uint256) {
        uint256 t = totalAssets();
        return t == 0 ? 0 : (lent * 10_000) / t;
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        return Math.mulDiv(assets, totalSupply() + 10 ** OFFSET, seniorAssets + 1);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return Math.mulDiv(shares, seniorAssets + 1, totalSupply() + 10 ** OFFSET);
    }

    /// Largest loan the pool can fund right now.
    function maxBorrow() public view returns (uint256) {
        uint256 t = totalAssets();
        if (paused || juniorAssets * 10_000 < uint256(params.minJuniorBps) * t) return 0;
        uint256 byUtil = (t * params.maxUtilBps) / 10_000;
        uint256 room = byUtil > lent ? byUtil - lent : 0;
        uint256 byLoan = (t * params.maxLoanBps) / 10_000;
        return Math.min(room, byLoan);
    }

    function queueLength() external view returns (uint256) {
        return queue.length - queueHead;
    }

    // ---------------------------------------------------------------------------------------------
    // Senior lenders
    // ---------------------------------------------------------------------------------------------

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        if (blocked[msg.sender] || blocked[receiver]) revert IsBlocked();
        shares = convertToShares(assets);
        usdc.safeTransferFrom(msg.sender, address(this), assets);
        seniorAssets += assets;
        if (totalSupply() == 0) {
            // dead shares make the first share price impossible to skew
            _mint(DEAD, DEAD_SHARES);
            shares -= DEAD_SHARES;
        }
        _mint(receiver, shares);
        emit Deposited(msg.sender, receiver, assets, shares);
    }

    /// @notice Withdraw now if the queue is empty and enough is unlent; otherwise wait in line.
    ///         Queued shares are held by the pool and priced when paid (they keep earning and
    ///         keep sharing losses until then).
    function requestWithdraw(uint256 shares) external returns (uint256 assetsPaid) {
        if (shares == 0) revert ZeroAmount();
        uint256 assets = convertToAssets(shares);
        if (queue.length == queueHead && assets <= idle()) {
            _burn(msg.sender, shares);
            seniorAssets -= assets;
            usdc.safeTransfer(msg.sender, assets);
            emit Withdrawn(msg.sender, shares, assets);
            return assets;
        }
        _transfer(msg.sender, address(this), shares);
        queue.push(Withdrawal(msg.sender, shares));
        emit WithdrawQueued(queue.length - 1, msg.sender, shares);
        return 0;
    }

    /// @notice Pays queued withdrawals in order while there is unlent cash. Anyone can call it
    ///         (Lien's keeper after each repayment; a HIP-1215 scheduled call works the same).
    function processQueue(uint256 maxItems) public returns (uint256 paid) {
        while (paid < maxItems && queueHead < queue.length) {
            Withdrawal memory w = queue[queueHead];
            uint256 assets = convertToAssets(w.shares);
            if (assets > idle()) break;
            _burn(address(this), w.shares);
            seniorAssets -= assets;
            delete queue[queueHead];
            queueHead++;
            paid++;
            usdc.safeTransfer(w.owner, assets);
            emit Withdrawn(w.owner, w.shares, assets);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Operator (Lien)
    // ---------------------------------------------------------------------------------------------

    function depositJunior(uint256 assets) external onlyOperator {
        usdc.safeTransferFrom(msg.sender, address(this), assets);
        juniorAssets += assets;
        emit JuniorChanged(int256(assets), juniorAssets);
    }

    /// Junior capital can leave only from unlent cash and only while it still covers its floor.
    function withdrawJunior(uint256 assets) external onlyOperator {
        if (assets > idle() || assets > juniorAssets) revert InsufficientIdle();
        juniorAssets -= assets;
        if (lent > 0 && juniorAssets * 10_000 < uint256(params.minJuniorBps) * totalAssets()) revert JuniorTooThin();
        usdc.safeTransfer(msg.sender, assets);
        emit JuniorChanged(-int256(assets), juniorAssets);
    }

    function borrow(uint256 amount, bytes32 loanRef) external onlyOperator {
        if (paused) revert IsPaused();
        uint256 t = totalAssets();
        if (juniorAssets * 10_000 < uint256(params.minJuniorBps) * t) revert JuniorTooThin();
        if ((lent + amount) * 10_000 > uint256(params.maxUtilBps) * t) revert OverUtilisation();
        if (amount * 10_000 > uint256(params.maxLoanBps) * t) revert OverLoanCap();
        lent += amount;
        usdc.safeTransfer(operator, amount);
        emit Borrowed(loanRef, amount, lent);
    }

    /// @notice Returns principal and interest collected from a borrower's split. Lien keeps its fee
    ///         (it is never pulled in), the rest is shared by the layers.
    function repay(bytes32 loanRef, uint256 principal, uint256 interest) external onlyOperator {
        if (principal > lent) principal = lent;
        uint256 fee = (interest * params.feeBps) / 10_000;
        uint256 net = interest - fee;
        usdc.safeTransferFrom(msg.sender, address(this), principal + net);
        lent -= principal;
        feesEarned += fee;

        uint256 t = totalAssets();
        uint256 toSenior = t == 0 ? 0 : (net * seniorAssets) / t;
        uint256 premium = (toSenior * params.juniorPremiumBps) / 10_000;
        toSenior -= premium;
        uint256 toJunior = net - toSenior;
        seniorAssets += toSenior;
        juniorAssets += toJunior;
        emit Repaid(loanRef, principal, interest, fee, toJunior, toSenior);
        processQueue(10);
    }

    /// @notice A defaulted loan's unpaid principal: the junior layer absorbs it first.
    function writeOff(bytes32 loanRef, uint256 principal) external onlyOperator {
        if (principal > lent) principal = lent;
        lent -= principal;
        uint256 j = Math.min(principal, juniorAssets);
        juniorAssets -= j;
        uint256 s = principal - j;
        seniorAssets -= Math.min(s, seniorAssets);
        seniorLosses += s;
        emit WrittenOff(loanRef, principal, j, s);
    }

    function setBlocked(address account, bool isBlocked) external onlyOperator {
        blocked[account] = isBlocked;
        emit Blocked(account, isBlocked);
    }

    function setPaused(bool p) external onlyOperator {
        paused = p;
        emit Paused(p);
    }

    /// Parameter changes are announced and wait PARAM_DELAY, so a stolen key can't quietly loosen them.
    function proposeParams(Params calldata p) external onlyOperator {
        _checkParams(p);
        pendingParams = p;
        pendingParamsAt = block.timestamp + PARAM_DELAY;
        emit ParamsProposed(p, pendingParamsAt);
    }

    function applyParams() external {
        if (pendingParamsAt == 0 || block.timestamp < pendingParamsAt) revert TooEarly();
        params = pendingParams;
        pendingParamsAt = 0;
        emit ParamsApplied(params);
    }

    function _checkParams(Params memory p) internal pure {
        if (p.feeBps > 5000 || p.juniorPremiumBps > 5000 || p.maxUtilBps > 9000 || p.maxLoanBps > 2500 || p.minJuniorBps > 10_000) {
            revert BadParams();
        }
    }
}
