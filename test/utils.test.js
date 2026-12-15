// Address, Create2, MerkleProof, Context, Pausable and ReentrancyGuard.
// Address and Create2 are where QuantumCoin's 32-byte addresses matter most.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  artifact,
  deployData,
  deploy,
  deployAll,
  send,
  sendValue,
  call,
  expectRevert,
  expectEvent,
  assertAddress,
  balanceOf,
  randomAddress,
} = require("./helpers");

let wallet;
before(async () => {
  ({ wallet } = await getContext());
});

test("Address: isContract, sendValue, functionCall", async () => {
  const [address, receiver, etherReceiver] = await deployAll([
    ["AddressImpl"],
    ["CallReceiverMock"],
    ["EtherReceiverMock"],
  ]);

  assert.equal(await call(address, "isContract", [wallet.address]), false);
  assert.equal(await call(address, "isContract", [randomAddress()]), false);
  assert.equal(await call(address, "isContract", [receiver.target]), true);

  // sendValue to a 32-byte address whose upper bytes are non-zero.
  await sendValue(address.target, 1000n);
  const recipient = randomAddress();
  await send(address, "sendValue", [recipient, 400n]);
  assert.equal(await balanceOf(recipient), 400n);
  assert.equal(await balanceOf(address.target), 600n);
  await expectRevert(address, "sendValue", [recipient, 601n], "Address: insufficient balance");
  await expectRevert(
    address,
    "sendValue",
    [etherReceiver.target, 1n],
    "Address: unable to send value, recipient may have reverted"
  );

  const mockFunction = receiver.interface.encodeFunctionData("mockFunction", []);
  const reverting = receiver.interface.encodeFunctionData("mockFunctionRevertsReason", []);
  const writes = receiver.interface.encodeFunctionData("mockFunctionWritesStorage", []);
  const staticFn = receiver.interface.encodeFunctionData("mockStaticFunction", []);

  const receipt = await send(address, "functionCall", [receiver.target, mockFunction]);
  expectEvent(receipt, address, "CallReturnValue", ["0x1234"]);
  expectEvent(receipt, receiver, "MockFunctionCalled");
  await expectRevert(address, "functionCall", [receiver.target, reverting], "CallReceiverMock: reverting");
  await expectRevert(address, "functionCall", [recipient, mockFunction], "Address: call to non-contract");
  await expectRevert(address, "functionStaticCall", [receiver.target, writes], "Address: low-level static call failed");
  await call(address, "functionStaticCall", [receiver.target, staticFn]);
  await expectRevert(
    address,
    "functionCallWithValue",
    [receiver.target, mockFunction, 10_000n],
    "Address: insufficient balance for call"
  );
});

test("Create2: computed address matches the SDK and the deployed contract", async () => {
  const create2 = await deploy("Create2Impl");
  const salt = qc.keccak256(qc.toUtf8Bytes("quantumcoin-salt"));
  const initCode = artifact("ERC1820Implementer").bytecode;
  const codeHash = qc.keccak256(initCode);

  const fromSdk = qc.getCreate2Address(create2.target, salt, codeHash);
  const fromContract = await call(create2, "computeAddress", [salt, codeHash]);
  const fromContractWithDeployer = await call(create2, "computeAddressWithDeployer", [salt, codeHash, create2.target]);
  assertAddress(fromContract, fromSdk, "Create2.computeAddress must match the QuantumCoin CREATE2 formula");
  assertAddress(fromContractWithDeployer, fromSdk);

  // Another deployer gives another address.
  const otherDeployer = randomAddress();
  assertAddress(
    await call(create2, "computeAddressWithDeployer", [salt, codeHash, otherDeployer]),
    qc.getCreate2Address(otherDeployer, salt, codeHash)
  );

  const { provider } = await getContext();
  await send(create2, "deployERC1820Implementer", [0n, salt]);
  assert.ok((await provider.getCode(fromSdk)).length > 2, "no code at the predicted CREATE2 address");

  // Same salt and code again: the address is taken.
  await expectRevert(create2, "deployERC1820Implementer", [0n, salt], "Create2: Failed on deploy");

  // Deploy arbitrary creation code with constructor arguments.
  const token = artifact("ERC20Mock");
  const ctorArgs = deployData(token, ["Name", "SYM", wallet.address, 100n]);
  const salt2 = qc.keccak256(qc.toUtf8Bytes("token"));
  const predicted = qc.getCreate2Address(create2.target, salt2, qc.keccak256(ctorArgs));
  await send(create2, "deploy", [0n, salt2, ctorArgs], { gasLimit: 4_000_000n });
  const deployed = new qc.Contract(predicted, token.abi, wallet);
  assert.equal(await call(deployed, "symbol"), "SYM");
  assert.equal(await call(deployed, "balanceOf", [wallet.address]), 100n);
  await expectRevert(create2, "deploy", [1n, salt2, ctorArgs], "Create2: insufficient balance");
});

