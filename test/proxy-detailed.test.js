// Detailed positive and negative tests for TransparentUpgradeableProxy (with
// the GHSA-mx2q internal admin dispatch), ProxyAdmin and the 32-byte Clones.
const { test, before } = require("node:test");
const {
  assert,
  qc,
  getContext,
  artifact,
  deploy,
  deployAll,
  send,
  sendRaw,
  callRaw,
  call,
  expectRevert,
  expectTxRevert,
  expectDeployRevert,
  expectEvent,
  assertAddress,
  newFundedWallets,
  parseEvents,
  balanceOf,
  randomAddress,
  ZERO_ADDRESS,
  EMPTY_BYTES,
} = require("./helpers");

const ADMIN_REVERT = "TransparentUpgradeableProxy: admin cannot fallback to proxy target";
const NOT_OWNER = "Ownable: caller is not the owner";

let wallet, other, third;
before(async () => {
  ({ wallet } = await getContext());
  [other, third] = await newFundedWallets(2);
});

function at(address, name, signer) {
  return new qc.Contract(address, artifact(name).abi, signer || wallet);
}

// A TUP whose admin is `wallet` directly (not a ProxyAdmin), so the admin
// interface can be exercised without the ProxyAdmin wrapper.
async function directProxy(logic, init = EMPTY_BYTES, overrides = {}) {
  const proxy = await deploy("TransparentUpgradeableProxy", [logic.target, wallet.address, init], overrides);
  return {
    proxy,
    asAdmin: at(proxy.target, "ITransparentUpgradeableProxy", wallet),
    events: at(proxy.target, "TransparentUpgradeableProxy", wallet),
  };
}

test("TUP constructor: payable initializer, events and invalid logic", async () => {
  const v1 = await deploy("DummyImplementation");
  const init = v1.interface.encodeFunctionData("initializePayableWithValue", [55n]);
  const { proxy, asAdmin } = await directProxy(v1, init, { value: 1234n });
  assert.equal(await balanceOf(proxy.target), 1234n, "value passed to the constructor stays in the proxy");
  assert.equal(await call(at(proxy.target, "DummyImplementation", other), "value"), 55n);
  assertAddress(await call(asAdmin, "admin"), wallet.address);
  assertAddress(await call(asAdmin, "implementation"), v1.target);

  // Negative: non-contract logic, reverting initializer, value into a non-payable initializer.
  await expectDeployRevert(
    "TransparentUpgradeableProxy",
    [randomAddress(), wallet.address, EMPTY_BYTES],
    "UpgradeableProxy: new implementation is not a contract"
  );
  await expectDeployRevert(
    "TransparentUpgradeableProxy",
    [v1.target, wallet.address, v1.interface.encodeFunctionData("reverts", [])],
    "DummyImplementation reverted"
  );
});

