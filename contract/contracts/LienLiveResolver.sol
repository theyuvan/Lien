// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title LienLiveResolver
/// @notice Wildcard (ENSIP-10) resolver for `loan.lien.eth` and every `<borrower>.loan.lien.eth`
///         below it. Records are read live from Hedera by Lien's gateway through CCIP-Read
///         (EIP-3668): debt left, share, due date, status, guardian state and the split address.
///         Nothing is written on Sepolia when a loan changes, so live state costs no gas.
/// @dev    The gateway signs `keccak256(0x1900 ‖ this ‖ expires ‖ keccak256(request) ‖ keccak256(result))`
///         (the format of ENS's reference OffchainResolver); only `signer`'s answers are accepted.
contract LienLiveResolver {
    error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData);
    error NotOwner();
    error Expired();
    error BadSignature();

    event GatewayChanged(string url, address signer);

    address public immutable owner;
    string public url; // e.g. https://lien.example/ccip/{sender}/{data}.json
    address public signer;

    constructor(string memory _url, address _signer) {
        owner = msg.sender;
        url = _url;
        signer = _signer;
        emit GatewayChanged(_url, _signer);
    }

    function setGateway(string calldata _url, address _signer) external {
        if (msg.sender != owner) revert NotOwner();
        url = _url;
        signer = _signer;
        emit GatewayChanged(_url, _signer);
    }

    /// @notice ENSIP-10 entry point: always defers to the gateway.
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory) {
        bytes memory callData = abi.encodeWithSelector(LienLiveResolver.resolve.selector, name, data);
        string[] memory urls = new string[](1);
        urls[0] = url;
        revert OffchainLookup(address(this), urls, callData, LienLiveResolver.resolveWithProof.selector, callData);
    }

    /// @notice CCIP-Read callback: checks the gateway's signature and freshness, returns the result.
    function resolveWithProof(bytes calldata response, bytes calldata extraData) external view returns (bytes memory) {
        (bytes memory result, uint64 expires, bytes memory sig) = abi.decode(response, (bytes, uint64, bytes));
        if (expires < block.timestamp) revert Expired();
        bytes32 digest = makeSignatureHash(expires, extraData, result);
        if (ECDSA.recover(digest, sig) != signer) revert BadSignature();
        return result;
    }

    function makeSignatureHash(uint64 expires, bytes memory request, bytes memory result) public view returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1900", address(this), expires, keccak256(request), keccak256(result)));
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x9061b923 /* IExtendedResolver */ || interfaceId == 0x01ffc9a7 /* ERC-165 */;
    }
}
