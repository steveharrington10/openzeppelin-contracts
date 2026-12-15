// Detailed positive and negative tests that complement the per-module files:
// AccessControl member ordering, ERC721 enumeration after transfer/burn and
// approval errors, ERC1155 and ERC20 error paths, EnumerableSet/Map no-ops,
// Address value/delegate calls and Create2 failure modes.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  artifact,
  deploy,
  deployAll,
  send,
  sendAll,
  sendValue,
  call,
  expectRevert,
  expectTxRevert,
  expectEvent,
  assertAddress,
  balanceOf,
  newFundedWallets,
  randomAddress,
  ZERO_ADDRESS,
  MAX_UINT256,
  EMPTY_BYTES,
} = require("./helpers");

let wallet, other;
before(async () => {
  ({ wallet } = await getContext());
  [other] = await newFundedWallets(1);
});

const lower = (a) => String(a).toLowerCase();

test("AccessControl: member ordering after revoke, idempotent grant/revoke", async () => {
  const ac = await deploy("AccessControlMock");
  const ROLE = qc.id("ORDERED");
  const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
  await sendAll([
    [ac, "grantRole", [ROLE, a]],
    [ac, "grantRole", [ROLE, b]],
    [ac, "grantRole", [ROLE, c]],
  ]);
  const membersOf = async () => {
    const n = Number(await call(ac, "getRoleMemberCount", [ROLE]));
    const out = [];
    for (let i = 0; i < n; i++) out.push(lower(await call(ac, "getRoleMember", [ROLE, BigInt(i)])));
    return out;
  };
  assert.deepEqual(await membersOf(), [a, b, c].map(lower), "insertion order");

  // Swap-and-pop: removing index 0 moves the last member there.
  await send(ac, "revokeRole", [ROLE, a]);
  assert.deepEqual(await membersOf(), [c, b].map(lower));
  await expectRevert(ac, "getRoleMember", [ROLE, 2n], "EnumerableSet: index out of bounds");

  // Granting an existing member and revoking a non-member emit nothing.
  const regrant = await send(ac, "grantRole", [ROLE, b]);
  assert.equal(regrant.logs.length, 0, "no RoleGranted for an existing member");
  const rerevoke = await send(ac, "revokeRole", [ROLE, a]);
  assert.equal(rerevoke.logs.length, 0, "no RoleRevoked for a non-member");
  assert.equal(await call(ac, "getRoleMemberCount", [ROLE]), 2n);

  // Renouncing a role one does not hold is a no-op; the zero address can hold roles.
  await send(ac, "renounceRole", [ROLE, wallet.address]);
  await send(ac, "grantRole", [ROLE, ZERO_ADDRESS]);
  assert.equal(await call(ac, "hasRole", [ROLE, ZERO_ADDRESS]), true);

  // Mined negative: a non-admin grant changes nothing.
  await expectTxRevert(ac, "grantRole", [ROLE, other.address], { signer: other, gasLimit: 200_000n });
  assert.equal(await call(ac, "hasRole", [ROLE, other.address]), false);
});

