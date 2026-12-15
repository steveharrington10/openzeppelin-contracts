// Shared devnet test helpers. Tests run against a live QuantumCoin devnet
// (see scripts/devnet.js) using contracts compiled by scripts/compile.js.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const qc = require("quantumcoin");
const { Initialize, Config } = require("quantumcoin/config");

const IS_WINDOWS = process.platform === "win32";
const rpcUrl = process.env.QC_RPC_URL || "http://127.0.0.1:18545";
const chainId = Number(process.env.QC_CHAIN_ID || 123123);
const devnetDir =
  process.env.QC_DEVNET_DIR || (IS_WINDOWS ? "C:\\devnet" : path.join(os.homedir(), "quantumcoin-devnet"));
const password = process.env.QC_KEY_PASSWORD || "QuantumCoinExample123!";
const FUNDED_ACCOUNT = "1a846abe71c8b989e8337c55d608be81c28ab3b2e40c83eaa2a68d516049aec6";
const BUILD_DIR = path.resolve(__dirname, "..", "build");
const TX_TIMEOUT = 180_000;

// Work around a quantumcoin.js encoding bug: encodeFunctionData(name, args)
// routes through qcsdk.packMethodData, which normalizes narrow integer types
// to uint256 and derives a wrong selector. Resolving the fragment first forces
// the exact-input pure-JS coder.
const _encodeFunctionData = qc.Interface.prototype.encodeFunctionData;
qc.Interface.prototype.encodeFunctionData = function (fragment, values) {
  const frag = typeof fragment === "string" ? this.getFunction(fragment) : fragment;
  return _encodeFunctionData.call(this, frag, values);
};

// The same normalization bug affects event decoding: the SDK recomputes the
// topic hash from a normalized ABI, so events with narrow integer or dynamic
// types fail to decode. Decode topics and data directly instead: indexed
// static values come from their topic, indexed dynamic values stay as the
// topic hash, and non-indexed values are ABI-decoded from the data.
function _isStaticWordType(type) {
  return (
    type === "address" ||
    type === "bool" ||
    /^uint(\d+)?$/.test(type) ||
    /^int(\d+)?$/.test(type) ||
    /^bytes(\d+)$/.test(type)
  );
}
function _decodeWord(type, hexWord) {
  const word = hexWord.toLowerCase();
  if (type === "bool") return BigInt(word) !== 0n;
  if (/^int/.test(type)) return BigInt.asIntN(256, BigInt(word));
  if (/^uint/.test(type)) return BigInt(word);
  return word; // address (32 bytes on QuantumCoin) and bytesN stay hex
}
function _canonicalType(input) {
  const type = String(input.type);
  if (type.startsWith("tuple")) {
    return `(${(input.components || []).map(_canonicalType).join(",")})${type.slice("tuple".length)}`;
  }
  return type;
}
qc.Interface.prototype.decodeEventLog = function (eventFragment, topics, data) {
  const name = typeof eventFragment === "string" ? eventFragment : eventFragment && eventFragment.name;
  const frag = this.getEvent(name);
  const inputs = Array.isArray(frag.inputs) ? frag.inputs : [];
  const signature = `${frag.name}(${inputs.map(_canonicalType).join(",")})`;
  if (!frag.anonymous && String(topics[0]).toLowerCase() !== qc.id(signature).toLowerCase()) {
    throw new Error(`topic does not match ${signature}`);
  }
  const dataInputs = inputs.filter((input) => !input.indexed);
  const decoded = dataInputs.length
    ? Array.from(qc.AbiCoder.defaultAbiCoder().decode(dataInputs.map(_canonicalType), data))
    : [];
  let topicIndex = frag.anonymous ? 0 : 1;
  let dataIndex = 0;
  return inputs.map((input) => {
    if (!input.indexed) return decoded[dataIndex++];
    const topic = String(topics[topicIndex++]);
    return _isStaticWordType(String(input.type)) ? _decodeWord(String(input.type), topic) : topic;
  });
};

function findKeystore() {
  if (process.env.QC_KEYSTORE) return process.env.QC_KEYSTORE;
  const candidates = [path.join(devnetDir, FUNDED_ACCOUNT, FUNDED_ACCOUNT), path.join(devnetDir, FUNDED_ACCOUNT)];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  throw new Error("No devnet keystore found; set QC_KEYSTORE");
}

