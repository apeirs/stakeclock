import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cycleStart, finalizableFrom, pace, statement } from '../src/clock.ts';
import { Rpc, type Snapshot } from '../src/rpc.ts';
import { fixture, replay, MAINNET } from './helpers.ts';

async function snap(name: string, address: string): Promise<Snapshot> {
  return new Rpc([MAINNET], { fetch: replay(fixture(`rpc-${name}`)).fetch }).snapshot(address);
}

const QUEUE = 'tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N';

test('finalizable from cycle N + unstake_finalization_delay + 1', () => {
  const c = { blocksPerCycle: 14400, minimalBlockDelay: 6, consensusRightsDelay: 2, unstakeFinalizationDelay: 3 };
  assert.equal(finalizableFrom(1407, c), 1411);
  assert.equal(finalizableFrom(1408, c), 1412);
});

test('the rule matches what mainnet listed at cycle 1411 (1407 ready, 1408..1411 frozen)', async () => {
  const ready = statement(await snap('ready', 'tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM'), 'mainnet');
  assert.equal(ready.head.cycle, 1411);
  assert.deepEqual(ready.requests.map((r) => [r.cycle, r.state]), [[1407, 'finalizable']]);
  const queue = statement(await snap('queue', QUEUE), 'mainnet');
  assert.deepEqual(queue.requests.map((r) => [r.cycle, r.finalizableFrom, r.state]),
    [[1408, 1412, 'frozen'], [1409, 1413, 'frozen'], [1410, 1414, 'frozen'], [1411, 1415, 'frozen']]);
});

test('earliest time equals the cycle start TzKT projects (6 s blocks)', async () => {
  const s = await snap('queue', QUEUE);
  // TzKT /v1/cycles/1412 at the same time: startTime 2026-11-12T19:50:43Z
  assert.equal(cycleStart(s.head, s.constants, 1412).toISOString(), '2026-11-12T19:50:43.000Z');
});

test('likely time uses the pace of the current cycle so far', async () => {
  const s = await snap('queue', QUEUE);
  // 7168 blocks between 2026-11-11T19:39:19Z and 2026-11-12T07:47:31Z = 43,692 s
  assert.equal(pace(s.head, s.constants), 43692 / 7168);
  const st = statement(s, 'mainnet');
  assert.equal(st.next?.cycle, 1408);
  // 7232 blocks to go at 6.0954 s = 44,082.1 s after the head
  assert.equal(st.next?.likely?.toISOString(), '2026-11-12T20:02:13.107Z');
  assert.ok(st.next!.likely! > st.next!.earliest!);
});

test('pace falls back to the minimum early in a cycle, and never goes below it', async () => {
  const s = await snap('queue', QUEUE);
  assert.equal(pace({ ...s.head, cyclePosition: 50 }, s.constants), 6);
  const fast = { ...s.head, cycleStartTimestamp: '2026-11-11T19:39:19Z', timestamp: '2026-11-11T19:49:19Z', cyclePosition: 200 };
  assert.equal(pace(fast, s.constants), 6);
});

test('totals: frozen and finalizable are summed from the requests', async () => {
  const queue = statement(await snap('queue', QUEUE), 'mainnet');
  assert.equal(queue.frozen, 1127716000n + 16929898980n + 5640400000n + 5641390000n);
  assert.equal(queue.finalizable, 0n);
  assert.equal(queue.staked, 8121119573493n);
  const ready = statement(await snap('ready', 'tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM'), 'mainnet');
  assert.equal(ready.finalizable, 53623355942n);
  assert.equal(ready.spendable, 3295020n);
  assert.equal(ready.next, null);
  assert.equal(ready.requests[0]?.likely, null);
});

test('an account that removed its delegate keeps the old one on its request', async () => {
  const st = statement(await snap('undelegated', 'tz1h5UnFghbrA9LTdfG62oVMXUKVuatbsxRL'), 'mainnet');
  assert.equal(st.delegate, null);
  assert.equal(st.staked, 0n); // staked_balance answered null
  assert.equal(st.requests[0]?.delegate, 'tz1P2Po7YM526ughEsRbY4oR9zaUPDZjxFrb');
});

test('an account that never staked has no requests', async () => {
  const st = statement(await snap('plain', 'tz1burnburnburnburnburnburnburjAYjjX'), 'mainnet');
  assert.deepEqual(st.requests, []);
  assert.equal(st.next, null);
});

test('if the node and the rule disagree, it says the protocol changed instead of guessing', async () => {
  const s = await snap('queue', QUEUE);
  const changed = { ...s, constants: { ...s.constants, unstakeFinalizationDelay: 1 } };
  assert.throws(() => statement(changed, 'mainnet'), /unstake rule has changed/);
});
