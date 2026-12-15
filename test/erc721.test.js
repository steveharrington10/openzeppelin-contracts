// ERC721 (with enumerable owners), its extensions, receivers and preset.
// Upstream ERC721 stored owners in an EnumerableMap that truncated addresses
// to 20 bytes; ownerOf must return the full 32-byte QuantumCoin address.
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
  assertAddress,
  newFundedWallets,
  randomAddress,
  ZERO_ADDRESS,
} = require("./helpers");

const RECEIVER_MAGIC = "0x150b7a02";
const SAFE_TRANSFER = "safeTransferFrom(address,address,uint256)";
const SAFE_TRANSFER_DATA = "safeTransferFrom(address,address,uint256,bytes)";

let wallet, owner, operator;
before(async () => {
  ({ wallet } = await getContext());
  [owner, operator] = await newFundedWallets(2);
});

test("ERC721: mint, ownerOf, enumeration, metadata", async () => {
  const token = await deploy("ERC721Mock", ["Non Fungible Token", "NFT"]);
  const holder = randomAddress();
  const mint = await send(token, "mint", [holder, 5042n]);
  expectEvent(mint, token, "Transfer", [ZERO_ADDRESS, holder, 5042n]);
  await sendAll([
    [token, "mint", [holder, 79217n]],
    [token, "mint", [owner.address, 1n]],
  ]);

  assertAddress(await call(token, "ownerOf", [5042n]), holder, "ownerOf must keep the full 32-byte address");
  assertAddress(await call(token, "ownerOf", [1n]), owner.address);
  assert.equal(await call(token, "balanceOf", [holder]), 2n);
  assert.equal(await call(token, "totalSupply"), 3n);
  assert.deepEqual(
    [await call(token, "tokenOfOwnerByIndex", [holder, 0n]), await call(token, "tokenOfOwnerByIndex", [holder, 1n])].sort(),
    [5042n, 79217n].sort()
  );
  assert.equal(await call(token, "tokenByIndex", [2n]), 1n);

  await expectRevert(token, "mint", [holder, 5042n], "ERC721: token already minted");
  await expectRevert(token, "mint", [ZERO_ADDRESS, 9n], "ERC721: mint to the zero address");
  await expectRevert(token, "ownerOf", [9n], "ERC721: owner query for nonexistent token");
  await expectRevert(token, "balanceOf", [ZERO_ADDRESS], "ERC721: balance query for the zero address");

  assert.equal(await call(token, "name"), "Non Fungible Token");
  assert.equal(await call(token, "tokenURI", [1n]), "");
  await sendAll([
    [token, "setBaseURI", ["https://api.example.com/v1/"]],
    [token, "setTokenURI", [1n, "token.json"]],
  ]);
  assert.equal(await call(token, "tokenURI", [1n]), "https://api.example.com/v1/token.json");
  assert.equal(await call(token, "tokenURI", [5042n]), "https://api.example.com/v1/5042");
  await expectRevert(token, "tokenURI", [9n], "ERC721Metadata: URI query for nonexistent token");
});

test("ERC721: approvals and transfers between 32-byte accounts", async () => {
  const token = await deploy("ERC721Mock", ["NFT", "NFT"]);
  await sendAll([
    [token, "mint", [owner.address, 1n]],
    [token, "mint", [owner.address, 2n]],
  ]);
  const recipient = randomAddress();

  await expectRevert(token, "transferFrom", [owner.address, recipient, 1n], "ERC721: transfer caller is not owner nor approved", {
    from: operator,
  });
  await expectRevert(token, "approve", [owner.address, 1n], "ERC721: approval to current owner", { from: owner });

  const approve = await send(token, "approve", [operator.address, 1n], { signer: owner });
  expectEvent(approve, token, "Approval", [owner.address, operator.address, 1n]);
  assertAddress(await call(token, "getApproved", [1n]), operator.address);

  await send(token, "transferFrom", [owner.address, recipient, 1n], { signer: operator });
  assertAddress(await call(token, "ownerOf", [1n]), recipient);
  assertAddress(await call(token, "getApproved", [1n]), ZERO_ADDRESS, "approval cleared on transfer");
  assert.equal(await call(token, "balanceOf", [owner.address]), 1n);
  assert.equal(await call(token, "tokenOfOwnerByIndex", [recipient, 0n]), 1n);

  const approveAll = await send(token, "setApprovalForAll", [operator.address, true], { signer: owner });
  expectEvent(approveAll, token, "ApprovalForAll", [owner.address, operator.address, true]);
  assert.equal(await call(token, "isApprovedForAll", [owner.address, operator.address]), true);
  await expectRevert(token, "setApprovalForAll", [owner.address, true], "ERC721: approve to caller", { from: owner });
  await expectRevert(token, "transferFrom", [owner.address, ZERO_ADDRESS, 2n], "ERC721: transfer to the zero address", {
    from: operator,
  });
  await expectRevert(token, "transferFrom", [recipient, owner.address, 2n], "ERC721: transfer of token that is not own", {
    from: operator,
  });
  await send(token, "transferFrom", [owner.address, operator.address, 2n], { signer: operator });
  assertAddress(await call(token, "ownerOf", [2n]), operator.address);
});

