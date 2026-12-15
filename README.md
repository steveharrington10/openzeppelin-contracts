# QuantumCoin OpenZeppelin Contracts (`@quantumcoin/openzeppelin`)

**A library for secure smart contract development.** Build on a solid foundation of community-vetted code.

## QuantumCoin port

This is OpenZeppelin Contracts 3.4.1 (Solidity 0.7) adapted for the QuantumCoin blockchain and its
Solidity compiler ([`@quantumcoin/solc`](https://www.npmjs.com/package/@quantumcoin/solc)). QuantumCoin
differs from Ethereum in ways that affect these contracts:

* **Addresses are 32 bytes.** Every place that narrowed an address to `uint160` silently dropped the
  upper 12 bytes. `EnumerableSet.AddressSet`, `EnumerableMap.UintToAddressMap` (and so `AccessControl`
  members and `ERC721` owners) and `Create2.computeAddress` now convert through `uint256`.
* **CREATE2 addresses** are the full 32-byte `keccak256(0xff ++ deployer ++ salt ++ keccak256(initCode))`.
* **`Clones` (EIP-1167)** pushes the 32-byte master address with `PUSH32` instead of `PUSH20`. The
  init code is 0x43 bytes and the runtime code 0x39 bytes; see `contracts/proxy/Clones.sol`.
* **32-byte hex literals** are read as address literals by the compiler, so `bytes32` constants such as
  the EIP-1967 storage slots are written as `bytes32(<checksummed literal>)`.
* **No `ecrecover` and no ECDSA signatures.** QuantumCoin uses post-quantum signatures, so `ECDSA`,
  `EIP712`, `ERC20Permit`/`IERC20Permit` (the whole `drafts` folder) and the GSN recipients
  (`GSNRecipient*`, `IRelayHub`, `IRelayRecipient`, which depend on ECDSA-signed relays and a 20-byte
  `msg.data` suffix) are removed.
* **No ERC1820 registry.** The canonical registry is deployed with a keyless ECDSA transaction, which
  is impossible on QuantumCoin, so `ERC777` and `ERC777PresetFixedSupply` are removed.
  `ERC1820Implementer` is kept.
* **No beacon proxies.** `BeaconProxy`, `UpgradeableBeacon` and `IBeacon` are removed; use
  `TransparentUpgradeableProxy` with `ProxyAdmin`, or `Clones`.

* **Upstream security fixes backported**: `TimelockController` (GHSA-fg47-3c2x-m2wr, critical),
  `ERC165Checker` (GHSA-7grf-83vw-6f5x), `TransparentUpgradeableProxy` (GHSA-mx2q-35m2-x2rh; call admin functions
  through `ITransparentUpgradeableProxy`) and `Initializable` (GHSA-9c22-pwxw-p6hx; parent initializers must use the
  new `onlyInitializing` modifier). See the CHANGELOG.

### Building and testing

```console
$ npm install
$ npm run compile   # compiles every contract with @quantumcoin/solc into build/
$ npm test          # compiles, starts a local QuantumCoin devnet if needed, runs test/*.test.js
```

The tests use Node's built-in test runner and the [`quantumcoin`](https://www.npmjs.com/package/quantumcoin)
SDK against a live devnet (`scripts/devnet.js` downloads and starts one; see the environment
variables at the top of that file). Devnet time cannot be advanced, so time-based tests
(`TokenTimelock`, `TimelockController`) wait for real blocks.

Each test file funds a fresh wallet of its own from the devnet's funded account and uses it for every
transaction, so other tools using the funded account at the same time do not cause nonce conflicts.
Set `QC_USE_FUNDED_ACCOUNT=1` to send directly from the funded account instead.

## Upstream overview

 * Implementations of standards like [ERC20](https://docs.openzeppelin.com/contracts/erc20) and [ERC721](https://docs.openzeppelin.com/contracts/erc721).
 * Flexible [role-based permissioning](https://docs.openzeppelin.com/contracts/access-control) scheme.
 * Reusable [Solidity components](https://docs.openzeppelin.com/contracts/utilities) to build custom contracts and complex decentralized systems.
 * Upstream OpenZeppelin Contracts were audited up to v2.0.0. **This QuantumCoin port has not been independently audited.**

## Overview

### Installation

```console
$ npm install @quantumcoin/openzeppelin
```

The package is published from the `contracts/` folder, so import paths start directly at the module folder.

### Usage

Compile with [`@quantumcoin/solc`](https://www.npmjs.com/package/@quantumcoin/solc) (Solidity 0.7.6):

```solidity
pragma solidity ^0.7.0;

import "@quantumcoin/openzeppelin/token/ERC721/ERC721.sol";

contract MyCollectible is ERC721 {
    constructor() ERC721("MyCollectible", "MCO") {
    }
}
```

To keep your system secure, use the installed code as-is rather than copying or modifying it. Only the contracts and functions you use are deployed.

## Learn More

The upstream guides in the [OpenZeppelin docs site](https://docs.openzeppelin.com/contracts) (written for Ethereum; apply the QuantumCoin differences above) will teach about different concepts, and how to use the related contracts that OpenZeppelin Contracts provides:

* [Access Control](https://docs.openzeppelin.com/contracts/access-control): decide who can perform each of the actions on your system.
* [Tokens](https://docs.openzeppelin.com/contracts/tokens): create tradeable assets or collectives, and distribute them via [Crowdsales](https://docs.openzeppelin.com/contracts/crowdsales).
* [Utilities](https://docs.openzeppelin.com/contracts/utilities): generic useful tools, including non-overflowing math and trustless paying systems. (Signature verification is not available on QuantumCoin; see above.)

The [full API](https://docs.openzeppelin.com/contracts/api/token/ERC20) is also thoroughly documented, and serves as a great reference when developing your smart contract application. You can also ask for help or follow Contracts's development in the [community forum](https://forum.openzeppelin.com).

Finally, you may want to take a look at the [guides on our blog](https://blog.openzeppelin.com/guides), which cover several common use cases and good practices.. The following articles provide great background reading, though please note, some of the referenced tools have changed as the tooling in the ecosystem continues to rapidly evolve.

* [The Hitchhiker’s Guide to Smart Contracts in Ethereum](https://blog.openzeppelin.com/the-hitchhikers-guide-to-smart-contracts-in-ethereum-848f08001f05) will help you get an overview of the various tools available for smart contract development, and help you set up your environment.
* [A Gentle Introduction to Ethereum Programming, Part 1](https://blog.openzeppelin.com/a-gentle-introduction-to-ethereum-programming-part-1-783cc7796094) provides very useful information on an introductory level, including many basic concepts from the Ethereum platform.
* For a more in-depth dive, you may read the guide [Designing the Architecture for Your Ethereum Application](https://blog.openzeppelin.com/designing-the-architecture-for-your-ethereum-application-9cec086f8317), which discusses how to better structure your application and its relationship to the real world.

## Security

This port is maintained independently of [OpenZeppelin](https://openzeppelin.com). OpenZeppelin's audits apply to upstream code only; the QuantumCoin changes (32-byte addresses, `Clones`, the backported security fixes, removed modules) **have not been independently audited**. Use common sense when deploying contracts that hold real value. We take no responsibility for your implementation decisions or any security problems you might experience.

Report security issues privately through [GitHub security advisories](https://github.com/blakehartin/openzeppelin-contracts/security/advisories/new) for this repository. Do not report QuantumCoin port issues to OpenZeppelin.

## Contribute

See the [contribution guide](CONTRIBUTING.md).

## License

Released under the [MIT License](LICENSE), as upstream OpenZeppelin Contracts.