test("ERC721: enumeration after transfer and burn", async () => {
  const token = await deploy("ERC721Mock", ["Enumerated", "ENM"]);
  const b = randomAddress();
  await sendAll([
    [token, "mint", [wallet.address, 1n]],
    [token, "mint", [wallet.address, 2n]],
    [token, "mint", [wallet.address, 3n]],
  ]);
  const ownedBy = async (owner) => {
    const n = Number(await call(token, "balanceOf", [owner]));
    const out = [];
    for (let i = 0; i < n; i++) out.push(await call(token, "tokenOfOwnerByIndex", [owner, BigInt(i)]));
    return out;
  };
  const all = async () => {
    const n = Number(await call(token, "totalSupply"));
    const out = [];
    for (let i = 0; i < n; i++) out.push(await call(token, "tokenByIndex", [BigInt(i)]));
    return out;
  };
  assert.deepEqual(await ownedBy(wallet.address), [1n, 2n, 3n]);

  await send(token, "transferFrom", [wallet.address, b, 1n]);
  assert.deepEqual(await ownedBy(wallet.address), [3n, 2n], "swap-and-pop in the owner's list");
  assert.deepEqual(await ownedBy(b), [1n]);
  assertAddress(await call(token, "ownerOf", [1n]), b);
  assert.deepEqual(await all(), [1n, 2n, 3n], "global index unchanged by a transfer");

  await send(token, "burn", [2n]);
  assert.deepEqual(await ownedBy(wallet.address), [3n]);
  assert.deepEqual(await all(), [1n, 3n], "swap-and-pop in the global index");
  assert.equal(await call(token, "exists", [2n]), false);
  await expectRevert(token, "ownerOf", [2n], "ERC721: owner query for nonexistent token");
  await expectRevert(token, "tokenOfOwnerByIndex", [wallet.address, 1n], "EnumerableSet: index out of bounds");
  await expectRevert(token, "tokenByIndex", [2n], "EnumerableMap: index out of bounds");
  await expectRevert(token, "burn", [2n], "ERC721: owner query for nonexistent token");

  // A burned id can be minted again, to an address that differs only in the upper 12 bytes.
  const alias = `0x${"cd".repeat(12)}${b.slice(2 + 24)}`;
  await send(token, "mint", [alias, 2n]);
  assertAddress(await call(token, "ownerOf", [2n]), alias);
  assert.equal(await call(token, "balanceOf", [b]), 1n, "alias does not share the balance");
});

test("ERC721: approval and transfer errors", async () => {
  const [token, nonReceiver] = await deployAll([["ERC721Mock", ["Approvals", "APR"]], ["CallReceiverMock"]]);
  await sendAll([
    [token, "mint", [wallet.address, 10n]],
    [token, "mint", [other.address, 11n]],
  ]);
  const b = randomAddress();
  await expectRevert(token, "approve", [wallet.address, 10n], "ERC721: approval to current owner");
  await expectRevert(token, "approve", [other.address, 10n], "ERC721: approve caller is not owner nor approved for all", { from: other });
  await expectRevert(token, "setApprovalForAll", [wallet.address, true], "ERC721: approve to caller");
  await expectRevert(token, "getApproved", [99n], "ERC721: approved query for nonexistent token");
  await expectRevert(token, "transferFrom", [wallet.address, b, 99n], "ERC721: operator query for nonexistent token");
  await expectRevert(token, "transferFrom", [other.address, b, 10n], "ERC721: transfer of token that is not own");
  await expectRevert(token, "transferFrom", [wallet.address, ZERO_ADDRESS, 10n], "ERC721: transfer to the zero address");
  await expectRevert(token, "transferFrom", [other.address, b, 11n], "ERC721: transfer caller is not owner nor approved");
  await expectRevert(token, "safeTransferFrom(address,address,uint256)", [wallet.address, nonReceiver.target, 10n], "ERC721: transfer to non ERC721Receiver implementer");

  // Single approval is cleared by a transfer.
  await send(token, "approve", [other.address, 10n]);
  assertAddress(await call(token, "getApproved", [10n]), other.address);
  await send(token, "transferFrom", [wallet.address, b, 10n], { signer: other });
  assertAddress(await call(token, "getApproved", [10n]), ZERO_ADDRESS);
  await expectRevert(token, "transferFrom", [b, wallet.address, 10n], "ERC721: transfer caller is not owner nor approved", { from: other });

  // An operator approved for all can approve others, until revoked.
  await send(token, "setApprovalForAll", [wallet.address, true], { signer: other });
  await send(token, "approve", [b, 11n]);
  assertAddress(await call(token, "getApproved", [11n]), b);
  await send(token, "setApprovalForAll", [wallet.address, false], { signer: other });
  await expectRevert(token, "approve", [randomAddress(), 11n], "ERC721: approve caller is not owner nor approved for all");
  await expectRevert(token, "transferFrom", [other.address, wallet.address, 11n], "ERC721: transfer caller is not owner nor approved");
});

