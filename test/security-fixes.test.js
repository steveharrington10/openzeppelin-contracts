// Regression tests for upstream OpenZeppelin security advisories that
// affected 3.4.1-solc-0.7 and were backported to this port:
//
//   GHSA-fg47-3c2x-m2wr (critical) TimelockController executor takeover      -> fixed in 3.4.2-solc-0.7
//   GHSA-7grf-83vw-6f5x (medium)   ERC165Checker unbounded gas (return bomb)  -> fixed in 4.7.2
//   GHSA-mx2q-35m2-x2rh (low)      TransparentUpgradeableProxy selector clash -> fixed in 4.8.3
//   GHSA-9c22-pwxw-p6hx (low)      Initializable reentrancy                   -> fixed in 4.4.1
//
// The Initializable tests live in proxy.test.js ("Initializable").
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  deploy,
  deployAll,
  send,
  sendRaw,
  callRaw,
  estimateGas,
  call,
  expectRevert,
  errorText,
  expectEvent,
  newFundedWallets,
  randomAddress,
  ZERO_BYTES32,
  EMPTY_BYTES,
} = require("./helpers");

let wallet, executor;
before(async () => {
  ({ wallet } = await getContext());
  [executor] = await newFundedWallets(1);
});

test("GHSA-fg47: an executor cannot run an unscheduled batch that schedules itself", async () => {
  const MIN_DELAY = 3600n;
  const timelock = await deploy("TimelockController", [MIN_DELAY, [wallet.address], [executor.address]]);
  const attacker = await deploy("TimelockReentrantMock", [timelock.target]);
  const PROPOSER_ROLE = await call(timelock, "PROPOSER_ROLE");

  const targets = [timelock.target, timelock.target, attacker.target];
  const values = [0n, 0n, 0n];
  const datas = [
    timelock.interface.encodeFunctionData("updateDelay", [0n]),
    timelock.interface.encodeFunctionData("grantRole", [PROPOSER_ROLE, attacker.target]),
    attacker.interface.encodeFunctionData("reenter", []),
  ];
  const salt = qc.id("takeover");
  await send(attacker, "setBatch", [targets, values, datas, salt]);

  await expectRevert(
    timelock,
    "executeBatch",
    [targets, values, datas, ZERO_BYTES32, salt],
    "TimelockController: operation is not ready",
    { from: executor }
  );
  // The single-call path has the same check.
  await expectRevert(
    timelock,
    "execute",
    [timelock.target, 0n, datas[0], ZERO_BYTES32, salt],
    "TimelockController: operation is not ready",
    { from: executor }
  );
  assert.equal(await call(timelock, "getMinDelay"), MIN_DELAY);
  assert.equal(await call(timelock, "hasRole", [PROPOSER_ROLE, attacker.target]), false);
});

test("GHSA-7grf: ERC165Checker gas is bounded when the target returns a huge payload", async () => {
  const [checker, bomb] = await deployAll([["ERC165CheckerMock"], ["ERC165ReturnBombMock"]]);
  const DUMMY_ID = "0xdeadbeef";

  assert.equal(await call(checker, "supportsERC165", [bomb.target]), true);
  assert.equal(await call(checker, "supportsInterface", [bomb.target, DUMMY_ID]), false);

  // Each query forwards at most 30k gas and copies at most 32 bytes back,
  // so three queries cost about 3 * 30k plus the base transaction cost.
  const single = await estimateGas(checker, "supportsInterface", [bomb.target, DUMMY_ID]);
  assert.ok(single < 120_000n, `supportsInterface used ${single} gas`);
  const ids = ["0x00000001", "0x00000002", "0x00000003", "0x00000004", "0x00000005"];
  const batch = await estimateGas(checker, "getSupportedInterfaces", [bomb.target, ids]);
  assert.ok(batch < 250_000n, `getSupportedInterfaces used ${batch} gas`);
});

test("GHSA-mx2q: non-admin calls whose selector clashes with an admin function are delegated", async () => {
  const implementation = await deploy("FallbackReceiverMock");
  const proxyAdmin = randomAddress();
  const proxy = await deploy("TransparentUpgradeableProxy", [implementation.target, proxyAdmin, EMPTY_BYTES]);

  // Selectors of the proxy's admin functions, followed by calldata that does
  // not ABI-decode as their arguments (missing or truncated).
  const clashing = [
    qc.id("upgradeTo(address)").slice(0, 10),
    qc.id("changeAdmin(address)").slice(0, 10),
    `${qc.id("upgradeToAndCall(address,bytes)").slice(0, 10)}1234`,
    qc.id("admin()").slice(0, 10),
    qc.id("implementation()").slice(0, 10),
  ];
  for (const data of clashing) {
    let error;
    try {
      await callRaw(proxy.target, data);
    } catch (caught) {
      error = caught;
    }
    assert.ok(!error, `call with selector ${data.slice(0, 10)} must reach the implementation: ${error && errorText(error)}`);
  }

  const receipt = await sendRaw(proxy.target, clashing[0]);
  const proxied = new qc.Contract(proxy.target, implementation.interface, wallet);
  const event = expectEvent(receipt, proxied, "FallbackCalled");
  assert.equal(String(event.args[0]).toLowerCase(), clashing[0]);
});
