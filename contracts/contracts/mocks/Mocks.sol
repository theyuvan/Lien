// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IPermissionedResolver} from "../interfaces/IENSv2.sol";

/// Test-only mocks. They model the ENSv2 behaviour the vault relies on, not the full contracts.

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Stands in for the HTS system contract at 0x167 (installed with hardhat_setCode).
contract MockHTS {
    function associateToken(address, address) external pure returns (int64) {
        return 22;
    }
}

contract MockPermissionedResolver {
    mapping(address => uint256) public rootRoles;
    /// per-record (setter-scoped) roles: resource = keccak256(abi.encodePacked(argument))
    mapping(uint256 => mapping(address => uint256)) public scopedRoles;
    mapping(bytes32 => mapping(uint256 => bytes)) public addrs;
    mapping(bytes32 => mapping(string => string)) public texts;
    mapping(bytes32 => mapping(string => bytes)) public datas;
    bool private _initialized;

    uint256 constant SET_ADDRESS = 1 << 0;
    uint256 constant SET_TEXT = 1 << 4;
    uint256 constant SET_DATA = 1 << 24;
    uint256 constant LOW = (1 << 128) - 1;

    error Unauthorized(uint256 role, address account);

    function initialize(IPermissionedResolver.Grant[] calldata grants, bytes[] calldata calls) external {
        require(!_initialized, "init");
        _initialized = true;
        for (uint256 i; i < grants.length; i++) rootRoles[grants[i].account] |= grants[i].roleBitmap;
        address caller = grants.length > 0 ? grants[0].account : msg.sender;
        for (uint256 i; i < calls.length; i++) _dispatch(caller, calls[i]);
    }

    /// Like the real resolver, each call runs with the caller's own roles.
    function multicall(bytes[] calldata data) external returns (bytes[] memory results) {
        results = new bytes[](data.length);
        for (uint256 i; i < data.length; i++) _dispatch(msg.sender, data[i]);
    }

    function _dispatch(address caller, bytes calldata data) internal {
        bytes4 sel = bytes4(data[:4]);
        if (sel == this.setAddress.selector) {
            (bytes memory n, uint256 c, bytes memory a) = abi.decode(data[4:], (bytes, uint256, bytes));
            _check(SET_ADDRESS, uint256(keccak256(abi.encodePacked(c))), caller);
            addrs[keccak256(n)][c] = a;
        } else if (sel == this.setText.selector) {
            (bytes memory n, string memory k, string memory v) = abi.decode(data[4:], (bytes, string, string));
            _check(SET_TEXT, uint256(keccak256(bytes(k))), caller);
            texts[keccak256(n)][k] = v;
        } else if (sel == this.setData.selector) {
            (bytes memory n, string memory k, bytes memory v) = abi.decode(data[4:], (bytes, string, bytes));
            _check(SET_DATA, uint256(keccak256(bytes(k))), caller);
            datas[keccak256(n)][k] = v;
        } else {
            revert("unknown call");
        }
    }

    /// Allowed when the account holds the role at root or on the record's own resource.
    function _check(uint256 role, uint256 resource, address account) internal view {
        if (rootRoles[account] & role == role) return;
        if (scopedRoles[resource][account] & role == role) return;
        revert Unauthorized(role, account);
    }

    function _checkRoot(uint256 role, address account) internal view {
        if (rootRoles[account] & role != role) revert Unauthorized(role, account);
    }

    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool) {
        _checkRoot((roleBitmap & LOW) << 128, msg.sender);
        rootRoles[account] |= roleBitmap;
        return true;
    }

    function revokeRootRoles(uint256 roleBitmap, address account) external returns (bool) {
        _checkRoot((roleBitmap & LOW) << 128, msg.sender);
        rootRoles[account] &= ~roleBitmap;
        return true;
    }

    function grantSetterRoles(bytes calldata setter, address account) external returns (bool) {
        bytes4 sel = bytes4(setter[:4]);
        uint256 role;
        uint256 resource;
        if (sel == this.setText.selector) {
            (, string memory k,) = abi.decode(setter[4:], (bytes, string, string));
            (role, resource) = (SET_TEXT, uint256(keccak256(bytes(k))));
        } else if (sel == this.setAddress.selector) {
            (, uint256 c,) = abi.decode(setter[4:], (bytes, uint256, bytes));
            (role, resource) = (SET_ADDRESS, uint256(keccak256(abi.encodePacked(c))));
        } else if (sel == this.setData.selector) {
            (, string memory k,) = abi.decode(setter[4:], (bytes, string, bytes));
            (role, resource) = (SET_DATA, uint256(keccak256(bytes(k))));
        } else {
            revert("unknown setter");
        }
        _checkRoot(role << 128, msg.sender);
        scopedRoles[resource][account] |= role;
        return true;
    }

    function revokeRoles(uint256 resource, uint256 roleBitmap, address account) external returns (bool) {
        _checkRoot((roleBitmap & LOW) << 128, msg.sender);
        scopedRoles[resource][account] &= ~roleBitmap;
        return true;
    }

    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool) {
        return rootRoles[account] & roleBitmap == roleBitmap;
    }

    function hasRoles(uint256 resource, uint256 roleBitmap, address account) external view returns (bool) {
        return scopedRoles[resource][account] & roleBitmap == roleBitmap;
    }

    function setAddress(bytes calldata name, uint256 coinType, bytes calldata a) external {
        _check(SET_ADDRESS, uint256(keccak256(abi.encodePacked(coinType))), msg.sender);
        addrs[keccak256(name)][coinType] = a;
    }

    function setText(bytes calldata name, string calldata key, string calldata value) external {
        _check(SET_TEXT, uint256(keccak256(bytes(key))), msg.sender);
        texts[keccak256(name)][key] = value;
    }

    function setData(bytes calldata name, string calldata key, bytes calldata value) external {
        _check(SET_DATA, uint256(keccak256(bytes(key))), msg.sender);
        datas[keccak256(name)][key] = value;
    }

    function addr(bytes calldata name, uint256 coinType) external view returns (bytes memory) {
        return addrs[keccak256(name)][coinType];
    }

    function text(bytes calldata name, string calldata key) external view returns (string memory) {
        return texts[keccak256(name)][key];
    }
}

