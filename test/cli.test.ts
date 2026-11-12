import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../bin/stakeclock.ts';
import { fixture, replay } from './helpers.ts';

async function run(argv: string[], ...tapes: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const r = replay(...tapes.map(fixture));
  const code = await main(argv, {
    out: (s) => out.push(s), err: (s) => err.push(s), fetch: r.fetch, now: () => new Date('2026-11-12T07:47:31Z'),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), calls: r.calls };
}

test('stakeclock <address> prints the statement', async () => {
  const r = await run(['tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N'], 'rpc-queue');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N {2}mainnet, block 15780257, cycle 1411/);
  assert.match(r.out, /unstaked, frozen +29,339\.40498 tez/);
});

test('--json is parseable and keeps mutez exact as strings', async () => {
  const r = await run(['status', 'tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N', '--json'], 'rpc-queue');
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.staked, '8121119573493');
  assert.equal(j.requests.length, 4);
  assert.equal(j.requests[0].finalizableFrom, 1412);
  assert.equal(j.node, 'https://rpc.tzkt.io/mainnet');
});

test('history and network subcommands', async () => {
  const h = await run(['history', 'tz1cg93LEsvZ7Uy64SkXpwAL7NUMZCwgZPxp', '--limit', '10'], 'tzkt-history');
  assert.equal(h.code, 0, h.err);
  assert.match(h.out, /unstake +21,144\.535475 tez +1409 +HiTEZ +delegate changed +oo4vwncP/);
  const n = await run(['network', '--cycles', '30', '--csv'], 'tzkt-network');
  assert.equal(n.code, 0, n.err);
  assert.equal(n.out.split('\n').length, 31);
});

test('a mistyped address fails before any request', async () => {
  const r = await run(['tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5M']);
  assert.equal(r.code, 1);
  assert.match(r.err, /checksum mismatch/);
  assert.equal(r.calls.length, 0);
});

test('usage errors exit 2, network errors exit 1 with the reason', async () => {
  assert.equal((await run([])).code, 2);
  assert.equal((await run(['--bogus'])).code, 2);
  const unknown = await run(['tz1burnburnburnburnburnburnburjAYjjX', '--network', 'ghostnet']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown network "ghostnet"/);
  const down = await run(['tz1burnburnburnburnburnburnburjAYjjX', '--rpc', 'https://down.example']);
  assert.equal(down.code, 1);
  assert.match(down.err, /no RPC node answered[\s\S]*down\.example/);
  const badLimit = await run(['history', 'tz1burnburnburnburnburnburnburjAYjjX', '--limit', '0']);
  assert.equal(badLimit.code, 1);
  assert.match(badLimit.err, /--limit must be a positive whole number/);
});