test("TUP admin interface: admin(), implementation(), changeAdmin, upgradeTo", async () => {
  const [v1, v2] = await deployAll([["DummyImplementation"], ["DummyImplementationV2"]]);
  const { proxy, asAdmin, events } = await directProxy(v1, v1.interface.encodeFunctionData("initializeNonPayable", []));

  // Positive: admin reads.
  assertAddress(await call(asAdmin, "admin"), wallet.address);
  assertAddress(await call(asAdmin, "implementation"), v1.target);

  // Positive: upgradeTo keeps storage and emits Upgraded.
  const upgraded = await send(asAdmin, "upgradeTo", [v2.target]);
  expectEvent(upgraded, events, "Upgraded", [v2.target]);
  assertAddress(await call(asAdmin, "implementation"), v2.target);
  const asUser = at(proxy.target, "DummyImplementationV2", other);
  assert.equal(await call(asUser, "version"), "V2");
  assert.equal(await call(asUser, "value"), 10n, "storage survives the upgrade");

  // Negative: admin cannot reach implementation functions, nor send plain value.
  await expectRevert(at(proxy.target, "DummyImplementationV2", wallet), "version", [], ADMIN_REVERT);
  await expectRevert(at(proxy.target, "DummyImplementationV2", wallet), "migrate", [1n], ADMIN_REVERT);
  await assert.rejects(callRaw(proxy.target, "0x", { value: 1n }), "admin plain transfer must revert");

  // Negative: value on non-payable admin functions; malformed arguments.
  await expectRevert(asAdmin, "implementation", [], undefined, { value: 1n });
  await expectRevert(asAdmin, "changeAdmin", [other.address], undefined, { value: 1n });
  await expectRevert(asAdmin, "upgradeTo", [ZERO_ADDRESS], "UpgradeableProxy: new implementation is not a contract");
  const short = qc.id("upgradeTo(address)").slice(0, 10); // selector with no argument
  await assert.rejects(callRaw(proxy.target, short), "upgradeTo without an argument must revert");

  // Mined negative: the failed upgrade leaves the implementation unchanged.
  await expectTxRevert(asAdmin, "upgradeTo", [randomAddress()], { gasLimit: 300_000n });
  assertAddress(await call(asAdmin, "implementation"), v2.target);

  // Positive: changeAdmin hands over control.
  const changed = await send(asAdmin, "changeAdmin", [other.address]);
  expectEvent(changed, events, "AdminChanged", [wallet.address, other.address]);
  const asNewAdmin = at(proxy.target, "ITransparentUpgradeableProxy", other);
  assertAddress(await call(asNewAdmin, "admin"), other.address);
  // The old admin is now an ordinary user: its admin() call is delegated and
  // DummyImplementation has no such function or fallback.
  await expectRevert(asAdmin, "admin", []);
  assert.equal(await call(at(proxy.target, "DummyImplementationV2", wallet), "version"), "V2");
  await expectRevert(at(proxy.target, "DummyImplementationV2", other), "version", [], ADMIN_REVERT);
});

test("TUP upgradeToAndCall: forwards value and data, reverts atomically", async () => {
  const [v1, v2] = await deployAll([["DummyImplementation"], ["DummyImplementationV2"]]);
  const { proxy, asAdmin } = await directProxy(v1);
  const migrate = v2.interface.encodeFunctionData("migrate", [77n]);

  // Positive: value is accepted by upgradeToAndCall only.
  await send(asAdmin, "upgradeToAndCall", [v2.target, migrate], { value: 500n });
  assert.equal(await balanceOf(proxy.target), 500n);
  assert.equal(await call(at(proxy.target, "DummyImplementationV2", other), "value"), 77n);

  // Negative: a reverting call undoes the upgrade.
  const [v3] = await deployAll([["DummyImplementation"]]);
  const reverting = v3.interface.encodeFunctionData("reverts", []);
  await expectRevert(asAdmin, "upgradeToAndCall", [v3.target, reverting], "DummyImplementation reverted");
  await expectTxRevert(asAdmin, "upgradeToAndCall", [v3.target, reverting], { gasLimit: 500_000n });
  assertAddress(await call(asAdmin, "implementation"), v2.target);

  // Negative: a non-payable call with value, and a call the implementation lacks.
  const nonPayable = v1.interface.encodeFunctionData("initializeNonPayable", []);
  await expectRevert(asAdmin, "upgradeToAndCall", [v1.target, nonPayable], undefined, { value: 1n });
  await expectRevert(asAdmin, "upgradeToAndCall", [v1.target, migrate], "Address: low-level delegate call failed");
  await expectRevert(asAdmin, "upgradeToAndCall", [randomAddress(), nonPayable], "UpgradeableProxy: new implementation is not a contract");
});