/// Deploys a fresh resolver per call (the real factory deploys a UUPS proxy to `implementation`).
contract MockVerifiableFactory {
    event ProxyDeployed(address proxy);

    function deployProxy(address, uint256, bytes calldata data) external returns (address proxy) {
        proxy = address(new MockPermissionedResolver());
        (bool ok, bytes memory ret) = proxy.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        emit ProxyDeployed(proxy);
    }
}

/// Minimal single-token-per-label ERC-1155 registry with version bits in the token id.
contract MockPermissionedRegistry {
    struct Entry {
        address owner;
        address resolver;
        uint32 version;
    }

    mapping(uint256 canonical => Entry) internal entries;
    mapping(uint256 canonical => mapping(address => uint256)) internal _roles;

    uint256 constant SET_RESOLVER = 1 << 24;

    function _canon(uint256 anyId) internal pure returns (uint256) {
        return anyId & ~uint256(0xffffffff);
    }

    function register(string calldata label, address owner, address resolver) external returns (uint256 tokenId) {
        uint256 c = _canon(uint256(keccak256(bytes(label))));
        entries[c] = Entry(owner, resolver, 1);
        _roles[c][owner] = SET_RESOLVER | ((1 << 28) << 128);
        return c | 1;
    }

    function getTokenId(uint256 anyId) public view returns (uint256) {
        uint256 c = _canon(anyId);
        return c | entries[c].version;
    }

    function getResolver(string calldata label) external view returns (address) {
        return entries[_canon(uint256(keccak256(bytes(label))))].resolver;
    }

    function ownerOf(uint256 anyId) external view returns (address) {
        return entries[_canon(anyId)].owner;
    }

    function roles(uint256 anyId, address account) external view returns (uint256) {
        return _roles[_canon(anyId)][account];
    }

    function setResolver(uint256 anyId, address resolver) external {
        uint256 c = _canon(anyId);
        require(_roles[c][msg.sender] & SET_RESOLVER != 0, "no SET_RESOLVER");
        entries[c].resolver = resolver;
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes calldata data) external {
        uint256 c = _canon(id);
        Entry storage e = entries[c];
        require(amount == 1 && e.owner == from, "not owner");
        require(msg.sender == from, "not authorised");
        require(id == (c | e.version), "stale token id");
        // roles move atomically with the token; the version bumps (token regeneration)
        uint256 r = _roles[c][from];
        delete _roles[c][from];
        _roles[c][to] = r;
        e.owner = to;
        e.version += 1;
        if (to.code.length > 0) {
            bytes4 ret = IERC1155Receiver(to).onERC1155Received(msg.sender, from, c | e.version, 1, data);
            require(ret == IERC1155Receiver.onERC1155Received.selector, "rejected");
        }
    }
}
