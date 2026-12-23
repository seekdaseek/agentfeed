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