test("ERC1155: batch and approval error paths", async () => {
  const [token, nonReceiver] = await deployAll([["ERC1155Mock", ["https://example.com/{id}.json"]], ["CallReceiverMock"]]);
  await send(token, "mintBatch", [wallet.address, [1n, 2n], [10n, 20n], EMPTY_BYTES]);
  const to = randomAddress();

  await expectRevert(token, "mintBatch", [wallet.address, [1n, 2n], [1n], EMPTY_BYTES], "ERC1155: ids and amounts length mismatch");
  await expectRevert(token, "mintBatch", [ZERO_ADDRESS, [1n], [1n], EMPTY_BYTES], "ERC1155: mint to the zero address");
  await expectRevert(token, "safeBatchTransferFrom", [wallet.address, to, [1n, 2n], [1n], EMPTY_BYTES], "ERC1155: ids and amounts length mismatch");
  await expectRevert(token, "safeBatchTransferFrom", [wallet.address, ZERO_ADDRESS, [1n], [1n], EMPTY_BYTES], "ERC1155: transfer to the zero address");
  await expectRevert(token, "safeTransferFrom", [wallet.address, ZERO_ADDRESS, 1n, 1n, EMPTY_BYTES], "ERC1155: transfer to the zero address");
  await expectRevert(token, "safeBatchTransferFrom", [wallet.address, to, [1n, 2n], [10n, 21n], EMPTY_BYTES], "ERC1155: insufficient balance for transfer");
  await expectRevert(token, "safeBatchTransferFrom", [wallet.address, to, [1n], [1n], EMPTY_BYTES], "ERC1155: transfer caller is not owner nor approved", {
    from: other,
  });
  await expectRevert(token, "safeTransferFrom", [wallet.address, nonReceiver.target, 1n, 1n, EMPTY_BYTES], "ERC1155: transfer to non ERC1155Receiver implementer");
  await expectRevert(token, "safeBatchTransferFrom", [wallet.address, nonReceiver.target, [1n], [1n], EMPTY_BYTES], "ERC1155: transfer to non ERC1155Receiver implementer");
  await expectRevert(token, "burn", [ZERO_ADDRESS, 1n, 1n], "ERC1155: burn from the zero address");
  await expectRevert(token, "burnBatch", [wallet.address, [1n, 2n], [10n, 21n]], "ERC1155: burn amount exceeds balance");
  await expectRevert(token, "burnBatch", [wallet.address, [1n, 2n], [1n]], "ERC1155: ids and amounts length mismatch");

  // Zero-amount transfers are allowed and emit TransferSingle.
  const zero = await send(token, "safeTransferFrom", [wallet.address, to, 1n, 0n, EMPTY_BYTES]);
  expectEvent(zero, token, "TransferSingle", [wallet.address, wallet.address, to, 1n, 0n]);

  // Revoking an operator stops it.
  await send(token, "setApprovalForAll", [other.address, true]);
  await send(token, "safeTransferFrom", [wallet.address, to, 1n, 2n, EMPTY_BYTES], { signer: other });
  await send(token, "setApprovalForAll", [other.address, false]);
  assert.equal(await call(token, "isApprovedForAll", [wallet.address, other.address]), false);
  await expectRevert(token, "safeTransferFrom", [wallet.address, to, 1n, 1n, EMPTY_BYTES], "ERC1155: caller is not owner nor approved", { from: other });
  await expectTxRevert(token, "safeTransferFrom", [wallet.address, to, 1n, 1n, EMPTY_BYTES], { signer: other, gasLimit: 300_000n });
  assert.deepEqual(await call(token, "balanceOfBatch", [[wallet.address, to], [1n, 1n]]), [8n, 2n]);
});