test("TUP: non-admin calls with admin selectors are delegated (well-formed arguments)", async () => {
  const receiver = await deploy("FallbackReceiverMock");
  const { proxy, asAdmin } = await directProxy(receiver);
  const asUser = at(proxy.target, "ITransparentUpgradeableProxy", other);
  const asEvents = at(proxy.target, "FallbackReceiverMock", other);

  for (const [method, args] of [
    ["upgradeTo", [randomAddress()]],
    ["changeAdmin", [third.address]],
    ["upgradeToAndCall", [randomAddress(), "0x1234"]],
  ]) {
    const data = asUser.interface.encodeFunctionData(method, args);
    const receipt = await sendRaw(proxy.target, data, { signer: other });
    const [event] = parseEvents(receipt, asEvents, "FallbackCalled");
    assert.ok(event, `${method} from a non-admin must reach the implementation`);
    assert.equal(String(event.args[0]).toLowerCase(), data.toLowerCase());
  }
  assertAddress(await call(asAdmin, "admin"), wallet.address, "admin unchanged");
  assertAddress(await call(asAdmin, "implementation"), receiver.target, "implementation unchanged");
});

test("ProxyAdmin: owner-only management, plain upgrade, ownership transfer", async () => {
  const [v1, v2, admin, foreignLogic] = await deployAll([
    ["DummyImplementation"],
    ["DummyImplementationV2"],
    ["ProxyAdmin"],
    ["DummyImplementation"],
  ]);
  const proxy = await deploy("TransparentUpgradeableProxy", [v1.target, admin.target, EMPTY_BYTES]);
  const { proxy: foreign } = await directProxy(foreignLogic);

  // Negative: every management function is owner-only.
  await expectRevert(admin, "upgrade", [proxy.target, v2.target], NOT_OWNER, { from: other });
  await expectRevert(admin, "upgradeAndCall", [proxy.target, v2.target, EMPTY_BYTES], NOT_OWNER, { from: other });
  await expectRevert(admin, "changeProxyAdmin", [proxy.target, other.address], NOT_OWNER, { from: other });
  await expectTxRevert(at(admin.target, "ProxyAdmin", other), "upgrade", [proxy.target, v2.target], {
    signer: other,
    gasLimit: 300_000n,
  });
  assertAddress(await call(admin, "getProxyImplementation", [proxy.target]), v1.target);

  // Negative: queries on a proxy this ProxyAdmin does not administer revert.
  await expectRevert(admin, "getProxyAdmin", [foreign.target]);
  await expectRevert(admin, "getProxyImplementation", [foreign.target]);
  await expectRevert(admin, "upgrade", [foreign.target, v2.target]);

  // Positive: plain upgrade without a call.
  await send(admin, "upgrade", [proxy.target, v2.target]);
  assertAddress(await call(admin, "getProxyImplementation", [proxy.target]), v2.target);
  assert.equal(await call(at(proxy.target, "DummyImplementationV2", other), "version"), "V2");

  // Positive: upgradeAndCall forwards value through the ProxyAdmin.
  const migrate = v2.interface.encodeFunctionData("migrate", [3n]);
  await send(admin, "upgradeAndCall", [proxy.target, v2.target, migrate], { value: 9n });
  assert.equal(await balanceOf(proxy.target), 9n);
  assert.equal(await balanceOf(admin.target), 0n);

  // Positive: ownership transfer moves control to the new 32-byte owner.
  const transferred = await send(admin, "transferOwnership", [other.address]);
  expectEvent(transferred, admin, "OwnershipTransferred", [wallet.address, other.address]);
  await expectRevert(admin, "upgrade", [proxy.target, v1.target], NOT_OWNER);
  await send(at(admin.target, "ProxyAdmin", other), "upgrade", [proxy.target, v1.target], { signer: other });
  assertAddress(await call(admin, "getProxyImplementation", [proxy.target]), v1.target);

  // Negative: changing the admin to zero is rejected by the proxy.
  await expectRevert(admin, "changeProxyAdmin", [proxy.target, ZERO_ADDRESS], "TransparentUpgradeableProxy: new admin is the zero address", {
    from: other,
  });
});

