// ERC20 and its extensions, SafeERC20 and the ERC20 presets (TokenTimelock: token-timelock.test.js).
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
  expectDeployRevert,
  expectEvent,
  assertAddress,
  newFundedWallets,
  randomAddress,
  ZERO_ADDRESS,
} = require("./helpers");

const SUPPLY = 100n * 10n ** 18n;

let wallet, other;
before(async () => {
  ({ wallet } = await getContext());
  [other] = await newFundedWallets(1);
});

test("ERC20: metadata, transfer, approve, transferFrom", async () => {
  const token = await deploy("ERC20Mock", ["My Token", "MTKN", wallet.address, SUPPLY]);
  assert.equal(await call(token, "name"), "My Token");
  assert.equal(await call(token, "symbol"), "MTKN");
  assert.equal(BigInt(await call(token, "decimals")), 18n);
  assert.equal(await call(token, "totalSupply"), SUPPLY);

  const recipient = randomAddress();
  const transfer = await send(token, "transfer", [recipient, 10n]);
  expectEvent(transfer, token, "Transfer", [wallet.address, recipient, 10n]);
  assert.equal(await call(token, "balanceOf", [recipient]), 10n);
  await expectRevert(token, "transfer", [recipient, SUPPLY], "ERC20: transfer amount exceeds balance");
  await expectRevert(token, "transfer", [ZERO_ADDRESS, 1n], "ERC20: transfer to the zero address");
  await expectRevert(token, "approve", [ZERO_ADDRESS, 1n], "ERC20: approve to the zero address");

  const approval = await send(token, "approve", [other.address, 100n]);
  expectEvent(approval, token, "Approval", [wallet.address, other.address, 100n]);
  assert.equal(await call(token, "allowance", [wallet.address, other.address]), 100n);
  await expectRevert(token, "transferFrom", [wallet.address, recipient, 101n], "ERC20: transfer amount exceeds allowance", {
    from: other,
  });
  await send(token, "transferFrom", [wallet.address, recipient, 60n], { signer: other });
  assert.equal(await call(token, "allowance", [wallet.address, other.address]), 40n);
  assert.equal(await call(token, "balanceOf", [recipient]), 70n);

  await sendAll([
    [token, "increaseAllowance", [other.address, 5n]],
    [token, "decreaseAllowance", [other.address, 15n]],
  ]);
  assert.equal(await call(token, "allowance", [wallet.address, other.address]), 30n);
  await expectRevert(token, "decreaseAllowance", [other.address, 31n], "ERC20: decreased allowance below zero");

  // Internal mint/burn exposed by the mock.
  await sendAll([
    [token, "mint", [recipient, 5n]],
    [token, "burn", [recipient, 75n]],
  ]);
  assert.equal(await call(token, "balanceOf", [recipient]), 0n);
  assert.equal(await call(token, "totalSupply"), SUPPLY - 70n);
  await expectRevert(token, "mint", [ZERO_ADDRESS, 1n], "ERC20: mint to the zero address");
  await expectRevert(token, "burn", [recipient, 1n], "ERC20: burn amount exceeds balance");
});

test("ERC20 extensions: Burnable, Capped, Decimals, Pausable", async () => {
  const [burnable, capped, decimals, pausable] = await deployAll([
    ["ERC20BurnableMock", ["Burn", "BRN", wallet.address, 1000n]],
    ["ERC20CappedMock", ["Cap", "CAP", 1000n]],
    ["ERC20DecimalsMock", ["Dec", "DEC", 6]],
    ["ERC20PausableMock", ["Pause", "PSE", wallet.address, 1000n]],
  ]);

  await sendAll([
    [burnable, "burn", [100n]],
    [burnable, "approve", [other.address, 50n]],
  ]);
  await send(burnable, "burnFrom", [wallet.address, 50n], { signer: other });
  assert.equal(await call(burnable, "totalSupply"), 850n);
  await expectRevert(burnable, "burnFrom", [wallet.address, 1n], "ERC20: burn amount exceeds allowance", { from: other });

  assert.equal(await call(capped, "cap"), 1000n);
  await send(capped, "mint", [wallet.address, 1000n]);
  await expectRevert(capped, "mint", [wallet.address, 1n], "ERC20Capped: cap exceeded");
  await expectDeployRevert("ERC20CappedMock", ["Cap", "CAP", 0n], "ERC20Capped: cap is 0");

  assert.equal(BigInt(await call(decimals, "decimals")), 6n);

  await send(pausable, "pause");
  await expectRevert(pausable, "transfer", [other.address, 1n], "ERC20Pausable: token transfer while paused");
  await expectRevert(pausable, "mint", [other.address, 1n], "ERC20Pausable: token transfer while paused");
  await send(pausable, "unpause");
  await send(pausable, "transfer", [other.address, 1n]);
  assert.equal(await call(pausable, "balanceOf", [other.address]), 1n);
});

