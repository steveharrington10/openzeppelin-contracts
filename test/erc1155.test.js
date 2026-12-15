// ERC1155, its receivers, extensions and preset.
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
  expectEvent,
  newFundedWallets,
  randomAddress,
  ZERO_ADDRESS,
  EMPTY_BYTES,
} = require("./helpers");

const RECEIVED = "0xf23a6e61";
const BATCH_RECEIVED = "0xbc197c81";
const URI = "https://token-cdn-domain/{id}.json";

let wallet, holder, operator;
before(async () => {
  ({ wallet } = await getContext());
  [holder, operator] = await newFundedWallets(2);
});

test("ERC1155: mint, balances, transfers and approvals", async () => {
  const token = await deploy("ERC1155Mock", [URI]);
  assert.equal(await call(token, "uri", [1n]), URI);
  const recipient = randomAddress();

  const mint = await send(token, "mint", [holder.address, 1n, 100n, EMPTY_BYTES]);
  expectEvent(mint, token, "TransferSingle", [wallet.address, ZERO_ADDRESS, holder.address, 1n, 100n]);
  await send(token, "mintBatch", [holder.address, [2n, 3n], [20n, 30n], EMPTY_BYTES]);

  assert.deepEqual(
    await call(token, "balanceOfBatch", [[holder.address, holder.address, holder.address, recipient], [1n, 2n, 3n, 1n]]),
    [100n, 20n, 30n, 0n]
  );
  await expectRevert(token, "balanceOf", [ZERO_ADDRESS, 1n], "ERC1155: balance query for the zero address");
  await expectRevert(token, "balanceOfBatch", [[holder.address], [1n, 2n]], "ERC1155: accounts and ids length mismatch");
  await expectRevert(token, "mint", [ZERO_ADDRESS, 1n, 1n, EMPTY_BYTES], "ERC1155: mint to the zero address");

  await expectRevert(
    token,
    "safeTransferFrom",
    [holder.address, recipient, 1n, 1n, EMPTY_BYTES],
    "ERC1155: caller is not owner nor approved",
    { from: operator }
  );
  await expectRevert(
    token,
    "safeTransferFrom",
    [holder.address, recipient, 1n, 101n, EMPTY_BYTES],
    "ERC1155: insufficient balance for transfer",
    { from: holder }
  );

  await send(token, "safeTransferFrom", [holder.address, recipient, 1n, 40n, EMPTY_BYTES], { signer: holder });
  assert.equal(await call(token, "balanceOf", [recipient, 1n]), 40n);

  const approval = await send(token, "setApprovalForAll", [operator.address, true], { signer: holder });
  expectEvent(approval, token, "ApprovalForAll", [holder.address, operator.address, true]);
  await expectRevert(token, "setApprovalForAll", [holder.address, true], "ERC1155: setting approval status for self", {
    from: holder,
  });
  await send(token, "safeBatchTransferFrom", [holder.address, recipient, [2n, 3n], [5n, 6n], EMPTY_BYTES], {
    signer: operator,
  });
  assert.deepEqual(await call(token, "balanceOfBatch", [[recipient, recipient], [2n, 3n]]), [5n, 6n]);

  await sendAll([
    [token, "burn", [holder.address, 1n, 60n]],
    [token, "burnBatch", [holder.address, [2n, 3n], [15n, 24n]]],
  ]);
  assert.deepEqual(await call(token, "balanceOfBatch", [[holder.address, holder.address, holder.address], [1n, 2n, 3n]]), [
    0n,
    0n,
    0n,
  ]);
  await expectRevert(token, "burn", [holder.address, 1n, 1n], "ERC1155: burn amount exceeds balance");
});

test("ERC1155: receivers", async () => {
  const [token, good, rejecting, reverting] = await deployAll([
    ["ERC1155Mock", [URI]],
    ["ERC1155ReceiverMock", [RECEIVED, false, BATCH_RECEIVED, false]],
    ["ERC1155ReceiverMock", ["0x00c0ffee", false, "0x00c0ffee", false]],
    ["ERC1155ReceiverMock", [RECEIVED, true, BATCH_RECEIVED, true]],
  ]);
  const nonReceiver = await deploy("CallReceiverMock");

  const receipt = await send(token, "mint", [good.target, 1n, 10n, "0xbeef"]);
  expectEvent(receipt, good, "Received", [wallet.address, ZERO_ADDRESS, 1n, 10n, "0xbeef"]);
  const batch = await send(token, "mintBatch", [good.target, [1n, 2n], [1n, 2n], EMPTY_BYTES]);
  expectEvent(batch, good, "BatchReceived", [wallet.address, ZERO_ADDRESS]);
  assert.equal(await call(token, "balanceOf", [good.target, 1n]), 11n);

  await expectRevert(token, "mint", [rejecting.target, 1n, 1n, EMPTY_BYTES], "ERC1155: ERC1155Receiver rejected tokens");
  await expectRevert(token, "mint", [reverting.target, 1n, 1n, EMPTY_BYTES], "ERC1155ReceiverMock: reverting on receive");
  await expectRevert(
    token,
    "mintBatch",
    [reverting.target, [1n], [1n], EMPTY_BYTES],
    "ERC1155ReceiverMock: reverting on batch receive"
  );
  await expectRevert(
    token,
    "mint",
    [nonReceiver.target, 1n, 1n, EMPTY_BYTES],
    "ERC1155: transfer to non ERC1155Receiver implementer"
  );
});

test("ERC1155 extensions and preset", async () => {
  const [burnable, pausable, preset] = await deployAll([
    ["ERC1155BurnableMock", [URI]],
    ["ERC1155PausableMock", [URI]],
    ["ERC1155PresetMinterPauser", [URI]],
  ]);
  await sendAll([
    [burnable, "mint", [holder.address, 1n, 10n, EMPTY_BYTES]],
    [pausable, "mint", [wallet.address, 1n, 10n, EMPTY_BYTES]],
    [pausable, "pause"],
    [preset, "mint", [holder.address, 7n, 70n, EMPTY_BYTES]],
  ]);

  await expectRevert(burnable, "burn", [holder.address, 1n, 1n], "ERC1155: caller is not owner nor approved");
  await send(burnable, "burn", [holder.address, 1n, 4n], { signer: holder });
  assert.equal(await call(burnable, "balanceOf", [holder.address, 1n]), 6n);

  await expectRevert(
    pausable,
    "safeTransferFrom",
    [wallet.address, holder.address, 1n, 1n, EMPTY_BYTES],
    "ERC1155Pausable: token transfer while paused"
  );

  assert.equal(await call(preset, "balanceOf", [holder.address, 7n]), 70n);
  await expectRevert(preset, "mint", [holder.address, 7n, 1n, EMPTY_BYTES], "ERC1155PresetMinterPauser: must have minter role to mint", {
    from: holder,
  });
  await send(preset, "pause");
  await expectRevert(
    preset,
    "safeTransferFrom",
    [holder.address, wallet.address, 7n, 1n, EMPTY_BYTES],
    "ERC1155Pausable: token transfer while paused",
    { from: holder }
  );
});