// Gas units of native coin given to each test process's own wallet.
const PROCESS_WALLET_GAS = 400_000_000n;

// The devnet's funded account may be shared with other tools or test runs
// sending at the same time, which makes locally tracked nonces collide. Each
// test process therefore funds a fresh wallet of its own with a single
// transfer (retried with a fresh nonce on conflicts) and uses that wallet for
// everything else. Set QC_USE_FUNDED_ACCOUNT=1 to use the funded account directly.
async function fundProcessWallet(provider, master) {
  const wallet = qc.Wallet.createRandom(provider);
  const { gasPrice } = await provider.getFeeData(master);
  const value = gasPrice * PROCESS_WALLET_GAS;
  let lastError;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const nonce = Number(await provider.getTransactionCount(master.address, "pending"));
      const tx = await master.sendTransaction({ to: wallet.address, value, nonce, gasLimit: 200_000n });
      const receipt = await tx.wait(1, 90_000);
      if (receipt && receipt.status === 1) return wallet;
      lastError = new Error("funding transfer reverted");
    } catch (error) {
      lastError = error;
    }
    await sleep(1000 * attempt);
  }
  throw new Error(`could not fund a test wallet from the funded account: ${errorText(lastError)}`);
}

let contextPromise;
function getContext() {
  if (!contextPromise) {
    contextPromise = (async () => {
      await Initialize(new Config(chainId, rpcUrl));
      const provider = qc.getProvider(rpcUrl, chainId);
      const master = qc.Wallet.fromEncryptedJsonSync(fs.readFileSync(findKeystore(), "utf8"), password, provider);
      const wallet = process.env.QC_USE_FUNDED_ACCOUNT === "1" ? master : await fundProcessWallet(provider, master);
      return { provider, wallet, master, qc };
    })();
  }
  return contextPromise;
}

function readOptional(file) {
  return fs.existsSync(file) ? `0x${fs.readFileSync(file, "utf8").trim()}` : null;
}

// Loads an artifact written by scripts/compile.js.
const artifactCache = new Map();
function artifact(name) {
  if (!artifactCache.has(name)) {
    const abiPath = path.join(BUILD_DIR, `${name}.abi`);
    if (!fs.existsSync(abiPath)) throw new Error(`missing artifact ${name}; run npm run compile`);
    artifactCache.set(name, {
      abi: JSON.parse(fs.readFileSync(abiPath, "utf8")),
      // Interfaces and abstract contracts only have an ABI.
      bytecode: readOptional(path.join(BUILD_DIR, `${name}.bin`)),
      deployedBytecode: readOptional(path.join(BUILD_DIR, `${name}.bin-runtime`)),
    });
  }
  return artifactCache.get(name);
}

// Nonces are tracked locally per signer so that several transactions can be
// in flight at once (see sendAll / deployAll).
const nonces = new Map();
async function nextNonce(signer) {
  const { provider } = await getContext();
  const key = signer.address.toLowerCase();
  if (!nonces.has(key)) {
    nonces.set(key, provider.getTransactionCount(signer.address, "pending").then(Number));
  }
  const next = nonces.get(key).then((n) => n);
  nonces.set(key, next.then((n) => n + 1));
  return next;
}
function resetNonce(signer) {
  nonces.delete(signer.address.toLowerCase());
}

async function waitReceipt(tx) {
  const receipt = await tx.wait(1, TX_TIMEOUT);
  return receipt;
}

// Creation code followed by the ABI-encoded constructor arguments. Encoded
// here because the SDK's constructor packer rejects empty `bytes` values.
function deployData(art, args = []) {
  const ctor = art.abi.find((item) => item.type === "constructor");
  const inputs = ctor ? ctor.inputs : [];
  if (inputs.length !== args.length) throw new Error(`constructor expects ${inputs.length} arguments, got ${args.length}`);
  if (inputs.length === 0) return art.bytecode;
  const encoded = qc.AbiCoder.defaultAbiCoder().encode(inputs.map(_canonicalType), args);
  return `${art.bytecode}${encoded.slice(2)}`;
}