test("ERC721: safe transfers check IERC721Receiver", async () => {
  const [token, good, reverting, wrongValue] = await deployAll([
    ["ERC721Mock", ["NFT", "NFT"]],
    ["ERC721ReceiverMock", [RECEIVER_MAGIC, false]],
    ["ERC721ReceiverMock", [RECEIVER_MAGIC, true]],
    ["ERC721ReceiverMock", ["0x00000042", false]],
  ]);
  const nonReceiver = await deploy("CallReceiverMock");
  await sendAll([
    [token, "mint", [wallet.address, 1n]],
    [token, "mint", [wallet.address, 2n]],
  ]);

  const receipt = await send(token, SAFE_TRANSFER_DATA, [wallet.address, good.target, 1n, "0x42"]);
  const received = expectEvent(receipt, good, "Received", [wallet.address, wallet.address, 1n]);
  assert.equal(String(received.args[3]).toLowerCase(), "0x42");
  assertAddress(await call(token, "ownerOf", [1n]), good.target);

  await expectRevert(token, SAFE_TRANSFER, [wallet.address, reverting.target, 2n], "ERC721ReceiverMock: reverting");
  await expectRevert(token, SAFE_TRANSFER, [wallet.address, wrongValue.target, 2n], "ERC721: transfer to non ERC721Receiver implementer");
  await expectRevert(token, SAFE_TRANSFER, [wallet.address, nonReceiver.target, 2n], "ERC721: transfer to non ERC721Receiver implementer");
  // A plain account accepts safe transfers.
  const eoa = randomAddress();
  await send(token, SAFE_TRANSFER, [wallet.address, eoa, 2n]);
  assertAddress(await call(token, "ownerOf", [2n]), eoa);

  await expectRevert(token, "safeMint(address,uint256)", [reverting.target, 3n], "ERC721ReceiverMock: reverting");
  await send(token, "safeMint(address,uint256)", [good.target, 3n]);
  assertAddress(await call(token, "ownerOf", [3n]), good.target);
});

test("ERC721 extensions: Burnable, Pausable", async () => {
  const [burnable, pausable] = await deployAll([
    ["ERC721BurnableMock", ["Burn", "BRN"]],
    ["ERC721PausableMock", ["Pause", "PSE"]],
  ]);
  await sendAll([
    [burnable, "mint", [owner.address, 1n]],
    [pausable, "mint", [wallet.address, 1n]],
    [pausable, "pause"],
  ]);
  await expectRevert(burnable, "burn", [1n], "ERC721Burnable: caller is not owner nor approved");
  expectEvent(await send(burnable, "burn", [1n], { signer: owner }), burnable, "Transfer", [owner.address, ZERO_ADDRESS, 1n]);
  assert.equal(await call(burnable, "totalSupply"), 0n);
  await expectRevert(burnable, "ownerOf", [1n], "ERC721: owner query for nonexistent token");

  await expectRevert(pausable, "transferFrom", [wallet.address, owner.address, 1n], "ERC721Pausable: token transfer while paused");
  await expectRevert(pausable, "mint", [wallet.address, 2n], "ERC721Pausable: token transfer while paused");
  await send(pausable, "unpause");
  await send(pausable, "transferFrom", [wallet.address, owner.address, 1n]);
  assertAddress(await call(pausable, "ownerOf", [1n]), owner.address);
});

test("ERC721PresetMinterPauserAutoId", async () => {
  const preset = await deploy("ERC721PresetMinterPauserAutoId", ["Preset", "PRE", "https://token/"]);
  const holder = randomAddress();
  await sendAll([
    [preset, "mint", [holder]],
    [preset, "mint", [owner.address]],
  ]);
  assertAddress(await call(preset, "ownerOf", [0n]), holder);
  assertAddress(await call(preset, "ownerOf", [1n]), owner.address);
  assert.equal(await call(preset, "tokenURI", [1n]), "https://token/1");
  await expectRevert(preset, "mint", [holder], "ERC721PresetMinterPauserAutoId: must have minter role to mint", { from: owner });
  await send(preset, "pause");
  await expectRevert(preset, "transferFrom", [owner.address, holder, 1n], "ERC721Pausable: token transfer while paused", {
    from: owner,
  });
  await send(preset, "unpause");
  await send(preset, "burn", [1n], { signer: owner });
  assert.equal(await call(preset, "totalSupply"), 1n);
});