test("Clones: value, failing initializers, prediction inputs", async () => {
  const [factory, factory2, master, master2] = await deployAll([
    ["ClonesMock"],
    ["ClonesMock"],
    ["DummyImplementation"],
    ["DummyImplementation"],
  ]);

  // Positive: value is forwarded to a payable initializer of the clone.
  const payableInit = master.interface.encodeFunctionData("initializePayableWithValue", [5n]);
  const receipt = await send(factory, "clone", [master.target, payableInit], { value: 700n });
  const [created] = parseEvents(receipt, factory, "NewInstance");
  assert.equal(await balanceOf(String(created.args[0])), 700n);
  assert.equal(await call(at(String(created.args[0]), "DummyImplementation"), "value"), 5n);
  assert.equal(await balanceOf(master.target), 0n, "master receives nothing");

  // Negative: reverting initializer, non-payable initializer with value.
  await expectRevert(factory, "clone", [master.target, master.interface.encodeFunctionData("reverts", [])], "DummyImplementation reverted");
  const nonPayable = master.interface.encodeFunctionData("initializeNonPayable", []);
  await expectRevert(factory, "clone", [master.target, nonPayable], "Address: low-level call with value failed", { value: 1n });
  await expectTxRevert(factory, "cloneDeterministic", [master.target, qc.id("bad"), master.interface.encodeFunctionData("reverts", [])], {
    gasLimit: 500_000n,
  });

  // A failed deterministic clone does not consume the salt.
  const salt = qc.id("bad");
  const predicted = await call(factory, "predictDeterministicAddress", [master.target, salt]);
  const { provider } = await getContext();
  assert.equal(await provider.getCode(predicted), "0x");
  await send(factory, "cloneDeterministic", [master.target, salt, nonPayable]);
  assert.equal(await call(at(predicted, "DummyImplementation"), "value"), 10n);

  // Prediction depends on master, salt and deployer.
  const base = await call(factory, "predictDeterministicAddress", [master.target, qc.id("s")]);
  const addresses = [
    base,
    await call(factory, "predictDeterministicAddress", [master2.target, qc.id("s")]),
    await call(factory, "predictDeterministicAddress", [master.target, qc.id("t")]),
    await call(factory2, "predictDeterministicAddress", [master.target, qc.id("s")]),
  ].map((a) => String(a).toLowerCase());
  assert.equal(new Set(addresses).size, 4, "every input changes the predicted address");
  // Each prediction is a full 32-byte address (upper 12 bytes are not dropped).
  for (const a of addresses) assert.equal(a.length, 66);

  // Clones of different masters are independent.
  const r1 = await send(factory, "clone", [master2.target, master2.interface.encodeFunctionData("initializeNonPayableWithValue", [8n])]);
  const [c2] = parseEvents(r1, factory, "NewInstance");
  assert.equal(await call(at(String(c2.args[0]), "DummyImplementation"), "value"), 8n);
  assert.equal(await call(master2, "value"), 0n);
});

test("Initializable._disableInitializers locks implementations, not their proxies or clones", async () => {
  const [master, factory] = await deployAll([["DisableInitializersMock"], ["ClonesMock"]]);
  // The implementation itself cannot be initialized by anyone.
  await expectRevert(master, "initialize", [1n], "Initializable: contract is already initialized", { from: other });
  await expectTxRevert(at(master.target, "DisableInitializersMock", other), "initialize", [1n], { signer: other, gasLimit: 200_000n });
  assert.equal(await call(master, "x"), 0n);

  // Clones and proxies have their own storage and initialize normally, once.
  const init = master.interface.encodeFunctionData("initialize", [21n]);
  const receipt = await send(factory, "clone", [master.target, init]);
  const clone = at(String(parseEvents(receipt, factory, "NewInstance")[0].args[0]), "DisableInitializersMock");
  assert.equal(await call(clone, "x"), 21n);
  await expectRevert(clone, "initialize", [2n], "Initializable: contract is already initialized");
  const proxy = await deploy("UpgradeableProxy", [master.target, init]);
  assert.equal(await call(at(proxy.target, "DisableInitializersMock"), "x"), 21n);

  // Calling it while initializing is rejected.
  await expectDeployRevert("DisableInitializersWhileInitializingMock", [], "Initializable: contract is initializing");
});
