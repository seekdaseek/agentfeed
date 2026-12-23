'use strict';
// R41 (23 Dec 2026): 9 Solana payments refused invalid_exact_solana_payload_unknown_instruction by CDP (14 to 17 Dec). CDP /verify, asked with unfunded throwaway keys on 23 Dec,
// takes Lighthouse assertions and gives unknown_instruction for any other extra instruction (ATA create, SetLoadedAccountsDataSizeLimit, RequestHeapFrame, System transfer).
// Part 1 reproduces that split offline with @x402/svm's own facilitator, VERIFY ONLY. It is the library's rule, not CDP's service: the reason strings differ.
// Part 2: a refused Solana payment's audit row names the instruction count and the program IDs, and nothing else of the transaction.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const kit = require('@solana/kit');
const { ExactSvmScheme } = require('@x402/svm/exact/facilitator');
const { makeRefusalRecorder } = require('../lib/refusals');

const P = {
  cb: 'ComputeBudget111111111111111111111111111111', tok: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ata: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', lh: 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', sys: '11111111111111111111111111111111',
  other: 'Stake11111111111111111111111111111111111111',
};
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', PAY_TO = '4a8o45skRPcyjAdyR8yES215Swvh8uTpZD6KLarhxCJ7', SOL = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const le = (n, len) => { const b = Buffer.alloc(len); let v = BigInt(n); for (let i = 0; i < len; i++) { b[i] = Number(v & 255n); v >>= 8n; } return b; };
const ix = (programAddress, data, accounts = []) => ({ programAddress, data: new Uint8Array(Buffer.concat(data)), accounts });

async function world() {
  const me = await kit.generateKeyPairSigner(), feePayer = (await kit.generateKeyPairSigner()).address;
  const enc = kit.getAddressEncoder();
  const ataOf = async (owner) => (await kit.getProgramDerivedAddress({ programAddress: P.ata, seeds: [enc.encode(owner), enc.encode(P.tok), enc.encode(USDC)] }))[0];
  const src = await ataOf(me.address), dst = await ataOf(PAY_TO);
  const limit = ix(P.cb, [le(2, 1), le(20000, 4)]), price = ix(P.cb, [le(3, 1), le(1, 8)]);
  const xfer = ix(P.tok, [le(12, 1), le(1000, 8), le(6, 1)], [{ address: src, role: 1 }, { address: USDC, role: 0 }, { address: dst, role: 1 }, { address: me.address, role: 2, signer: me }]);
  const memo = ix(P.memo, [Buffer.from('0011223344556677')]);
  const lighthouse = (disc = 5) => ix(P.lh, [le(disc, 1), le(0, 1), le(0, 1), le(0, 8), le(4, 1)], [{ address: me.address, role: 0 }]);
  const extra = {
    ata: ix(P.ata, [le(1, 1)], [{ address: me.address, role: 3, signer: me }, { address: dst, role: 1 }, { address: PAY_TO, role: 0 }, { address: USDC, role: 0 }, { address: P.sys, role: 0 }, { address: P.tok, role: 0 }]),
    loaded: ix(P.cb, [le(4, 1), le(200000, 4)]),
    heap: ix(P.cb, [le(1, 1), le(32768, 4)]),
    system: ix(P.sys, [le(2, 4), le(0, 8)], [{ address: me.address, role: 3, signer: me }, { address: PAY_TO, role: 1 }]),
    other: ix(P.other, [le(0, 1)]),
  };
  const build = async (list, version = 0) => {
    let m = kit.createTransactionMessage({ version });
    m = kit.setTransactionMessageFeePayer(feePayer, m);
    m = kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM', lastValidBlockHeight: 1n }, m);
    m = kit.appendTransactionMessageInstructions(list, m);
    return kit.getBase64EncodedWireTransaction(await kit.partiallySignTransactionMessageWithSigners(m));
  };
  return { feePayer, limit, price, xfer, memo, lighthouse, extra, build };
}

