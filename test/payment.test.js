// Escrow, ConditionalEscrow, RefundEscrow, PullPayment and PaymentSplitter,
// paying native coin to 32-byte QuantumCoin addresses.
const { test, before } = require("node:test");
const {
  assert,
  getContext,
  deploy,
  deployAll,
  send,
  sendAll,
  sendValue,
  call,
  expectRevert,
  expectDeployRevert,
  expectEvent,
  assertAddress,
  balanceOf,
  newFundedWallets,
  randomAddress,
  ZERO_ADDRESS,
} = require("./helpers");

let wallet, other;
before(async () => {
  ({ wallet } = await getContext());
  [other] = await newFundedWallets(1);
});

test("Escrow", async () => {
  const escrow = await deploy("Escrow");
  const payee = randomAddress();
  const deposit = await send(escrow, "deposit", [payee], { value: 1000n });
  expectEvent(deposit, escrow, "Deposited", [payee, 1000n]);
  await send(escrow, "deposit", [payee], { value: 500n });
  assert.equal(await call(escrow, "depositsOf", [payee]), 1500n);
  assert.equal(await balanceOf(escrow.target), 1500n);
  await expectRevert(escrow, "deposit", [payee], "Ownable: caller is not the owner", { from: other, value: 1n });
  await expectRevert(escrow, "withdraw", [payee], "Ownable: caller is not the owner", { from: other });

  const withdraw = await send(escrow, "withdraw", [payee]);
  expectEvent(withdraw, escrow, "Withdrawn", [payee, 1500n]);
  assert.equal(await balanceOf(payee), 1500n);
  assert.equal(await call(escrow, "depositsOf", [payee]), 0n);
});

test("ConditionalEscrow", async () => {
  const escrow = await deploy("ConditionalEscrowMock");
  const payee = randomAddress();
  await sendAll([
    [escrow, "deposit", [payee], { value: 100n }],
    [escrow, "setAllowed", [payee, false]],
  ]);
  await expectRevert(escrow, "withdraw", [payee], "ConditionalEscrow: payee is not allowed to withdraw");
  await send(escrow, "setAllowed", [payee, true]);
  await send(escrow, "withdraw", [payee]);
  assert.equal(await balanceOf(payee), 100n);
});

test("RefundEscrow", async () => {
  await expectDeployRevert("RefundEscrow", [ZERO_ADDRESS], "RefundEscrow: beneficiary is the zero address");
  const beneficiary = randomAddress();
  const [closing, refunding] = await deployAll([
    ["RefundEscrow", [beneficiary]],
    ["RefundEscrow", [beneficiary]],
  ]);
  const refundee = randomAddress();
  assertAddress(await call(closing, "beneficiary"), beneficiary);
  assert.equal(BigInt(await call(closing, "state")), 0n);

  await sendAll([
    [closing, "deposit", [refundee], { value: 300n }],
    [refunding, "deposit", [refundee], { value: 200n }],
  ]);
  await expectRevert(closing, "beneficiaryWithdraw", [], "RefundEscrow: beneficiary can only withdraw while closed");

  expectEvent(await send(closing, "close"), closing, "RefundsClosed");
  await expectRevert(closing, "deposit", [refundee], "RefundEscrow: can only deposit while active", { value: 1n });
  await expectRevert(closing, "withdraw", [refundee], "ConditionalEscrow: payee is not allowed to withdraw");
  await send(closing, "beneficiaryWithdraw", [], { signer: other });
  assert.equal(await balanceOf(beneficiary), 300n);

  expectEvent(await send(refunding, "enableRefunds"), refunding, "RefundsEnabled");
  await expectRevert(refunding, "close", [], "RefundEscrow: can only close while active");
  await send(refunding, "withdraw", [refundee]);
  assert.equal(await balanceOf(refundee), 200n);
});

test("PullPayment", async () => {
  const pull = await deploy("PullPaymentMock", [], { value: 1000n });
  const payee = randomAddress();
  await sendAll([
    [pull, "callTransfer", [payee, 300n]],
    [pull, "callTransfer", [payee, 200n]],
  ]);
  assert.equal(await call(pull, "payments", [payee]), 500n);
  await send(pull, "withdrawPayments", [payee], { signer: other });
  assert.equal(await balanceOf(payee), 500n);
  assert.equal(await call(pull, "payments", [payee]), 0n);
});

test("PaymentSplitter", async () => {
  const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
  await expectDeployRevert("PaymentSplitter", [[], []], "PaymentSplitter: no payees");
  await expectDeployRevert("PaymentSplitter", [[a, b], [1n]], "PaymentSplitter: payees and shares length mismatch");
  await expectDeployRevert("PaymentSplitter", [[a, a], [1n, 1n]], "PaymentSplitter: account already has shares");
  await expectDeployRevert("PaymentSplitter", [[a, ZERO_ADDRESS], [1n, 1n]], "PaymentSplitter: account is the zero address");
  await expectDeployRevert("PaymentSplitter", [[a, b], [1n, 0n]], "PaymentSplitter: shares are 0");

  const splitter = await deploy("PaymentSplitter", [[a, b, c], [20n, 10n, 70n]]);
  assert.equal(await call(splitter, "totalShares"), 100n);
  assertAddress(await call(splitter, "payee", [1n]), b);
  assert.equal(await call(splitter, "shares", [c]), 70n);

  const received = await sendValue(splitter.target, 10_000n);
  expectEvent(received, splitter, "PaymentReceived", [wallet.address, 10_000n]);
  await expectRevert(splitter, "release", [randomAddress()], "PaymentSplitter: account has no shares");

  await sendAll([
    [splitter, "release", [a]],
    [splitter, "release", [b]],
    [splitter, "release", [c]],
  ]);
  assert.equal(await balanceOf(a), 2000n);
  assert.equal(await balanceOf(b), 1000n);
  assert.equal(await balanceOf(c), 7000n);
  assert.equal(await call(splitter, "totalReleased"), 10_000n);
  await expectRevert(splitter, "release", [a], "PaymentSplitter: account is not due payment");
});