// Broadcasts a deployment and returns { contract, wait } without waiting.
async function broadcastDeploy(name, args = [], overrides = {}) {
  const { wallet } = await getContext();
  const art = typeof name === "string" ? artifact(name) : name;
  const signer = overrides.signer || wallet;
  const request = { data: deployData(art, args) };
  const nonce = await nextNonce(signer);
  const address = qc.getCreateAddress({ from: signer.address, nonce });
  let tx;
  try {
    tx = await signer.sendTransaction({
      ...request,
      nonce,
      gasLimit: overrides.gasLimit || 8_000_000n,
      value: overrides.value || 0n,
    });
  } catch (error) {
    resetNonce(signer);
    throw error;
  }
  const contract = new qc.Contract(address, art.abi, signer);
  return {
    contract,
    wait: async () => {
      const receipt = await waitReceipt(tx);
      assert.equal(receipt.status, 1, `deployment of ${typeof name === "string" ? name : "contract"} reverted`);
      return contract;
    },
  };
}

// Deploys a contract by artifact name (or artifact object) and waits for it.
async function deploy(name, args = [], overrides = {}) {
  return (await broadcastDeploy(name, args, overrides)).wait();
}

// Deploys several contracts in parallel: specs is [[name, args, overrides], ...].
async function deployAll(specs) {
  const pending = [];
  for (const [name, args, overrides] of specs) pending.push(await broadcastDeploy(name, args || [], overrides || {}));
  return Promise.all(pending.map((p) => p.wait()));
}

// Broadcasts a contract call as a transaction without waiting for it.
async function broadcast(contract, method, args = [], overrides = {}) {
  const { wallet } = await getContext();
  const signer = overrides.signer || contract.signer || wallet;
  const data = contract.interface.encodeFunctionData(method, args);
  const nonce = await nextNonce(signer);
  try {
    return await signer.sendTransaction({
      to: contract.target,
      data,
      nonce,
      gasLimit: overrides.gasLimit || 1_500_000n,
      value: overrides.value || 0n,
    });
  } catch (error) {
    resetNonce(signer);
    throw error;
  }
}

// Sends a contract call as a transaction, asserts success, returns the receipt.
async function send(contract, method, args = [], overrides = {}) {
  const receipt = await waitReceipt(await broadcast(contract, method, args, overrides));
  assert.equal(receipt.status, 1, `${method} reverted`);
  return receipt;
}

// Mines `method` as a real transaction (fixed gas limit, no estimation) and
// asserts it was included with status 0, so state is not changed on-chain.
async function expectTxRevert(contract, method, args = [], overrides = {}) {
  const tx = await broadcast(contract, method, args, overrides);
  let receipt;
  try {
    receipt = await waitReceipt(tx);
  } catch (error) {
    receipt = error && error.receipt;
    if (!receipt) throw error;
  }
  assert.ok(receipt, `${method}: no receipt`);
  assert.equal(Number(receipt.status), 0, `expected mined ${method} to revert`);
  return receipt;
}

// Sends several transactions in parallel; calls is [[contract, method, args, overrides], ...].
// Calls from the same signer are mined in the given order.
async function sendAll(calls) {
  const txs = [];
  for (const [contract, method, args, overrides] of calls) txs.push(await broadcast(contract, method, args, overrides));
  const receipts = await Promise.all(txs.map(waitReceipt));
  receipts.forEach((receipt, i) => assert.equal(receipt.status, 1, `${calls[i][1]} reverted`));
  return receipts;
}

// Sends a transaction with raw calldata, asserts success, returns the receipt.
async function sendRaw(to, data, overrides = {}) {
  const { wallet } = await getContext();
  const signer = overrides.signer || wallet;
  const nonce = await nextNonce(signer);
  let tx;
  try {
    tx = await signer.sendTransaction({
      to,
      data,
      nonce,
      gasLimit: overrides.gasLimit || 1_500_000n,
      value: overrides.value || 0n,
    });
  } catch (error) {
    resetNonce(signer);
    throw error;
  }
  const receipt = await waitReceipt(tx);
  assert.equal(receipt.status, 1, "raw transaction reverted");
  return receipt;
}

// eth_call with raw calldata; returns the raw result.
async function callRaw(to, data, overrides = {}) {
  const { provider, wallet } = await getContext();
  const from = overrides.from ? overrides.from.address || overrides.from : wallet.address;
  return provider.call({ from, to, data, value: overrides.value || 0n });
}

