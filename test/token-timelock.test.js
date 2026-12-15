// TokenTimelock: one token, one beneficiary, one release time.
//
// Several timelocks share a single release time so the suite waits for the
// chain only once: tests before "release time reached" run while the lock is
// still closed, tests after it run once it is open. node:test runs top-level
// tests in file order.
const { test, before } = require("node:test");
const {
  assert,
  getContext,
  deploy,
  deployAll,
  send,
  sendAll,
  call,
  expectRevert,
  expectDeployRevert,
  errorText,
  assertAddress,
  newFundedWallets,
  randomAddress,
  latestTimestamp,
  waitForTimestamp,
  ZERO_ADDRESS,
} = require("./helpers");

// Long enough to cover deployment and funding before the lock opens.
const LOCK_SECONDS = 90n;

let wallet, other;
let token, otherToken;
let releaseTime, beneficiary;
let funded, empty, zeroBeneficiary, zeroToken;

before(async () => {
  ({ wallet } = await getContext());
  [other] = await newFundedWallets(1);
  [token, otherToken] = await deployAll([
    ["ERC20Mock", ["Lock", "LCK", wallet.address, 1000n]],
    ["ERC20Mock", ["Other", "OTH", wallet.address, 1000n]],
  ]);
  beneficiary = randomAddress();
  releaseTime = (await latestTimestamp()) + LOCK_SECONDS;
  [funded, empty, zeroBeneficiary, zeroToken] = await deployAll([
    ["TokenTimelock", [token.target, beneficiary, releaseTime]],
    ["TokenTimelock", [token.target, beneficiary, releaseTime]],
    ["TokenTimelock", [token.target, ZERO_ADDRESS, releaseTime]],
    ["TokenTimelock", [ZERO_ADDRESS, beneficiary, releaseTime]],
  ]);
  await sendAll([
    [token, "transfer", [funded.target, 400n]],
    [token, "transfer", [zeroBeneficiary.target, 100n]],
  ]);
});

// ---- Constructor ----

test("constructor stores token, 32-byte beneficiary and release time", async () => {
  assertAddress(await call(funded, "token"), token.target);
  assertAddress(await call(funded, "beneficiary"), beneficiary);
  assert.equal(await call(funded, "releaseTime"), releaseTime);
});

test("constructor rejects a release time in the past", async () => {
  const now = await latestTimestamp();
  await expectDeployRevert(
    "TokenTimelock",
    [token.target, beneficiary, now - 1n],
    "TokenTimelock: release time is before current time"
  );
});

test("constructor rejects a release time equal to the current block time", async () => {
  // The check is strict (releaseTime > block.timestamp). The latest block's
  // timestamp can only be <= the timestamp the call executes at.
  const now = await latestTimestamp();
  await expectDeployRevert(
    "TokenTimelock",
    [token.target, beneficiary, now],
    "TokenTimelock: release time is before current time"
  );
});

test("constructor accepts a zero beneficiary and a zero token (no validation upstream)", async () => {
  // Documents current behavior: these deploy, but can never release (see below).
  assertAddress(await call(zeroBeneficiary, "beneficiary"), ZERO_ADDRESS);
  assertAddress(await call(zeroToken, "token"), ZERO_ADDRESS);
});

// ---- Before the release time ----

test("release before the release time reverts, even when funded", async () => {
  await expectRevert(funded, "release", [], "TokenTimelock: current time is before release time");
  await expectRevert(funded, "release", [], "TokenTimelock: current time is before release time", { from: other });
  await expectRevert(empty, "release", [], "TokenTimelock: current time is before release time");
});

test("the timelock rejects native coin", async () => {
  const { provider } = await getContext();
  let error;
  try {
    await provider.call({ from: wallet.address, to: funded.target, value: 1n, data: "0x" });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "sending native coin to the timelock must revert (no receive/fallback)");
  assert.match(errorText(error), /revert/i);
});

// ---- After the release time ----

test("release time reached", async () => {
  await waitForTimestamp(releaseTime);
  assert.ok((await latestTimestamp()) >= releaseTime);
});

test("anyone can release; tokens go to the beneficiary", async () => {
  await send(funded, "release", [], { signer: other });
  assert.equal(await call(token, "balanceOf", [beneficiary]), 400n);
  assert.equal(await call(token, "balanceOf", [funded.target]), 0n);
  assert.equal(await call(token, "balanceOf", [other.address]), 0n);
});

test("release with nothing left reverts", async () => {
  await expectRevert(funded, "release", [], "TokenTimelock: no tokens to release");
});

test("release of a timelock that was never funded reverts", async () => {
  await expectRevert(empty, "release", [], "TokenTimelock: no tokens to release");
});

test("tokens sent after a release can be released again", async () => {
  await send(token, "transfer", [funded.target, 50n]);
  await send(funded, "release");
  assert.equal(await call(token, "balanceOf", [beneficiary]), 450n);
  assert.equal(await call(token, "balanceOf", [funded.target]), 0n);
});

test("other tokens sent to the timelock are not released (stuck)", async () => {
  await send(otherToken, "transfer", [funded.target, 30n]);
  await expectRevert(funded, "release", [], "TokenTimelock: no tokens to release");
  assert.equal(await call(otherToken, "balanceOf", [funded.target]), 30n);
  assert.equal(await call(otherToken, "balanceOf", [beneficiary]), 0n);
});

test("a zero beneficiary locks the tokens forever", async () => {
  await expectRevert(zeroBeneficiary, "release", [], "ERC20: transfer to the zero address");
  assert.equal(await call(token, "balanceOf", [zeroBeneficiary.target]), 100n);
});

test("a zero token makes release revert", async () => {
  // balanceOf on an address with no code reverts (high-level call extcodesize check).
  await expectRevert(zeroToken, "release");
});

test("a timelock deployed after the release time window still enforces its own time", async () => {
  const lateRelease = (await latestTimestamp()) + LOCK_SECONDS;
  const late = await deploy("TokenTimelock", [token.target, beneficiary, lateRelease]);
  await send(token, "transfer", [late.target, 10n]);
  await expectRevert(late, "release", [], "TokenTimelock: current time is before release time");
});