// Sorted-pair Merkle tree, matching MerkleProof.verify.
function hashPair(a, b) {
  const [x, y] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return qc.keccak256(qc.concat([x, y]));
}
function merkle(leaves) {
  const layers = [leaves];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next = [];
    for (let i = 0; i < prev.length; i += 2) next.push(i + 1 < prev.length ? hashPair(prev[i], prev[i + 1]) : prev[i]);
    layers.push(next);
  }
  const proof = (index) => {
    const out = [];
    for (let l = 0; l < layers.length - 1; l++) {
      const sibling = index ^ 1;
      if (sibling < layers[l].length) out.push(layers[l][sibling]);
      index >>= 1;
    }
    return out;
  };
  return { root: layers[layers.length - 1][0], proof };
}

test("MerkleProof.verify", async () => {
  const proofLib = await deploy("MerkleProofWrapper");
  const leaves = ["a", "b", "c", "d", "e"].map((s) => qc.keccak256(qc.toUtf8Bytes(s)));
  const tree = merkle(leaves);
  for (let i = 0; i < leaves.length; i++) {
    assert.equal(await call(proofLib, "verify", [tree.proof(i), tree.root, leaves[i]]), true, `leaf ${i}`);
  }
  assert.equal(await call(proofLib, "verify", [tree.proof(0), tree.root, leaves[1]]), false);
  const other = merkle(["x", "y"].map((s) => qc.keccak256(qc.toUtf8Bytes(s))));
  assert.equal(await call(proofLib, "verify", [other.proof(0), tree.root, leaves[0]]), false);
});

test("Context: _msgSender is the full 32-byte sender", async () => {
  const [context, caller] = await deployAll([["ContextMock"], ["ContextMockCaller"]]);
  expectEvent(await send(context, "msgSender"), context, "Sender", [wallet.address]);
  expectEvent(await send(caller, "callSender", [context.target]), context, "Sender", [caller.target]);
});

test("Pausable", async () => {
  const pausable = await deploy("PausableMock");
  assert.equal(await call(pausable, "paused"), false);
  await expectRevert(pausable, "drasticMeasure", [], "Pausable: not paused");
  const receipt = await send(pausable, "pause");
  expectEvent(receipt, pausable, "Paused", [wallet.address]);
  assert.equal(await call(pausable, "paused"), true);
  await expectRevert(pausable, "normalProcess", [], "Pausable: paused");
  await expectRevert(pausable, "pause", [], "Pausable: paused");
  await call(pausable, "drasticMeasure");
  expectEvent(await send(pausable, "unpause"), pausable, "Unpaused", [wallet.address]);
  await send(pausable, "normalProcess");
  assert.equal(await call(pausable, "count"), 1n);
});

test("ReentrancyGuard", async () => {
  const [reentrancy, attacker] = await deployAll([["ReentrancyMock"], ["ReentrancyAttack"]]);
  assert.equal(await call(reentrancy, "counter"), 0n);
  await expectRevert(reentrancy, "countAndCall", [attacker.target], "ReentrancyAttack: failed call");
  await expectRevert(reentrancy, "countLocalRecursive", [10n], "ReentrancyGuard: reentrant call");
  await expectRevert(reentrancy, "countThisRecursive", [10n], "ReentrancyMock: failed call");
  await send(reentrancy, "callback");
  assert.equal(await call(reentrancy, "counter"), 1n);
});