// Gas estimate for a contract call (eth_estimateGas).
async function estimateGas(contract, method, args = [], overrides = {}) {
  const { provider, wallet } = await getContext();
  const from = overrides.from ? overrides.from.address || overrides.from : wallet.address;
  const data = contract.interface.encodeFunctionData(method, args);
  return BigInt(await provider.estimateGas({ from, to: contract.target, data, value: overrides.value || 0n }));
}

// Sends native coin and waits for it.
async function sendValue(to, value, signer) {
  const { wallet } = await getContext();
  const from = signer || wallet;
  const nonce = await nextNonce(from);
  const tx = await from.sendTransaction({ to, value, nonce, gasLimit: 200_000n });
  const receipt = await waitReceipt(tx);
  assert.equal(receipt.status, 1, "value transfer reverted");
  return receipt;
}

// Executes a call (view or state-changing) through eth_call without changing
// chain state. Returns the decoded result (single values are unwrapped).
async function call(contract, method, args = [], overrides = {}) {
  const { provider, wallet } = await getContext();
  const from = overrides.from ? (overrides.from.address || overrides.from) : (contract.signer || wallet).address;
  const data = contract.interface.encodeFunctionData(method, args);
  const raw = await provider.call({ from, to: contract.target, data, value: overrides.value || 0n });
  const decoded = contract.interface.decodeFunctionResult(method, raw);
  const values = Array.from(decoded);
  return values.length === 1 ? values[0] : values;
}

// Asserts that an eth_call of `method` reverts, optionally with a reason substring.
async function expectRevert(contract, method, args = [], reason, overrides = {}) {
  let error;
  try {
    await call(contract, method, args, overrides);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected ${method} to revert${reason ? ` with '${reason}'` : ""}, but it succeeded`);
  if (reason) {
    const message = errorText(error);
    assert.ok(message.includes(reason), `expected revert reason '${reason}', got: ${message}`);
  }
}

// Asserts that deploying `name` with `args` reverts (checked with eth_call, no transaction).
async function expectDeployRevert(name, args = [], reason) {
  const { provider, wallet } = await getContext();
  const art = typeof name === "string" ? artifact(name) : name;
  let error;
  try {
    await provider.call({ from: wallet.address, data: deployData(art, args), gasLimit: 8_000_000n });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected deployment of ${typeof name === "string" ? name : "contract"} to revert`);
  const message = errorText(error);
  assert.ok(/revert/i.test(message), `expected a revert, got: ${message}`);
  if (reason) assert.ok(message.includes(reason), `expected revert reason '${reason}', got: ${message}`);
}

// Collects every message/data string attached to an RPC error.
function errorText(error) {
  const parts = [];
  const seen = new Set();
  const visit = (value, depth) => {
    if (value == null || depth > 4 || seen.has(value)) return;
    if (typeof value === "string") {
      parts.push(value);
      if (/^0x08c379a0/i.test(value)) parts.push(decodeRevertString(value));
      return;
    }
    if (typeof value !== "object") return;
    seen.add(value);
    for (const key of ["message", "reason", "shortMessage", "data", "error", "info", "body", "revert"]) {
      if (key in value) visit(value[key], depth + 1);
    }
  };
  visit(error, 0);
  return parts.join(" | ");
}

function decodeRevertString(hex) {
  try {
    const body = hex.slice(10);
    const length = Number(BigInt(`0x${body.slice(64, 128)}`));
    return Buffer.from(body.slice(128, 128 + length * 2), "hex").toString("utf8");
  } catch {
    return "";
  }
}

// Creates a fresh random wallet funded with enough native coin for gas, plus `extra`.
async function newFundedWallet(extra = 0n) {
  const { provider, wallet } = await getContext();
  const other = qc.Wallet.createRandom(provider);
  let gasAllowance = 10n ** 22n;
  try {
    const feeData = await provider.getFeeData(wallet);
    if (feeData && feeData.gasPrice) gasAllowance = feeData.gasPrice * 5_000_000n;
  } catch {
    // keep the fallback allowance
  }
  await sendValue(other.address, gasAllowance + BigInt(extra));
  return other;
}

