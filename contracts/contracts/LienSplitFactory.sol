// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LienSplit} from "./LienSplit.sol";

/// @title LienSplitFactory
/// @notice Lien deploys one split per borrower so the borrower cannot change its rules. Anyone can
///         check that a payTo address is a genuine Lien split via `isSplit`.
contract LienSplitFactory {
    IERC20 public immutable usdc;
    address public immutable lender;
    bool public immutable associateOnDeploy;

    mapping(address borrower => address split) public splitOf;
    mapping(address split => bool) public isSplit;
    address[] public allSplits;

    event SplitCreated(address indexed borrower, address indexed split);

    error NotLender();
    error SplitExists();

    constructor(IERC20 _usdc, address _lender, bool _associateOnDeploy) {
        usdc = _usdc;
        lender = _lender;
        associateOnDeploy = _associateOnDeploy;
    }

    function createSplit(address borrower) external returns (address split) {
        if (msg.sender != lender) revert NotLender();
        if (splitOf[borrower] != address(0)) revert SplitExists();
        split = address(new LienSplit(usdc, borrower, lender, associateOnDeploy));
        splitOf[borrower] = split;
        isSplit[split] = true;
        allSplits.push(split);
        emit SplitCreated(borrower, split);
    }

    function splitCount() external view returns (uint256) {
        return allSplits.length;
    }
}
