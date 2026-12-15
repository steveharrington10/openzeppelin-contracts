// SPDX-License-Identifier: MIT

pragma solidity ^0.7.0;

/**
 * @dev Implementation that accepts any call through its fallback and records the calldata. Used to check
 * that calls whose selector clashes with a proxy admin function are still delegated (GHSA-mx2q-35m2-x2rh).
 */
contract FallbackReceiverMock {
    event FallbackCalled(bytes data);

    fallback() external payable {
        emit FallbackCalled(msg.data);
    }
}
