// Ownable, AccessControl (enumerable members) and TimelockController.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  deploy,
  send,
  sendAll,
  call,
  expectRevert,
  expectEvent,
  assertAddress,
  newFundedWallets,
  randomAddress,
  waitForTimestamp,
  ZERO_ADDRESS,
  ZERO_BYTES32,
} = require("./helpers");

let wallet, other, third;
before(async () => {
  ({ wallet } = await getContext());
  [other, third] = await newFundedWallets(2);
});

test("Ownable", async () => {
  const ownable = await deploy("OwnableMock");
  assertAddress(await call(ownable, "owner"), wallet.address);
  await expectRevert(ownable, "transferOwnership", [other.address], "Ownable: caller is not the owner", { from: other });
  await expectRevert(ownable, "transferOwnership", [ZERO_ADDRESS], "Ownable: new owner is the zero address");

  const receipt = await send(ownable, "transferOwnership", [other.address]);
  expectEvent(receipt, ownable, "OwnershipTransferred", [wallet.address, other.address]);
  assertAddress(await call(ownable, "owner"), other.address);
  await expectRevert(ownable, "renounceOwnership", [], "Ownable: caller is not the owner");

  await send(ownable, "renounceOwnership", [], { signer: other });
  assertAddress(await call(ownable, "owner"), ZERO_ADDRESS);
});

test("AccessControl", async () => {
  const accessControl = await deploy("AccessControlMock");
  const DEFAULT_ADMIN_ROLE = ZERO_BYTES32;
  const ROLE = qc.id("ROLE");
  const OTHER_ROLE = qc.id("OTHER_ROLE");
  const memberA = randomAddress();

  assert.equal(await call(accessControl, "hasRole", [DEFAULT_ADMIN_ROLE, wallet.address]), true);
  await expectRevert(
    accessControl,
    "grantRole",
    [ROLE, memberA],
    "AccessControl: sender must be an admin to grant",
    { from: other }
  );

  const [granted] = await sendAll([
    [accessControl, "grantRole", [ROLE, memberA]],
    [accessControl, "grantRole", [ROLE, other.address]],
  ]);
  expectEvent(granted, accessControl, "RoleGranted", [ROLE, memberA, wallet.address]);
  assert.equal(await call(accessControl, "hasRole", [ROLE, memberA]), true);
  assert.equal(await call(accessControl, "getRoleMemberCount", [ROLE]), 2n);
  const members = [await call(accessControl, "getRoleMember", [ROLE, 0n]), await call(accessControl, "getRoleMember", [ROLE, 1n])];
  assert.deepEqual(
    members.map((m) => String(m).toLowerCase()).sort(),
    [memberA, other.address].map((m) => m.toLowerCase()).sort(),
    "role members must be full 32-byte addresses"
  );

  await expectRevert(
    accessControl,
    "renounceRole",
    [ROLE, memberA],
    "AccessControl: can only renounce roles for self",
    { from: other }
  );
  await expectRevert(
    accessControl,
    "revokeRole",
    [ROLE, memberA],
    "AccessControl: sender must be an admin to revoke",
    { from: other }
  );

  // Custom admin role: OTHER_ROLE administers ROLE.
  await sendAll([
    [accessControl, "setRoleAdmin", [ROLE, OTHER_ROLE]],
    [accessControl, "grantRole", [OTHER_ROLE, third.address]],
  ]);
  assert.equal(await call(accessControl, "getRoleAdmin", [ROLE]), OTHER_ROLE);
  await expectRevert(accessControl, "revokeRole", [ROLE, memberA], "AccessControl: sender must be an admin to revoke");

  const revoked = await send(accessControl, "revokeRole", [ROLE, memberA], { signer: third });
  expectEvent(revoked, accessControl, "RoleRevoked", [ROLE, memberA, third.address]);
  await send(accessControl, "renounceRole", [ROLE, other.address], { signer: other });
  assert.equal(await call(accessControl, "getRoleMemberCount", [ROLE]), 0n);
});

test("TimelockController", async () => {
  const MIN_DELAY = 20n;
  const timelock = await deploy("TimelockController", [MIN_DELAY, [wallet.address], [other.address]]);
  const target = await deploy("CallReceiverMock");
  const data = target.interface.encodeFunctionData("mockFunction", []);
  const salt = qc.id("salt");
  const args = [target.target, 0n, data, ZERO_BYTES32, salt];

  assert.equal(await call(timelock, "getMinDelay"), MIN_DELAY);
  assert.equal(await call(timelock, "hasRole", [await call(timelock, "PROPOSER_ROLE"), wallet.address]), true);
  assert.equal(await call(timelock, "hasRole", [await call(timelock, "EXECUTOR_ROLE"), other.address]), true);

  await expectRevert(timelock, "schedule", [...args, MIN_DELAY - 1n], "TimelockController: insufficient delay");
  await expectRevert(timelock, "schedule", [...args, MIN_DELAY], "TimelockController: sender requires permission", {
    from: other,
  });

  const id = await call(timelock, "hashOperation", args);
  const receipt = await send(timelock, "schedule", [...args, MIN_DELAY]);
  expectEvent(receipt, timelock, "CallScheduled", [id, 0n, target.target, 0n]);
  assert.equal(await call(timelock, "isOperationPending", [id]), true);
  await expectRevert(timelock, "schedule", [...args, MIN_DELAY], "TimelockController: operation already scheduled");
  await expectRevert(timelock, "execute", args, "TimelockController: operation is not ready", { from: other });
  await expectRevert(timelock, "execute", args, "TimelockController: sender requires permission");

  await waitForTimestamp(await call(timelock, "getTimestamp", [id]));
  assert.equal(await call(timelock, "isOperationReady", [id]), true);
  const executed = await send(timelock, "execute", args, { signer: other });
  expectEvent(executed, timelock, "CallExecuted", [id, 0n, target.target, 0n]);
  expectEvent(executed, target, "MockFunctionCalled");
  assert.equal(await call(timelock, "isOperationDone", [id]), true);

  // updateDelay can only be called by the timelock itself.
  await expectRevert(timelock, "updateDelay", [1n], "TimelockController: caller must be timelock");

  // Cancel a pending operation.
  const salt2 = qc.id("salt2");
  const args2 = [target.target, 0n, data, ZERO_BYTES32, salt2];
  const id2 = await call(timelock, "hashOperation", args2);
  await send(timelock, "schedule", [...args2, MIN_DELAY]);
  expectEvent(await send(timelock, "cancel", [id2]), timelock, "Cancelled", [id2]);
  assert.equal(await call(timelock, "isOperation", [id2]), false);
});
