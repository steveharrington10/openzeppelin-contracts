// Detailed positive and negative tests for TimelockController: batches,
// predecessors, value, cancellation, delay updates through the timelock and
// the open executor role. All operations are scheduled together so the suite
// waits for the minimum delay only once.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  deploy,
  deployAll,
  send,
  sendAll,
  call,
  expectRevert,
  expectTxRevert,
  expectEvent,
  parseEvents,
  balanceOf,
  newFundedWallets,
  randomAddress,
  waitForTimestamp,
  ZERO_ADDRESS,
  ZERO_BYTES32,
  EMPTY_BYTES,
} = require("./helpers");

const MIN_DELAY = 20n;
const NEW_DELAY = 25n;
const PERMISSION = "TimelockController: sender requires permission";
const NOT_READY = "TimelockController: operation is not ready";

let wallet, executor, stranger;
let timelock, openTimelock, target, ops;

before(async () => {
  ({ wallet } = await getContext());
  [executor, stranger] = await newFundedWallets(2);
  [timelock, openTimelock, target] = await deployAll([
    ["TimelockController", [MIN_DELAY, [wallet.address], [executor.address]]],
    ["TimelockController", [MIN_DELAY, [wallet.address], [ZERO_ADDRESS]]],
    ["CallReceiverMock"],
  ]);
  const fn = (name) => target.interface.encodeFunctionData(name, []);
  const salt = (label) => qc.id(label);

  // Batch A: two calls, the second sends 30 wei.
  const A = { targets: [target.target, target.target], values: [0n, 30n], datas: [fn("mockFunction"), fn("mockFunction")], predecessor: ZERO_BYTES32, salt: salt("A") };
  A.args = [A.targets, A.values, A.datas, A.predecessor, A.salt];
  A.id = await call(timelock, "hashOperationBatch", A.args);
  const single = (data, predecessor, label, value = 0n, to = target.target) => {
    const op = { args: [to, value, data, predecessor, salt(label)] };
    return op;
  };
  const B = single(fn("mockFunction"), A.id, "B"); // depends on A
  const C = single(timelock.interface.encodeFunctionData("updateDelay", [NEW_DELAY]), ZERO_BYTES32, "C", 0n, timelock.target);
  const D = single(fn("mockFunctionRevertsReason"), ZERO_BYTES32, "D");
  const E = single(fn("mockFunction"), ZERO_BYTES32, "E", 50n);
  const F = single(fn("mockFunction"), ZERO_BYTES32, "F");
  const O = single(fn("mockFunctionNonPayable"), ZERO_BYTES32, "O");
  for (const op of [B, C, D, E, F]) op.id = await call(timelock, "hashOperation", op.args);
  O.id = await call(openTimelock, "hashOperation", O.args);
  ops = { A, B, C, D, E, F, O };

  const receipts = await sendAll([
    [timelock, "scheduleBatch", [...A.args, MIN_DELAY]],
    [timelock, "schedule", [...B.args, MIN_DELAY]],
    [timelock, "schedule", [...C.args, MIN_DELAY]],
    [timelock, "schedule", [...D.args, MIN_DELAY]],
    [timelock, "schedule", [...E.args, MIN_DELAY]],
    [timelock, "schedule", [...F.args, MIN_DELAY]],
    [openTimelock, "schedule", [...O.args, MIN_DELAY]],
  ]);
  ops.scheduleBatchReceipt = receipts[0];
});

test("construction: roles, delay and events", async () => {
  const ADMIN = await call(timelock, "TIMELOCK_ADMIN_ROLE");
  const PROPOSER = await call(timelock, "PROPOSER_ROLE");
  const EXECUTOR = await call(timelock, "EXECUTOR_ROLE");
  assert.equal(await call(timelock, "getMinDelay"), MIN_DELAY);
  assert.equal(await call(timelock, "hasRole", [ADMIN, timelock.target]), true, "timelock administers itself");
  assert.equal(await call(timelock, "hasRole", [ADMIN, wallet.address]), true, "deployer is admin");
  assert.equal(await call(timelock, "hasRole", [PROPOSER, wallet.address]), true);
  assert.equal(await call(timelock, "hasRole", [EXECUTOR, executor.address]), true);
  assert.equal(await call(timelock, "hasRole", [PROPOSER, executor.address]), false);
  assert.equal(await call(timelock, "hasRole", [EXECUTOR, wallet.address]), false);
  assert.equal(await call(timelock, "getRoleAdmin", [PROPOSER]), ADMIN);
  assert.equal(await call(openTimelock, "hasRole", [EXECUTOR, ZERO_ADDRESS]), true);
});