test("ERC20Snapshot", async () => {
  const token = await deploy("ERC20SnapshotMock", ["Snap", "SNP", wallet.address, 1000n]);
  await expectRevert(token, "balanceOfAt", [wallet.address, 0n], "ERC20Snapshot: id is 0");
  await expectRevert(token, "totalSupplyAt", [1n], "ERC20Snapshot: nonexistent id");

  const first = await send(token, "snapshot");
  expectEvent(first, token, "Snapshot", [1n]);
  const holder = randomAddress();
  await sendAll([
    [token, "transfer", [holder, 300n]],
    [token, "mint", [holder, 50n]],
    [token, "snapshot"],
    [token, "burn", [wallet.address, 100n]],
  ]);
  assert.equal(await call(token, "balanceOfAt", [wallet.address, 1n]), 1000n);
  assert.equal(await call(token, "balanceOfAt", [holder, 1n]), 0n);
  assert.equal(await call(token, "totalSupplyAt", [1n]), 1000n);
  assert.equal(await call(token, "balanceOfAt", [holder, 2n]), 350n);
  assert.equal(await call(token, "totalSupplyAt", [2n]), 1050n);
  assert.equal(await call(token, "totalSupply"), 950n);
});

test("SafeERC20", async () => {
  const [falseToken, trueToken, noReturnToken] = await deployAll([
    ["ERC20ReturnFalseMock"],
    ["ERC20ReturnTrueMock"],
    ["ERC20NoReturnMock"],
  ]);
  const [withFalse, withTrue, withNoReturn, withEOA] = await deployAll([
    ["SafeERC20Wrapper", [falseToken.target]],
    ["SafeERC20Wrapper", [trueToken.target]],
    ["SafeERC20Wrapper", [noReturnToken.target]],
    ["SafeERC20Wrapper", [randomAddress()]],
  ]);

  for (const fn of ["transfer", "transferFrom"]) {
    await expectRevert(withFalse, fn, [], "SafeERC20: ERC20 operation did not succeed");
    await expectRevert(withEOA, fn, [], "Address: call to non-contract");
    await call(withTrue, fn);
    await call(withNoReturn, fn);
  }
  await expectRevert(withFalse, "approve", [0n], "SafeERC20: ERC20 operation did not succeed");

  for (const wrapper of [withTrue, withNoReturn]) {
    await call(wrapper, "approve", [100n]);
    await send(wrapper, "setAllowance", [100n]);
    await expectRevert(wrapper, "approve", [20n], "SafeERC20: approve from non-zero to non-zero allowance");
    await call(wrapper, "approve", [0n]);
    await call(wrapper, "increaseAllowance", [50n]);
    await call(wrapper, "decreaseAllowance", [50n]);
    await expectRevert(wrapper, "decreaseAllowance", [200n], "SafeERC20: decreased allowance below zero");
  }
});

test("ERC20PresetMinterPauser and ERC20PresetFixedSupply", async () => {
  const [preset, fixed] = await deployAll([
    ["ERC20PresetMinterPauser", ["Preset", "PRE"]],
    ["ERC20PresetFixedSupply", ["Fixed", "FIX", 500n, other.address]],
  ]);
  assert.equal(await call(fixed, "balanceOf", [other.address]), 500n);
  assert.equal(await call(fixed, "totalSupply"), 500n);

  const MINTER_ROLE = qc.id("MINTER_ROLE");
  assert.equal(await call(preset, "hasRole", [MINTER_ROLE, wallet.address]), true);
  assertAddress(await call(preset, "getRoleMember", [MINTER_ROLE, 0n]), wallet.address);
  await expectRevert(preset, "mint", [other.address, 1n], "ERC20PresetMinterPauser: must have minter role to mint", {
    from: other,
  });
  await expectRevert(preset, "pause", [], "ERC20PresetMinterPauser: must have pauser role to pause", { from: other });

  await sendAll([
    [preset, "mint", [other.address, 1000n]],
    [preset, "pause"],
  ]);
  await expectRevert(preset, "transfer", [wallet.address, 1n], "ERC20Pausable: token transfer while paused", {
    from: other,
  });
  await send(preset, "unpause");
  await send(preset, "burn", [400n], { signer: other });
  assert.equal(await call(preset, "balanceOf", [other.address]), 600n);
});
