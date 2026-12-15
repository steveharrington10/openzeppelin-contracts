// SPDX-License-Identifier: MIT

pragma solidity ^0.7.0;

import "../../introspection/IERC165.sol";

/**
 * @dev Returns ~100 KB from supportsInterface (GHSA-7grf-83vw-6f5x). Supports IERC165 itself.
 */
contract ERC165ReturnBombMock is IERC165 {
    function supportsInterface(bytes4 interfaceId) public pure override returns (bool) {
        if (interfaceId == type(IERC165).interfaceId) {
            // solhint-disable-next-line no-inline-assembly
            assembly {
                mstore(0, 1)
            }
        }
        // solhint-disable-next-line no-inline-assembly
        assembly {
            return(0, 101500)
        }
    }
}