test("scheduleBatch emits one CallScheduled per call with its index", async () => {
  const { A } = ops;
  const events = parseEvents(ops.scheduleBatchReceipt, timelock, "CallScheduled");
  assert.equal(events.length, 2);
  events.forEach((event, i) => {
    assert.equal(event.args[0], A.id);
    assert.equal(event.args[1], BigInt(i));
    assert.equal(String(event.args[2]).toLowerCase(), target.target.toLowerCase());
    assert.equal(event.args[3], A.values[i]);
    assert.equal(event.args[6], MIN_DELAY);
  });
  assert.equal(await call(timelock, "isOperationPending", [A.id]), true);
  assert.equal(await call(timelock, "isOperationReady", [A.id]), false);
  assert.ok((await call(timelock, "getTimestamp", [A.id])) > 1n);
});

test("negative checks before the delay elapses", async () => {
  const { A, B, E, F } = ops;
  // Length mismatches, for scheduling and execution.
  await expectRevert(timelock, "scheduleBatch", [A.targets, [0n], A.datas, ZERO_BYTES32, qc.id("x"), MIN_DELAY], "TimelockController: length mismatch");
  await expectRevert(timelock, "scheduleBatch", [A.targets, A.values, [A.datas[0]], ZERO_BYTES32, qc.id("x"), MIN_DELAY], "TimelockController: length mismatch");
  await expectRevert(timelock, "executeBatch", [A.targets, [0n], A.datas, ZERO_BYTES32, A.salt], "TimelockController: length mismatch", { from: executor });
  await expectRevert(timelock, "executeBatch", [A.targets, A.values, [A.datas[0]], ZERO_BYTES32, A.salt], "TimelockController: length mismatch", { from: executor });

  // Delay and duplicates.
  await expectRevert(timelock, "schedule", [...B.args.slice(0, 4), qc.id("new"), MIN_DELAY - 1n], "TimelockController: insufficient delay");
  await expectRevert(timelock, "schedule", [...E.args, MIN_DELAY], "TimelockController: operation already scheduled");
  await expectRevert(timelock, "scheduleBatch", [...A.args, MIN_DELAY], "TimelockController: operation already scheduled");

  // Roles.
  await expectRevert(timelock, "schedule", [...B.args.slice(0, 4), qc.id("new"), MIN_DELAY], PERMISSION, { from: executor });
  await expectRevert(timelock, "scheduleBatch", [...A.args.slice(0, 4), qc.id("new"), MIN_DELAY], PERMISSION, { from: stranger });
  await expectRevert(timelock, "cancel", [F.id], PERMISSION, { from: executor });
  await expectRevert(timelock, "execute", E.args, PERMISSION, { from: wallet, value: 50n });
  await expectRevert(timelock, "execute", E.args, PERMISSION, { from: stranger, value: 50n });
  await expectRevert(timelock, "grantRole", [await call(timelock, "PROPOSER_ROLE"), stranger.address], "AccessControl: sender must be an admin to grant", {
    from: executor,
  });

  // Not ready yet.
  await expectRevert(timelock, "executeBatch", A.args, NOT_READY, { from: executor, value: 30n });
  await expectRevert(timelock, "execute", E.args, NOT_READY, { from: executor, value: 50n });
  await expectRevert(timelock, "updateDelay", [1n], "TimelockController: caller must be timelock");

  // Unknown operations.
  const unknown = qc.id("unknown");
  assert.equal(await call(timelock, "isOperation", [unknown]), false);
  assert.equal(await call(timelock, "getTimestamp", [unknown]), 0n);
  await expectRevert(timelock, "cancel", [unknown], "TimelockController: operation cannot be cancelled");
});

test("cancel removes a pending operation, which can then be rescheduled", async () => {
  const { F } = ops;
  const receipt = await send(timelock, "cancel", [F.id]);
  expectEvent(receipt, timelock, "Cancelled", [F.id]);
  assert.equal(await call(timelock, "isOperation", [F.id]), false);
  assert.equal(await call(timelock, "getTimestamp", [F.id]), 0n);
  await expectRevert(timelock, "cancel", [F.id], "TimelockController: operation cannot be cancelled");
  await expectRevert(timelock, "execute", F.args, NOT_READY, { from: executor });
  await send(timelock, "schedule", [...F.args, MIN_DELAY]);
  assert.equal(await call(timelock, "isOperationPending", [F.id]), true);
});

