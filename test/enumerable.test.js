// EnumerableSet and EnumerableMap. Upstream stored addresses through a
// uint160 cast, which silently drops the upper 12 bytes of a 32-byte
// QuantumCoin address; these tests use addresses with non-zero upper bytes.
const { test, before } = require("node:test");
const { assert, deployAll, sendAll, call, expectRevert, randomAddress, assertAddress, qc, ZERO_ADDRESS } = require("./helpers");

let addressSet, bytes32Set, uintSet, map;
before(async () => {
  [addressSet, bytes32Set, uintSet, map] = await deployAll([
    ["EnumerableAddressSetMock"],
    ["EnumerableBytes32SetMock"],
    ["EnumerableUintSetMock"],
    ["EnumerableMapMock"],
  ]);
});

function sortedLower(values) {
  return values.map((v) => String(v).toLowerCase()).sort();
}

async function members(set) {
  const length = Number(await call(set, "length"));
  const out = [];
  for (let i = 0; i < length; i++) out.push(await call(set, "at", [BigInt(i)]));
  return out;
}

test("EnumerableSet.AddressSet keeps full 32-byte addresses", async () => {
  const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
  // Same lower 20 bytes as `a`, different upper 12 bytes: must be a distinct member.
  const aliasOfA = `0x${"ab".repeat(12)}${a.slice(2 + 24)}`;
  await sendAll([
    [addressSet, "add", [a]],
    [addressSet, "add", [b]],
    [addressSet, "add", [c]],
    [addressSet, "add", [a]], // duplicate: no-op
  ]);
  assert.equal(await call(addressSet, "length"), 3n);
  assert.equal(await call(addressSet, "contains", [a]), true);
  assert.equal(await call(addressSet, "contains", [aliasOfA]), false);
  assert.deepEqual(sortedLower(await members(addressSet)), sortedLower([a, b, c]));

  await sendAll([
    [addressSet, "add", [aliasOfA]],
    [addressSet, "remove", [b]],
  ]);
  assert.equal(await call(addressSet, "contains", [b]), false);
  assert.equal(await call(addressSet, "contains", [aliasOfA]), true);
  assert.deepEqual(sortedLower(await members(addressSet)), sortedLower([a, c, aliasOfA]));
  await expectRevert(addressSet, "at", [3n], "EnumerableSet: index out of bounds");
});

test("EnumerableSet.Bytes32Set and UintSet", async () => {
  const values = ["a", "b", "c"].map((s) => qc.keccak256(qc.toUtf8Bytes(s)));
  await sendAll([
    ...values.map((v) => [bytes32Set, "add", [v]]),
    [bytes32Set, "remove", [values[1]]],
    [uintSet, "add", [1n]],
    [uintSet, "add", [2n ** 256n - 1n]],
    [uintSet, "remove", [1n]],
  ]);
  assert.deepEqual(sortedLower(await members(bytes32Set)), sortedLower([values[0], values[2]]));
  assert.deepEqual(await members(uintSet), [2n ** 256n - 1n]);
});

test("EnumerableMap.UintToAddressMap keeps full 32-byte addresses", async () => {
  const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
  await sendAll([
    [map, "set", [1n, a]],
    [map, "set", [2n, b]],
    [map, "set", [3n, c]],
    [map, "set", [2n, c]], // update
    [map, "remove", [3n]],
  ]);
  assert.equal(await call(map, "length"), 2n);
  assertAddress(await call(map, "get", [1n]), a);
  assertAddress(await call(map, "get", [2n]), c);
  assert.equal(await call(map, "contains", [3n]), false);

  const [found, value] = await call(map, "tryGet", [1n]);
  assert.equal(found, true);
  assertAddress(value, a);
  const [missing, zero] = await call(map, "tryGet", [3n]);
  assert.equal(missing, false);
  assertAddress(zero, ZERO_ADDRESS);

  const entries = [];
  for (let i = 0n; i < 2n; i++) entries.push(await call(map, "at", [i]));
  const byKey = Object.fromEntries(entries.map(([k, v]) => [String(k), String(v).toLowerCase()]));
  assert.deepEqual(byKey, { 1: a.toLowerCase(), 2: c.toLowerCase() });

  await expectRevert(map, "get", [3n], "EnumerableMap: nonexistent key");
  await expectRevert(map, "getWithMessage", [3n, "custom error"], "custom error");
});