test("ERC20: edge cases", async () => {
  const token = await deploy("ERC20Mock", ["Edge", "EDG", wallet.address, 1000n]);
  const a = randomAddress();
  const alias = `0x${"ef".repeat(12)}${a.slice(2 + 24)}`;

  // Self-transfer and zero-value transfer.
  expectEvent(await send(token, "transfer", [wallet.address, 5n]), token, "Transfer", [wallet.address, wallet.address, 5n]);
  assert.equal(await call(token, "balanceOf", [wallet.address]), 1000n);
  expectEvent(await send(token, "transfer", [a, 0n]), token, "Transfer", [wallet.address, a, 0n]);

  // Balances of addresses that share the lower 20 bytes are independent.
  await send(token, "transfer", [a, 7n]);
  assert.equal(await call(token, "balanceOf", [a]), 7n);
  assert.equal(await call(token, "balanceOf", [alias]), 0n);

  // Approve overwrites; an unlimited allowance is still decremented (3.4 behaviour).
  await sendAll([
    [token, "approve", [other.address, 100n]],
    [token, "approve", [other.address, MAX_UINT256]],
  ]);
  await send(token, "transferFrom", [wallet.address, a, 1n], { signer: other });
  assert.equal(await call(token, "allowance", [wallet.address, other.address]), MAX_UINT256 - 1n);
  await expectRevert(token, "increaseAllowance", [other.address, 2n], "SafeMath: addition overflow");

  // Zero-address paths reachable through the mock's internal helpers.
  await expectRevert(token, "transferInternal", [ZERO_ADDRESS, a, 1n], "ERC20: transfer from the zero address");
  await expectRevert(token, "approveInternal", [ZERO_ADDRESS, a, 1n], "ERC20: approve from the zero address");
  await expectRevert(token, "burn", [ZERO_ADDRESS, 1n], "ERC20: burn from the zero address");
  await expectRevert(token, "transferFrom", [a, wallet.address, 1n], "ERC20: transfer amount exceeds allowance", { from: other });
  await expectRevert(token, "transferFrom", [wallet.address, a, 10_000n], "ERC20: transfer amount exceeds balance", { from: other });

  // Mined negative leaves balances untouched.
  await expectTxRevert(token, "transfer", [a, 10_000n], { gasLimit: 200_000n });
  assert.equal(await call(token, "balanceOf", [a]), 8n);
});

test("EnumerableSet/Map: no-op operations and lookups of missing keys", async () => {
  const [set, map] = await deployAll([["EnumerableAddressSetMock"], ["EnumerableMapMock"]]);
  const a = randomAddress();
  expectEvent(await send(set, "remove", [a]), set, "OperationResult", [false]);
  expectEvent(await send(set, "add", [a]), set, "OperationResult", [true]);
  expectEvent(await send(set, "add", [a]), set, "OperationResult", [false]);
  expectEvent(await send(set, "add", [ZERO_ADDRESS]), set, "OperationResult", [true]);
  assert.equal(await call(set, "length"), 2n);
  expectEvent(await send(set, "remove", [a]), set, "OperationResult", [true]);
  assertAddress(await call(set, "at", [0n]), ZERO_ADDRESS);
  await expectRevert(set, "at", [1n], "EnumerableSet: index out of bounds");

  await send(map, "remove", [5n]);
  assert.equal(await call(map, "length"), 0n);
  await expectRevert(map, "get", [5n], "EnumerableMap: nonexistent key");
  await expectRevert(map, "getWithMessage", [5n, "custom message"], "custom message");
  await expectRevert(map, "at", [0n], "EnumerableMap: index out of bounds");
  // A key mapped to the zero address exists.
  await send(map, "set", [5n, ZERO_ADDRESS]);
  assert.equal(await call(map, "contains", [5n]), true);
  assertAddress(await call(map, "get", [5n]), ZERO_ADDRESS);
});