function verifier(feePayer) {
  const calls = { simulate: 0, send: 0 };
  const signer = {
    getAddresses: () => [feePayer],
    signTransaction: async (tx) => tx,
    simulateTransaction: async () => { calls.simulate++; },
    sendTransaction: async () => { calls.send++; throw new Error('this test never settles'); },
    confirmTransaction: async () => { calls.send++; throw new Error('this test never settles'); },
  };
  const scheme = new ExactSvmScheme(signer);
  const req = { scheme: 'exact', network: SOL, amount: '1000', asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { feePayer } };
  return { calls, verify: (transaction) => scheme.verify({ x402Version: 2, accepted: req, payload: { transaction } }, req) };
}

test('verify only: a payment with Lighthouse assertions added passes; a Lighthouse memory write does not', async () => {
  const w = await world(), v = verifier(w.feePayer);
  const plain = await v.verify(await w.build([w.limit, w.price, w.xfer, w.memo]));
  assert.equal(plain.isValid, true, JSON.stringify(plain));
  const guarded = await v.verify(await w.build([w.limit, w.price, w.xfer, w.memo, w.lighthouse(), w.lighthouse()]));
  assert.equal(guarded.isValid, true, JSON.stringify(guarded));
  const bad = await v.verify(await w.build([w.limit, w.price, w.xfer, w.memo, w.lighthouse(0)]));
  assert.equal(bad.isValid, false); assert.match(bad.invalidReason, /invalid_lighthouse_instruction/);
  assert.equal(v.calls.send, 0);
});

test('verify only: any other extra instruction is an unknown instruction', async () => {
  const w = await world(), v = verifier(w.feePayer);
  for (const [name, extra] of Object.entries(w.extra)) {
    const r = await v.verify(await w.build([w.limit, w.price, extra, w.xfer, w.memo]));
    assert.equal(r.isValid, false, name); assert.match(r.invalidReason, /unknown_instruction/, `${name}: ${r.invalidReason}`);
  }
  assert.equal(v.calls.send, 0);
});

