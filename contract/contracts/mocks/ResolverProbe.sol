// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPermissionedResolver, IVerifiableFactory, ENSv2Roles} from "../interfaces/IENSv2.sol";

/// Fork-test helper: performs exactly the resolver steps LienVault.activate/_release perform,
/// against the live ENSv2 PermissionedResolver implementation.
contract ResolverProbe {
    uint256 public constant BORROWER_ROLES = ENSv2Roles.RESOLVER_SET_TEXT | ENSv2Roles.RESOLVER_SET_CONTENTHASH
        | ENSv2Roles.RESOLVER_SET_ABI | ENSv2Roles.RESOLVER_SET_INTERFACE;

    address public resolver;

    function lock(IVerifiableFactory factory, address impl, bytes calldata dnsName, uint256 coinType, bytes calldata split, address borrower)
        external
    {
        IPermissionedResolver.Grant[] memory grants = new IPermissionedResolver.Grant[](1);
        grants[0] = IPermissionedResolver.Grant({account: address(this), roleBitmap: ENSv2Roles.RESOLVER_ALL});
        resolver = factory.deployProxy(impl, uint256(keccak256(abi.encode(address(this), block.number))), abi.encodeCall(IPermissionedResolver.initialize, (grants, new bytes[](0))));
        bytes[] memory calls = new bytes[](3);
        calls[0] = abi.encodeCall(IPermissionedResolver.setAddress, (dnsName, coinType, split));
        calls[1] = abi.encodeCall(IPermissionedResolver.setText, (dnsName, "lien.status", "locked"));
        calls[2] = abi.encodeCall(IPermissionedResolver.setData, (dnsName, "payment-preference", hex"0001"));
        IPermissionedResolver(resolver).multicall(calls);
        IPermissionedResolver(resolver).grantRootRoles(BORROWER_ROLES, borrower);
    }

    function release(address borrower) external {
        IPermissionedResolver r = IPermissionedResolver(resolver);
        r.revokeRootRoles(BORROWER_ROLES, borrower);
        r.grantRootRoles(ENSv2Roles.RESOLVER_ALL, borrower);
        r.revokeRootRoles(ENSv2Roles.RESOLVER_ALL, address(this));
    }
}
