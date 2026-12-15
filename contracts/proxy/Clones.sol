// SPDX-License-Identifier: MIT

pragma solidity >=0.6.0 <0.8.0;

/**
 * @dev https://eips.ethereum.org/EIPS/eip-1167[EIP 1167] is a standard for
 * deploying minimal proxy contracts, also known as "clones".
 *
 * > To simply and cheaply clone contract functionality in an immutable way, this standard specifies
 * > a minimal bytecode implementation that delegates all calls to a known, fixed address.
 *
 * The library includes functions to deploy a proxy using either `create` (traditional deployment) or `create2`
 * (salted deterministic deployment). It also includes functions to predict the addresses of clones deployed using the
 * deterministic method.
 *
 * CAUTION: The master address is not checked. A clone of an address without code (an externally owned account,
 * or a contract that later self-destructs) succeeds on every call and returns no data. Check
 * {Address-isContract} on the master before cloning, and lock masters with
 * {Initializable-_disableInitializers} so they cannot be initialized and taken over.
 *
 * _Available since v3.4._
 */
library Clones {
    // QuantumCoin addresses are 32 bytes, so the EIP-1167 bytecode is adapted to push the
    // master address with PUSH32 (0x7f) instead of PUSH20 (0x73). Layout of the init code:
    //
    //   [0x00] 3d603980600a3d3981f3     creation prefix: copies and returns the 0x39-byte runtime
    //   [0x0a] 363d3d373d3d3d363d7f     runtime: copy calldata, PUSH32
    //   [0x14] <master, 32 bytes>
    //   [0x34] 5af43d82803e903d91603757fd5bf3   delegatecall, return / revert (JUMPDEST at runtime 0x37)
    //
    // The init code is 0x43 bytes long and the runtime code 0x39 bytes long.

    /**
     * @dev Deploys and returns the address of a clone that mimics the behaviour of `master`.
     *
     * This function uses the create opcode, which should never revert.
     */
    function clone(address master) internal returns (address instance) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x3d603980600a3d3981f3363d3d373d3d3d363d7f000000000000000000000000)
            mstore(add(ptr, 0x14), master)
            mstore(add(ptr, 0x34), 0x5af43d82803e903d91603757fd5bf30000000000000000000000000000000000)
            instance := create(0, ptr, 0x43)
        }
        require(instance != address(0), "ERC1167: create failed");
    }

    /**
     * @dev Deploys and returns the address of a clone that mimics the behaviour of `master`.
     *
     * This function uses the create2 opcode and a `salt` to deterministically deploy
     * the clone. Using the same `master` and `salt` multiple time will revert, since
     * the clones cannot be deployed twice at the same address.
     */
    function cloneDeterministic(address master, bytes32 salt) internal returns (address instance) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x3d603980600a3d3981f3363d3d373d3d3d363d7f000000000000000000000000)
            mstore(add(ptr, 0x14), master)
            mstore(add(ptr, 0x34), 0x5af43d82803e903d91603757fd5bf30000000000000000000000000000000000)
            instance := create2(0, ptr, 0x43, salt)
        }
        require(instance != address(0), "ERC1167: create2 failed");
    }

    /**
     * @dev Computes the address of a clone deployed using {Clones-cloneDeterministic}.
     *
     * QuantumCoin CREATE2 addresses are the full 32-byte
     * keccak256(0xff ++ deployer ++ salt ++ keccak256(initCode)).
     */
    function predictDeterministicAddress(address master, bytes32 salt, address deployer) internal pure returns (address predicted) {
        // solhint-disable-next-line no-inline-assembly
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, 0x3d603980600a3d3981f3363d3d373d3d3d363d7f000000000000000000000000)
            mstore(add(ptr, 0x14), master)
            mstore(add(ptr, 0x34), 0x5af43d82803e903d91603757fd5bf3ff00000000000000000000000000000000)
            mstore(add(ptr, 0x44), deployer)
            mstore(add(ptr, 0x64), salt)
            mstore(add(ptr, 0x84), keccak256(ptr, 0x43))
            predicted := keccak256(add(ptr, 0x43), 0x61)
        }
    }

    /**
     * @dev Computes the address of a clone deployed using {Clones-cloneDeterministic}.
     */
    function predictDeterministicAddress(address master, bytes32 salt) internal view returns (address predicted) {
        return predictDeterministicAddress(master, salt, address(this));
    }
}