test("after the delay: dependencies, value and failing calls", async () => {
  const { A, B, D, E, F } = ops;
  const ready = [A, B, D, E].map((op) => call(timelock, "getTimestamp", [op.id]));
  const latest = (await Promise.all(ready)).reduce((a, b) => (a > b ? a : b));
  await waitForTimestamp(latest);
  assert.equal(await call(timelock, "isOperationReady", [A.id]), true);

  // B depends on A, which has not run yet.
  await expectRevert(timelock, "execute", B.args, "TimelockController: missing dependency", { from: executor });
  // Wrong salt identifies a different (unscheduled) operation.
  await expectRevert(timelock, "executeBatch", [...A.args.slice(0, 4), qc.id("wrong")], NOT_READY, { from: executor, value: 30n });
  // The timelock holds no coin, so the batch needs msg.value for its 30 wei.
  await expectRevert(timelock, "executeBatch", A.args, "TimelockController: underlying transaction reverted", { from: executor });
  await expectTxRevert(timelock, "executeBatch", A.args, { signer: executor, gasLimit: 600_000n });
  assert.equal(await call(timelock, "isOperationReady", [A.id]), true, "a reverted execution leaves the operation ready");

  const before = await balanceOf(target.target);
  const batch = await send(timelock, "executeBatch", A.args, { signer: executor, value: 30n });
  const executed = parseEvents(batch, timelock, "CallExecuted");
  assert.deepEqual(executed.map((e) => e.args[1]), [0n, 1n]);
  assert.equal(parseEvents(batch, target, "MockFunctionCalled").length, 2);
  assert.equal(await balanceOf(target.target), before + 30n);
  assert.equal(await call(timelock, "isOperationDone", [A.id]), true);
  assert.equal(await call(timelock, "getTimestamp", [A.id]), 1n, "done operations store timestamp 1");

  // Now B's dependency is met.
  expectEvent(await send(timelock, "execute", B.args, { signer: executor }), timelock, "CallExecuted", [B.id, 0n]);

  // Done operations cannot be executed, cancelled or rescheduled.
  await expectRevert(timelock, "executeBatch", A.args, NOT_READY, { from: executor, value: 30n });
  await expectRevert(timelock, "cancel", [A.id], "TimelockController: operation cannot be cancelled");
  await expectRevert(timelock, "scheduleBatch", [...A.args, MIN_DELAY], "TimelockController: operation already scheduled");

  // A reverting target call fails the execution and keeps the operation pending.
  await expectRevert(timelock, "execute", D.args, "TimelockController: underlying transaction reverted", { from: executor });
  await expectTxRevert(timelock, "execute", D.args, { signer: executor, gasLimit: 400_000n });
  assert.equal(await call(timelock, "isOperationPending", [D.id]), true);
  await send(timelock, "cancel", [D.id]);

  // Value forwarded by execute.
  await send(timelock, "execute", E.args, { signer: executor, value: 50n });
  assert.equal(await balanceOf(target.target), before + 80n);
  assert.equal(await balanceOf(timelock.target), 0n);

  // F was rescheduled later and is not ready yet (or just became ready).
  if (!(await call(timelock, "isOperationReady", [F.id]))) {
    await expectRevert(timelock, "execute", F.args, NOT_READY, { from: executor });
  }
});

test("updateDelay through a scheduled self-call", async () => {
  const { C } = ops;
  const receipt = await send(timelock, "execute", C.args, { signer: executor });
  expectEvent(receipt, timelock, "MinDelayChange", [MIN_DELAY, NEW_DELAY]);
  assert.equal(await call(timelock, "getMinDelay"), NEW_DELAY);
  await expectRevert(timelock, "schedule", [randomAddress(), 0n, EMPTY_BYTES, ZERO_BYTES32, qc.id("late"), MIN_DELAY], "TimelockController: insufficient delay");
  await expectRevert(timelock, "updateDelay", [0n], "TimelockController: caller must be timelock");
  // Delay 25 is accepted.
  await send(timelock, "schedule", [randomAddress(), 0n, EMPTY_BYTES, ZERO_BYTES32, qc.id("late"), NEW_DELAY]);
});

test("open executor role: anyone can execute a ready operation, only proposers schedule", async () => {
  const { O } = ops;
  await waitForTimestamp(await call(openTimelock, "getTimestamp", [O.id]));
  await expectRevert(openTimelock, "schedule", [...O.args.slice(0, 4), qc.id("o2"), MIN_DELAY], PERMISSION, { from: stranger });
  // Different data is a different (unscheduled) operation.
  const otherData = target.interface.encodeFunctionData("mockFunction", []);
  await expectRevert(openTimelock, "execute", [O.args[0], 0n, otherData, ZERO_BYTES32, O.args[4]], NOT_READY, { from: stranger });
  const receipt = await send(openTimelock, "execute", O.args, { signer: stranger });
  expectEvent(receipt, openTimelock, "CallExecuted", [O.id, 0n]);
  expectEvent(receipt, target, "MockFunctionCalled");
});
