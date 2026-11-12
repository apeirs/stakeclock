import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rpc, parseConstants } from '../src/rpc.ts';
import { getJson, HttpError, type Fetch } from '../src/http.ts';
import { fixture, rebase, replay, MAINNET } from './helpers.ts';

const QUEUE = 'tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N';

test('every read after the header is pinned to the head block hash', async () => {
  const r = replay(fixture('rpc-queue'));
  const s = await new Rpc([MAINNET], { fetch: r.fetch }).snapshot(QUEUE);
  assert.equal(r.calls[0], `${MAINNET}/chains/main/blocks/head/header`);
  const rest = r.calls.slice(1).filter((u) => !/\/blocks\/\d+\/header$/.test(u));
  assert.ok(rest.length >= 5);
  for (const u of rest) assert.ok(u.includes(`/blocks/${s.head.hash}/`), u);
});

test('reads go one at a time (public nodes answer 429 to bursts)', async () => {
  const r = replay(fixture('rpc-queue'));
  await new Rpc([MAINNET], { fetch: r.fetch }).snapshot(QUEUE);
  assert.equal(r.maxInFlight, 1);
});

test('a dead node is skipped and the whole snapshot comes from the next one', async () => {
  const other = 'https://mainnet.example';
  const r = replay(rebase(fixture('rpc-queue'), MAINNET, other));
  const s = await new Rpc(['https://dead.example', other], { fetch: r.fetch }).snapshot(QUEUE);
  assert.equal(s.node, other);
  assert.equal(s.staked, 8121119573493n);
});

test('a 5xx mid-snapshot moves to the next node', async () => {
  const tape = fixture('rpc-queue');
  const broken = { ...tape };
  const k = Object.keys(broken).find((u) => u.endsWith('/unstake_requests'))!;
  broken[k] = { $status: 502 };
  const other = 'https://mainnet.example';
  const r = replay(broken, rebase(tape, MAINNET, other));
  const s = await new Rpc([MAINNET, other], { fetch: r.fetch }).snapshot(QUEUE);
  assert.equal(s.node, other);
});

test('a 404 is an answer, not a reason to try another node', async () => {
  const tape = fixture('rpc-queue');
  const k = Object.keys(tape).find((u) => u.endsWith(QUEUE))!;
  const r = replay({ ...tape, [k]: { $status: 404 } });
  await assert.rejects(new Rpc([MAINNET, 'https://never.example'], { fetch: r.fetch }).snapshot(QUEUE), /HTTP 404/);
  assert.ok(!r.calls.some((u) => u.startsWith('https://never.example')));
});

test('when every node fails, the error lists each one', async () => {
  const r = replay({});
  await assert.rejects(new Rpc(['https://a.example', 'https://b.example'], { fetch: r.fetch }).snapshot(QUEUE),
    (e: Error) => /no RPC node answered/.test(e.message) && /a\.example/.test(e.message) && /b\.example/.test(e.message));
});

test('a 429 is retried once on the same node', async () => {
  let n = 0;
  const f: Fetch = async () => (++n === 1
    ? new Response('<html>429</html>', { status: 429, headers: { 'retry-after': '1' } })
    : new Response('"42"', { status: 200 }));
  assert.equal(await getJson<string>('https://x.example/a', { fetch: f, retryDelayMs: 0 }), '42');
  assert.equal(n, 2);
});

test('HTML error pages stay out of messages; timeouts say so', async () => {
  const html: Fetch = async () => new Response('<html><body>bad gateway</body></html>', { status: 502 });
  await assert.rejects(getJson('https://x.example/a', { fetch: html }), (e: HttpError) =>
    e.status === 502 && e.retryable && !e.message.includes('<html>'));
  const slow: Fetch = (_u, init) => new Promise((_res, rej) => {
    init?.signal?.addEventListener('abort', () => rej(init.signal!.reason));
  });
  await assert.rejects(getJson('https://x.example/a', { fetch: slow, timeoutMs: 20 }), (e: HttpError) =>
    e.status === 0 && /timed out/.test(e.message));
});

test('constants: a protocol without unstake_finalization_delay is refused, not guessed', () => {
  const c = { blocks_per_cycle: 14400, minimal_block_delay: '6', consensus_rights_delay: 2 };
  assert.throws(() => parseConstants(c), /unstake_finalization_delay/);
  assert.equal(parseConstants({ ...c, unstake_finalization_delay: 3 }).unstakeFinalizationDelay, 3);
  assert.equal(parseConstants({ ...c, unstake_finalization_delay: 3 }).minimalBlockDelay, 6);
});
