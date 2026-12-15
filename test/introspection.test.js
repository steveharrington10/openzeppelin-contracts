// ERC165, ERC165Checker and ERC1820Implementer.
const { test } = require("node:test");
const { assert, qc, deployAll, send, call, expectRevert, randomAddress, ZERO_BYTES32 } = require("./helpers");

const ERC165_ID = "0x01ffc9a7";
const ID_A = "0xdeadbeef";
const ID_B = "0x12345678";

test("ERC165 and ERC165Checker", async () => {
  const [erc165, supported, notSupported, checker] = await deployAll([
    ["ERC165Mock"],
    ["ERC165InterfacesSupported", [[ID_A, ID_B]]],
    ["ERC165NotSupported"],
    ["ERC165CheckerMock"],
  ]);

  assert.equal(await call(erc165, "supportsInterface", [ERC165_ID]), true);
  assert.equal(await call(erc165, "supportsInterface", [ID_A]), false);
  await expectRevert(erc165, "registerInterface", ["0xffffffff"], "ERC165: invalid interface id");
  await send(erc165, "registerInterface", [ID_A]);
  assert.equal(await call(erc165, "supportsInterface", [ID_A]), true);

  assert.equal(await call(checker, "supportsERC165", [supported.target]), true);
  assert.equal(await call(checker, "supportsERC165", [notSupported.target]), false);
  assert.equal(await call(checker, "supportsERC165", [randomAddress()]), false);
  assert.equal(await call(checker, "supportsInterface", [supported.target, ID_A]), true);
  assert.equal(await call(checker, "supportsInterface", [supported.target, "0x00000001"]), false);
  assert.equal(await call(checker, "supportsAllInterfaces", [supported.target, [ID_A, ID_B]]), true);
  assert.equal(await call(checker, "supportsAllInterfaces", [supported.target, [ID_A, "0x00000001"]]), false);
  assert.deepEqual(await call(checker, "getSupportedInterfaces", [supported.target, [ID_A, "0x00000001", ID_B]]), [
    true,
    false,
    true,
  ]);
  assert.deepEqual(await call(checker, "getSupportedInterfaces", [notSupported.target, [ID_A]]), [false]);
});

test("ERC1820Implementer", async () => {
  const [implementer] = await deployAll([["ERC1820ImplementerMock"]]);
  const interfaceHash = qc.id("MyInterface");
  const account = randomAddress();
  const magic = qc.id("ERC1820_ACCEPT_MAGIC");

  assert.equal(await call(implementer, "canImplementInterfaceForAddress", [interfaceHash, account]), ZERO_BYTES32);
  await send(implementer, "registerInterfaceForAddress", [interfaceHash, account]);
  assert.equal(await call(implementer, "canImplementInterfaceForAddress", [interfaceHash, account]), magic);
  // Same lower 20 bytes, different upper bytes: a different account.
  const alias = `0x${"cd".repeat(12)}${account.slice(2 + 24)}`;
  assert.equal(await call(implementer, "canImplementInterfaceForAddress", [interfaceHash, alias]), ZERO_BYTES32);
});