test("Address: value calls, delegate calls and failure messages", async () => {
  const [impl, receiver] = await deployAll([["AddressImpl"], ["CallReceiverMock"]]);
  const fn = (name) => receiver.interface.encodeFunctionData(name, []);
  const eoa = randomAddress();

  // functionCallWithValue from the contract's balance and from msg.value.
  await sendValue(impl.target, 100n);
  const paid = await send(impl, "functionCallWithValue", [receiver.target, fn("mockFunction"), 60n]);
  expectEvent(paid, impl, "CallReturnValue", ["0x1234"]);
  expectEvent(paid, receiver, "MockFunctionCalled");
  await send(impl, "functionCallWithValue", [receiver.target, fn("mockFunction"), 15n], { value: 15n });
  assert.equal(await balanceOf(receiver.target), 75n);
  assert.equal(await balanceOf(impl.target), 40n);
  await expectRevert(impl, "functionCallWithValue", [receiver.target, fn("mockFunctionNonPayable"), 1n], "Address: low-level call with value failed");
  await expectRevert(impl, "functionCallWithValue", [eoa, fn("mockFunction"), 1n], "Address: call to non-contract");
  await expectRevert(impl, "functionCallWithValue", [receiver.target, fn("mockFunctionRevertsReason"), 1n], "CallReceiverMock: reverting");

  // functionCall failure messages.
  await expectRevert(impl, "functionCall", [receiver.target, fn("mockFunctionRevertsNoReason")], "Address: low-level call failed");
  await expectRevert(impl, "functionCall", [receiver.target, fn("mockFunctionThrows")], "Address: low-level call failed");

  // functionStaticCall to an EOA.
  await expectRevert(impl, "functionStaticCall", [eoa, fn("mockStaticFunction")], "Address: static call to non-contract");

  // functionDelegateCall writes to the caller's storage.
  assert.equal(await call(impl, "sharedAnswer"), "");
  const delegated = await send(impl, "functionDelegateCall", [receiver.target, fn("mockFunctionWritesStorage")]);
  expectEvent(delegated, impl, "CallReturnValue", ["0x1234"]);
  assert.equal(await call(impl, "sharedAnswer"), "42");
  assert.equal(await call(receiver, "sharedAnswer"), "", "target storage untouched");
  await expectRevert(impl, "functionDelegateCall", [eoa, fn("mockFunctionWritesStorage")], "Address: delegate call to non-contract");
  await expectRevert(impl, "functionDelegateCall", [receiver.target, fn("mockFunctionRevertsReason")], "CallReceiverMock: reverting");
  await expectRevert(impl, "functionDelegateCall", [receiver.target, fn("mockFunctionRevertsNoReason")], "Address: low-level delegate call failed");
});

test("Create2: failure modes", async () => {
  const create2 = await deploy("Create2Impl");
  const salt = qc.id("create2-failures");
  await expectRevert(create2, "deploy", [0n, salt, EMPTY_BYTES], "Create2: bytecode length is zero");
  // Init code that executes INVALID (0xfe) fails the deployment.
  await expectRevert(create2, "deploy", [0n, salt, "0xfe"], "Create2: Failed on deploy");
  // Value into a non-payable constructor fails the deployment.
  await sendValue(create2.target, 10n);
  const nonPayable = artifact("CallReceiverMock").bytecode;
  await expectRevert(create2, "deploy", [1n, salt, nonPayable], "Create2: Failed on deploy");
  await expectRevert(create2, "deploy", [11n, salt, nonPayable], "Create2: insufficient balance");
  // Positive: the same code deploys with no value at the predicted address.
  const predicted = await call(create2, "computeAddress", [salt, qc.keccak256(nonPayable)]);
  await send(create2, "deploy", [0n, salt, nonPayable], { gasLimit: 3_000_000n });
  const { provider } = await getContext();
  assert.ok((await provider.getCode(predicted)).length > 2);
  assert.equal(await balanceOf(create2.target), 10n);
});