// Several funded wallets, funded in parallel.
async function newFundedWallets(count, extra = 0n) {
  const { provider, wallet } = await getContext();
  let gasAllowance = 10n ** 22n;
  try {
    const feeData = await provider.getFeeData(wallet);
    if (feeData && feeData.gasPrice) gasAllowance = feeData.gasPrice * 5_000_000n;
  } catch {
    // keep the fallback allowance
  }
  const wallets = Array.from({ length: count }, () => qc.Wallet.createRandom(provider));
  const txs = [];
  for (const w of wallets) {
    const nonce = await nextNonce(wallet);
    txs.push(await wallet.sendTransaction({ to: w.address, value: gasAllowance + BigInt(extra), nonce, gasLimit: 200_000n }));
  }
  await Promise.all(txs.map(waitReceipt));
  return wallets;
}

// A random 32-byte QuantumCoin address (no key needed). The upper 12 bytes are
// non-zero, which catches any code that truncates addresses to 20 bytes.
function randomAddress() {
  return qc.Wallet.createRandom().address;
}

// Parses receipt logs emitted by `contract` and returns events with the given name.
function parseEvents(receipt, contract, eventName) {
  const events = [];
  for (const log of receipt.logs || []) {
    if (log.address && contract.target && log.address.toLowerCase() !== contract.target.toLowerCase()) continue;
    try {
      const parsed = contract.interface.parseLog({ topics: [...log.topics], data: log.data });
      if (parsed && parsed.name === eventName) events.push(parsed);
    } catch {
      // Not an event of this contract's ABI.
    }
  }
  return events;
}

function expectEvent(receipt, contract, eventName, expectedArgs = []) {
  const events = parseEvents(receipt, contract, eventName);
  assert.ok(events.length > 0, `event ${eventName} not emitted`);
  const event = events[0];
  expectedArgs.forEach((expected, i) => {
    if (expected === undefined) return;
    assertEqualValue(event.args[i], expected, `${eventName} arg ${i}`);
  });
  return event;
}

function assertEqualValue(actual, expected, message) {
  if (typeof expected === "bigint" || typeof expected === "number") {
    assert.equal(BigInt(actual), BigInt(expected), message);
  } else if (typeof expected === "string" && /^0x/i.test(expected)) {
    assert.equal(String(actual).toLowerCase(), expected.toLowerCase(), message);
  } else {
    assert.deepEqual(actual, expected, message);
  }
}

function assertAddress(actual, expected, message) {
  assert.equal(String(actual).toLowerCase(), String(expected).toLowerCase(), message);
}

async function balanceOf(address) {
  const { provider } = await getContext();
  return BigInt(await provider.getBalance(address));
}

async function latestTimestamp() {
  const { provider } = await getContext();
  const block = await provider.getBlock("latest");
  return BigInt(block.timestamp);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Devnet time cannot be advanced: wait until the chain reaches `timestamp`.
async function waitForTimestamp(timestamp) {
  const target = BigInt(timestamp);
  const deadline = Date.now() + TX_TIMEOUT;
  while (Date.now() < deadline) {
    if ((await latestTimestamp()) >= target) return;
    await sleep(1000);
  }
  throw new Error(`chain did not reach timestamp ${target}`);
}

const ZERO_ADDRESS = `0x${"0".repeat(64)}`;
const ZERO_BYTES32 = `0x${"0".repeat(64)}`;
const MAX_UINT256 = 2n ** 256n - 1n;
const EMPTY_BYTES = new Uint8Array(0);

module.exports = {
  assert,
  qc,
  getContext,
  artifact,
  deployData,
  deploy,
  deployAll,
  broadcast,
  send,
  sendAll,
  sendValue,
  sendRaw,
  callRaw,
  estimateGas,
  call,
  expectRevert,
  expectTxRevert,
  expectDeployRevert,
  errorText,
  newFundedWallet,
  newFundedWallets,
  randomAddress,
  parseEvents,
  expectEvent,
  assertAddress,
  balanceOf,
  latestTimestamp,
  waitForTimestamp,
  sleep,
  ZERO_ADDRESS,
  ZERO_BYTES32,
  MAX_UINT256,
  EMPTY_BYTES,
};
