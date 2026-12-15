// Math, SafeMath, SignedSafeMath, SafeCast, Strings, Arrays and Counters.
// Pure functions are exercised with eth_call against one deployment each.
const { test, before } = require("node:test");
const { assert, deployAll, send, call, expectRevert, MAX_UINT256 } = require("./helpers");

const MAX_INT256 = 2n ** 255n - 1n;
const MIN_INT256 = -(2n ** 255n);

let math, safeMath, signedSafeMath, safeCast, strings, arrays, counters;
before(async () => {
  [math, safeMath, signedSafeMath, safeCast, strings, arrays, counters] = await deployAll([
    ["MathMock"],
    ["SafeMathMock"],
    ["SignedSafeMathMock"],
    ["SafeCastMock"],
    ["StringsMock"],
    ["ArraysImpl", [[1n, 2n, 3n, 4n, 5n, 8n, 9n, 10n]]],
    ["CountersImpl"],
  ]);
});

test("Math: max, min, average", async () => {
  assert.equal(await call(math, "max", [5678n, 1234n]), 5678n);
  assert.equal(await call(math, "max", [1234n, 5678n]), 5678n);
  assert.equal(await call(math, "min", [5678n, 1234n]), 1234n);
  assert.equal(await call(math, "average", [57417n, 95431n]), 76424n);
  assert.equal(await call(math, "average", [42304n, 84346n]), 63325n);
  assert.equal(await call(math, "average", [57417n, 84346n]), 70881n);
  assert.equal(await call(math, "average", [MAX_UINT256, MAX_UINT256]), MAX_UINT256);
});

test("SafeMath: checked operations", async () => {
  assert.equal(await call(safeMath, "doAdd", [5678n, 1234n]), 6912n);
  await expectRevert(safeMath, "doAdd", [MAX_UINT256, 1n], "SafeMath: addition overflow");
  assert.equal(await call(safeMath, "doSub", [5678n, 1234n]), 4444n);
  await expectRevert(safeMath, "doSub", [1234n, 5678n], "SafeMath: subtraction overflow");
  assert.equal(await call(safeMath, "doMul", [1234n, 5678n]), 7006652n);
  assert.equal(await call(safeMath, "doMul", [0n, MAX_UINT256]), 0n);
  await expectRevert(safeMath, "doMul", [MAX_UINT256, 2n], "SafeMath: multiplication overflow");
  assert.equal(await call(safeMath, "doDiv", [5678n, 5678n]), 1n);
  await expectRevert(safeMath, "doDiv", [5678n, 0n], "SafeMath: division by zero");
  assert.equal(await call(safeMath, "doMod", [17n, 5n]), 2n);
  await expectRevert(safeMath, "doMod", [5678n, 0n], "SafeMath: modulo by zero");
  await expectRevert(safeMath, "subWithMessage", [0n, 1n, "MyErrorMessage"], "MyErrorMessage");
});

test("SafeMath: try operations", async () => {
  assert.deepEqual(await call(safeMath, "tryAdd", [1n, 2n]), [true, 3n]);
  assert.deepEqual(await call(safeMath, "tryAdd", [MAX_UINT256, 1n]), [false, 0n]);
  assert.deepEqual(await call(safeMath, "trySub", [1n, 2n]), [false, 0n]);
  assert.deepEqual(await call(safeMath, "tryMul", [MAX_UINT256, 2n]), [false, 0n]);
  assert.deepEqual(await call(safeMath, "tryDiv", [7n, 0n]), [false, 0n]);
  assert.deepEqual(await call(safeMath, "tryMod", [7n, 3n]), [true, 1n]);
});

test("SafeMath: no memory leaks", async () => {
  for (const fn of ["addMemoryCheck", "subMemoryCheck", "mulMemoryCheck", "divMemoryCheck", "modMemoryCheck"]) {
    assert.equal(await call(safeMath, fn), 0n, fn);
  }
});

test("SignedSafeMath", async () => {
  assert.equal(await call(signedSafeMath, "add", [-5678n, 1234n]), -4444n);
  await expectRevert(signedSafeMath, "add", [MAX_INT256, 1n], "SignedSafeMath: addition overflow");
  assert.equal(await call(signedSafeMath, "sub", [1234n, 5678n]), -4444n);
  await expectRevert(signedSafeMath, "sub", [MIN_INT256, 1n], "SignedSafeMath: subtraction overflow");
  assert.equal(await call(signedSafeMath, "mul", [-5678n, 1234n]), -7006652n);
  await expectRevert(signedSafeMath, "mul", [MIN_INT256, -1n], "SignedSafeMath: multiplication overflow");
  assert.equal(await call(signedSafeMath, "div", [-5678n, 1234n]), -4n);
  await expectRevert(signedSafeMath, "div", [1n, 0n], "SignedSafeMath: division by zero");
  await expectRevert(signedSafeMath, "div", [MIN_INT256, -1n], "SignedSafeMath: division overflow");
});

test("SafeCast", async () => {
  for (const bits of [8, 16, 32, 64, 128]) {
    const max = 2n ** BigInt(bits) - 1n;
    assert.equal(BigInt(await call(safeCast, `toUint${bits}`, [max])), max);
    await expectRevert(safeCast, `toUint${bits}`, [max + 1n], `SafeCast: value doesn't fit in ${bits} bits`);
  }
  for (const bits of [8, 16, 32, 64, 128]) {
    const min = -(2n ** BigInt(bits - 1));
    const max = 2n ** BigInt(bits - 1) - 1n;
    assert.equal(BigInt(await call(safeCast, `toInt${bits}`, [min])), min);
    assert.equal(BigInt(await call(safeCast, `toInt${bits}`, [max])), max);
    await expectRevert(safeCast, `toInt${bits}`, [max + 1n], `SafeCast: value doesn't fit in ${bits} bits`);
  }
  assert.equal(await call(safeCast, "toUint256", [5n]), 5n);
  await expectRevert(safeCast, "toUint256", [-1n], "SafeCast: value must be positive");
  assert.equal(await call(safeCast, "toInt256", [MAX_INT256]), MAX_INT256);
  await expectRevert(safeCast, "toInt256", [MAX_INT256 + 1n], "SafeCast: value doesn't fit in an int256");
});

test("Strings.toString", async () => {
  for (const value of [0n, 7n, 10n, 123n, 4132n, 12345678n, MAX_UINT256]) {
    assert.equal(await call(strings, "fromUint256", [value]), value.toString());
  }
});

test("Arrays.findUpperBound", async () => {
  assert.equal(await call(arrays, "findUpperBound", [5n]), 4n);
  assert.equal(await call(arrays, "findUpperBound", [6n]), 5n);
  assert.equal(await call(arrays, "findUpperBound", [0n]), 0n);
  assert.equal(await call(arrays, "findUpperBound", [11n]), 8n);
});

test("Counters", async () => {
  assert.equal(await call(counters, "current"), 0n);
  await expectRevert(counters, "decrement", [], "SafeMath: subtraction overflow");
  await send(counters, "increment");
  await send(counters, "increment");
  assert.equal(await call(counters, "current"), 2n);
  await send(counters, "decrement");
  assert.equal(await call(counters, "current"), 1n);
});