// ---- the audit row
async function refusedRow(transaction, network = SOL) {
  const rows = [], app = express();
  app.use(makeRefusalRecorder({ logCall: (r) => rows.push(r), PRICES: { 'GET /api/price': { usd: 0.001, tool: 'get_spot', desc: 'price' } } }));
  app.use((_req, res) => {
    res.setHeader('PAYMENT-REQUIRED', Buffer.from(JSON.stringify({ x402Version: 2, error: 'invalid_exact_svm_payload_transaction_instructions: invalid_exact_solana_payload_unknown_instruction', accepts: [] })).toString('base64'));
    res.status(402).json({});
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const header = Buffer.from(JSON.stringify({ x402Version: 2, accepted: { scheme: 'exact', network, asset: USDC, amount: '1000', payTo: PAY_TO, maxTimeoutSeconds: 300 }, resource: { url: 'https://h/api/price' }, payload: { transaction } })).toString('base64');
  await (await fetch(`http://127.0.0.1:${server.address().port}/api/price`, { headers: { 'payment-signature': header } })).text();
  await new Promise((r) => setTimeout(r, 30));
  server.close();
  assert.equal(rows.length, 1);
  return rows[0].error_msg;
}

test('a refused Solana payment row names the instruction count and the programs, inside the 500 characters the table keeps, and nothing else of the transaction', async () => {
  const w = await world();
  const transaction = await w.build([w.limit, w.price, w.extra.ata, w.xfer, w.memo, w.lighthouse(), w.extra.system, w.extra.other]);
  const msg = await refusedRow(transaction);
  assert.match(msg.slice(0, 500), /; tx ix=8 programs=ComputeBudget,ComputeBudget,AToken,Token,Memo,Lighthouse,System,Stake11111111111111111111111111111111111111; offered /);
  assert.ok(!msg.includes(transaction.slice(0, 40)));
  assert.ok(!msg.includes('0011223344556677'), 'no memo data');
});

test('a version 1 transaction is read the same way', async () => {
  const w = await world();
  assert.match(await refusedRow(await w.build([w.xfer, w.memo], 1)), /; tx ix=2 programs=Token,Memo; offered /);
});

test('a long transaction lists twelve programs and the true count; an unreadable one adds nothing', async () => {
  const w = await world();
  const msg = await refusedRow(await w.build([w.limit, w.price, w.xfer, ...Array(12).fill(w.memo)]));
  assert.match(msg, /; tx ix=15 programs=ComputeBudget,ComputeBudget,Token(,Memo){9},\+3; /);
  for (const junk of ['AAAA', 'not base64 !!', 12]) assert.ok(!(await refusedRow(junk)).includes('; tx ix='));
});

// ---- the hint: a field of the JSON body of a layout refusal, never a header, never on anything else (the real sanitizer and the real v1 body, in server.js's order)
const { sanitizeChallengeErrors } = require('../lib/refusals');
const { makeV1 } = require('../lib/x402v1');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const V2REQ = { scheme: 'exact', network: SOL, amount: '1000', asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { feePayer: 'FEEPAYER1' } };
const paid = { 'payment-signature': b64({ x402Version: 2, accepted: V2REQ, payload: { transaction: 'AAAA' } }) };
const CDP = (tail) => `invalid_exact_svm_payload_transaction_instructions: invalid_exact_solana_payload_${tail}`;

// reason: what the SDK put in the challenge. plain: what lib/x402v1.js sets when it refuses a v1 payment and falls through to the unpaid challenge.
async function answer({ reason = 'Payment required', plain = null, headers = {}, kinds = true, withSanitizer = true }) {
  const v1 = makeV1({});
  await v1.bind({ routes: {}, resourceServer: {}, facilitator: { getSupported: async () => ({ kinds: kinds ? [{ x402Version: 1, scheme: 'exact', network: 'solana', extra: { feePayer: 'V1FEEPAYER' } }] : [] }) } });
  const app = express();
  if (withSanitizer) app.use(sanitizeChallengeErrors);
  app.use(v1.challengeBody);
  app.get('/api/price', (req, res) => {
    if (plain) req.x402PlainReason = plain;
    res.setHeader('PAYMENT-REQUIRED', b64({ x402Version: 2, error: reason, resource: { url: 'https://h/api/price' }, accepts: [V2REQ] }));
    res.status(402).json({ error: 'Payment required' });
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/price`, { headers });
  const text = await r.text(), head = [...r.headers].filter(([k]) => k !== 'date' && k !== 'etag');
  server.close();
  return { status: r.status, text, body: JSON.parse(text), head, challenge: Buffer.from(r.headers.get('payment-required'), 'base64').toString() };
}

test('hint: each of the three layout refusals carries it in the body, under 300 characters, and in no header', async () => {
  for (const tail of ['unknown_instruction', 'transaction_instructions_order', 'invalid_lighthouse_instruction']) {
    for (const reason of [CDP(tail), `invalid_exact_svm_payload_${tail}`]) {
      const a = await answer({ reason, headers: paid });
      assert.equal(a.status, 402);
      assert.ok(a.body.hint && a.body.hint.length < 300, `${reason}: ${a.body.hint}`);
      for (const word of ['compute unit limit', 'compute unit price', 'TransferChecked', 'Memo', 'Lighthouse', 'Nothing else']) assert.ok(a.body.hint.includes(word), word);
      assert.equal(a.body.error, reason); assert.equal(a.body.x402Version, 1);
      assert.ok(!JSON.stringify(a.head).includes('TransferChecked') && !a.challenge.includes('hint'), 'not in a header');
    }
  }
});

test('hint: a refused v1 payment gets it too, and so does the bare stub body when no v1 kind is listed', async () => {
  const v1Refusal = await answer({ plain: `x402 v1 verification refused: ${CDP('unknown_instruction')}`, headers: paid });
  assert.ok(v1Refusal.body.hint, v1Refusal.text);
  const stub = await answer({ reason: CDP('unknown_instruction'), headers: paid, kinds: false });
  assert.ok(stub.body.hint, stub.text);
});

test('hint: not on any other refusal, and not on an unpaid challenge, which stays byte for byte what it was', async () => {
  for (const reason of ['invalid_exact_svm_payload_transaction_simulation_failed', 'invalid_exact_svm_payload_transaction_instructions', 'invalid_exact_svm_payload_transaction_fee_payer_transferring_funds', 'invalid_exact_evm_payload_signature', 'Payment required']) {
    assert.ok(!('hint' in (await answer({ reason, headers: paid })).body), reason);
  }
  for (const reason of ['Payment required', CDP('unknown_instruction')]) {
    const before = await answer({ reason, withSanitizer: false }), after = await answer({ reason });
    assert.equal(after.text, before.text); assert.deepEqual(after.head, before.head);
  }
});
