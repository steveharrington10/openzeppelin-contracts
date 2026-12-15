// Clones (EIP-1167 adapted to 32-byte addresses), UpgradeableProxy,
// TransparentUpgradeableProxy + ProxyAdmin and Initializable.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  artifact,
  deploy,
  deployAll,
  send,
  call,
  expectRevert,
  expectDeployRevert,
  expectEvent,
  assertAddress,
  newFundedWallets,
  parseEvents,
  randomAddress,
  ZERO_ADDRESS,
  EMPTY_BYTES,
} = require("./helpers");

const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";

let wallet, other;
before(async () => {
  ({ wallet } = await getContext());
  [other] = await newFundedWallets(1);
});

async function storageAt(address, slot) {
  const response = await fetch(process.env.QC_RPC_URL || "http://127.0.0.1:18545", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getStorageAt", params: [address, slot, "latest"] }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

function at(address, name, signer) {
  return new qc.Contract(address, artifact(name).abi, signer || wallet);
}

test("EIP-1967 slots are keccak256(label) - 1", () => {
  const slot = (label) => `0x${(BigInt(qc.id(label)) - 1n).toString(16).padStart(64, "0")}`;
  assert.equal(slot("eip1967.proxy.implementation"), IMPLEMENTATION_SLOT);
  assert.equal(slot("eip1967.proxy.admin"), ADMIN_SLOT);
});

test("Clones: 32-byte minimal proxies, CREATE and CREATE2", async () => {
  const { provider } = await getContext();
  const [factory, master] = await deployAll([["ClonesMock"], ["DummyImplementation"]]);
  const init = master.interface.encodeFunctionData("initializeNonPayableWithValue", [42n]);

  const receipt = await send(factory, "clone", [master.target, init]);
  const [created] = parseEvents(receipt, factory, "NewInstance");
  assert.ok(created, "NewInstance not emitted");
  const instance = String(created.args[0]);

  // Runtime code is the 32-byte variant of EIP-1167: PUSH32 <master>.
  const expectedRuntime = `0x363d3d373d3d3d363d7f${master.target.slice(2)}5af43d82803e903d91603757fd5bf3`;
  assert.equal((await provider.getCode(instance)).toLowerCase(), expectedRuntime.toLowerCase());

  const clone = at(instance, "DummyImplementation");
  assert.equal(await call(clone, "value"), 42n, "initializer ran through the clone");
  assert.equal(await call(clone, "version"), "V1");
  assert.equal(await call(clone, "get"), true);
  await expectRevert(clone, "reverts", [], "DummyImplementation reverted");
  assert.equal(await call(master, "value"), 0n, "master storage is untouched");

  // Deterministic clone: prediction matches the deployed address and the SDK.
  const salt = qc.id("clone-salt");
  const predicted = await call(factory, "predictDeterministicAddress", [master.target, salt]);
  const initCode = `0x3d603980600a3d3981f3363d3d373d3d3d363d7f${master.target.slice(2)}5af43d82803e903d91603757fd5bf3`;
  assertAddress(predicted, qc.getCreate2Address(factory.target, salt, qc.keccak256(initCode)));
  const deterministic = await send(factory, "cloneDeterministic", [master.target, salt, EMPTY_BYTES]);
  const [event] = parseEvents(deterministic, factory, "NewInstance");
  assertAddress(event.args[0], predicted);
  assert.equal(await call(at(predicted, "DummyImplementation"), "get"), true);
  await expectRevert(factory, "cloneDeterministic", [master.target, salt, EMPTY_BYTES], "ERC1167: create2 failed");
});

test("UpgradeableProxy", async () => {
  const implementation = await deploy("DummyImplementation");
  const init = implementation.interface.encodeFunctionData("initialize", [7n, "hello", [1n, 2n]]);
  const proxy = await deploy("UpgradeableProxy", [implementation.target, init]);
  const asDummy = at(proxy.target, "DummyImplementation");
  assert.equal(await call(asDummy, "value"), 7n);
  assert.equal(await call(asDummy, "text"), "hello");
  assert.equal(await call(asDummy, "values", [1n]), 2n);
  assertAddress(`0x${(await storageAt(proxy.target, IMPLEMENTATION_SLOT)).slice(2).padStart(64, "0")}`, implementation.target);
  await expectDeployRevert("UpgradeableProxy", [randomAddress(), EMPTY_BYTES], "UpgradeableProxy: new implementation is not a contract");
});

test("TransparentUpgradeableProxy with ProxyAdmin", async () => {
  const [v1, v2, clashing, admin] = await deployAll([
    ["DummyImplementation"],
    ["DummyImplementationV2"],
    ["ClashingImplementation"],
    ["ProxyAdmin"],
  ]);
  const init = v1.interface.encodeFunctionData("initializeNonPayable", []);
  const proxy = await deploy("TransparentUpgradeableProxy", [v1.target, admin.target, init]);
  const asDummy = at(proxy.target, "DummyImplementation", other);

  assertAddress(await call(admin, "getProxyImplementation", [proxy.target]), v1.target);
  assertAddress(await call(admin, "getProxyAdmin", [proxy.target]), admin.target);
  assertAddress(`0x${(await storageAt(proxy.target, ADMIN_SLOT)).slice(2).padStart(64, "0")}`, admin.target);
  assert.equal(await call(asDummy, "value"), 10n);
  assert.equal(await call(asDummy, "version"), "V1");

  await expectRevert(admin, "upgrade", [proxy.target, v2.target], "Ownable: caller is not the owner", { from: other });
  const migrate = v2.interface.encodeFunctionData("migrate", [99n]);
  await send(admin, "upgradeAndCall", [proxy.target, v2.target, migrate]);
  assertAddress(await call(admin, "getProxyImplementation", [proxy.target]), v2.target);
  assert.equal(await call(asDummy, "version"), "V2");
  assert.equal(await call(asDummy, "value"), 99n);

  // The admin cannot call through to the implementation.
  // Admin functions are dispatched internally and are not in the proxy's ABI.
  const adminAsProxy = at(proxy.target, "ITransparentUpgradeableProxy", wallet);
  const proxyEvents = at(proxy.target, "TransparentUpgradeableProxy", wallet);
  await send(admin, "changeProxyAdmin", [proxy.target, wallet.address]);
  assertAddress(await call(adminAsProxy, "admin"), wallet.address);
  await expectRevert(
    at(proxy.target, "DummyImplementation", wallet),
    "version",
    [],
    "TransparentUpgradeableProxy: admin cannot fallback to proxy target"
  );
  await expectRevert(adminAsProxy, "changeAdmin", [ZERO_ADDRESS], "TransparentUpgradeableProxy: new admin is the zero address");
  await expectRevert(adminAsProxy, "upgradeTo", [randomAddress()], "UpgradeableProxy: new implementation is not a contract");

  // Admin functions other than upgradeToAndCall reject value.
  await expectRevert(adminAsProxy, "upgradeTo", [clashing.target], undefined, { value: 1n });
  await expectRevert(adminAsProxy, "admin", [], undefined, { value: 1n });

  // A clashing admin() in the implementation is only reachable by non-admins.
  const upgraded = await send(adminAsProxy, "upgradeTo", [clashing.target]);
  expectEvent(upgraded, proxyEvents, "Upgraded", [clashing.target]);
  const changed = await send(adminAsProxy, "changeAdmin", [admin.target]);
  expectEvent(changed, proxyEvents, "AdminChanged", [wallet.address, admin.target]);
  assertAddress(await call(admin, "getProxyAdmin", [proxy.target]), admin.target);
  assertAddress(
    await call(at(proxy.target, "ClashingImplementation", other), "admin", [], { from: other }),
    "0x0000000000000000000000000000000000000000000000000000000011111142"
  );
});

test("Initializable", async () => {
  const [mock, nested, onlyNested, impl] = await deployAll([
    ["InitializableMock"],
    ["InitializableMock"],
    ["InitializableMock"],
    ["Implementation2"],
  ]);
  assert.equal(await call(mock, "initializerRan"), false);
  await send(mock, "initialize");
  assert.equal(await call(mock, "initializerRan"), true);
  await expectRevert(mock, "initialize", [], "Initializable: contract is already initialized");
  await expectRevert(mock, "initializeWithX", [1n], "Initializable: contract is already initialized");

  // onlyInitializing only works inside an initializer.
  await expectRevert(nested, "initializeOnlyInitializing", [], "Initializable: contract is not initializing");
  await send(onlyNested, "onlyInitializingNested");
  assert.equal(await call(onlyNested, "onlyInitializingRan"), true);

  // GHSA-9c22-pwxw-p6hx: a nested `initializer` outside the constructor is a
  // reentrancy and must revert (3.4.1 allowed it).
  await expectRevert(nested, "initializerNested", [], "Initializable: contract is already initialized");

  // Nested initializers still work during construction.
  const constructed = await deploy("ConstructorInitializableMock");
  assert.equal(await call(constructed, "initializerRan"), true);
  assert.equal(await call(constructed, "onlyInitializingRan"), true);

  // Multiple inheritance: parent initializers use onlyInitializing.
  const CHILD_INIT = "initialize(uint256,string,uint256,uint256)";
  const child = await deploy("SampleChild");
  await send(child, CHILD_INIT, [12n, "56", 34n, 78n]);
  assert.equal(await call(child, "isHuman"), true);
  assert.equal(await call(child, "mother"), 12n);
  assert.equal(await call(child, "gramps"), "56");
  assert.equal(await call(child, "father"), 34n);
  assert.equal(await call(child, "child"), 78n);
  await expectRevert(child, CHILD_INIT, [1n, "2", 3n, 4n], "Initializable: contract is already initialized");

  // Initializing through a proxy, then using it, keeps the stored value.
  const proxy = await deploy("UpgradeableProxy", [impl.target, impl.interface.encodeFunctionData("initialize", [])]);
  const asImpl = at(proxy.target, "Implementation2");
  await send(asImpl, "setValue", [33n]);
  assert.equal(await call(asImpl, "getValue"), 33n);
  await expectRevert(asImpl, "initialize", [], "Initializable: contract is already initialized");
});
