// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Slices of ENSv2 contracts, matching the deployed ABIs shipped in @ensdomains/ensjs-abi v2
///         (contracts-v2 `post-audit-2`).

interface IPermissionedRegistry {
    struct State {
        uint8 status;
        uint64 expiry;
        address latestOwner;
        uint256 tokenId;
        uint256 resource;
    }

    function getState(uint256 anyId) external view returns (State memory);
    function getTokenId(uint256 anyId) external view returns (uint256);
    function getResolver(string calldata label) external view returns (address);
    function setResolver(uint256 anyId, address resolver) external;
    function roles(uint256 anyId, address account) external view returns (uint256);
    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes calldata data) external;
}

interface IPermissionedResolver {
    struct Grant {
        address account;
        uint256 roleBitmap;
    }

    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool);
    /// Per-record role: `setter` is calldata of the setter for one argument (text key, coin type...).
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
    function revokeRoles(uint256 resource, uint256 roleBitmap, address account) external returns (bool);
    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool);
    function hasRoles(uint256 resource, uint256 roleBitmap, address account) external view returns (bool);
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
    function multicall(bytes[] calldata data) external returns (bytes[] memory);
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data) external returns (address);
}

/// @notice Role bit positions (nybble-packed). Resolver and registry sets must never be mixed.
library ENSv2Roles {
    // PermissionedResolver
    uint256 internal constant RESOLVER_SET_ADDRESS = 1 << 0;
    uint256 internal constant RESOLVER_SET_TEXT = 1 << 4;
    uint256 internal constant RESOLVER_SET_CONTENTHASH = 1 << 8;
    uint256 internal constant RESOLVER_SET_ABI = 1 << 12;
    uint256 internal constant RESOLVER_SET_INTERFACE = 1 << 16;
    uint256 internal constant RESOLVER_SET_NAME = 1 << 20;
    uint256 internal constant RESOLVER_SET_DATA = 1 << 24;
    uint256 internal constant RESOLVER_LINK = 1 << 28;
    uint256 internal constant RESOLVER_ALL = 0x1111111111111111111111111111111111111111111111111111111111111111;

    // PermissionedRegistry
    uint256 internal constant REGISTRY_SET_RESOLVER = 1 << 24;
    uint256 internal constant REGISTRY_CAN_TRANSFER_ADMIN = (1 << 28) << 128;
}
