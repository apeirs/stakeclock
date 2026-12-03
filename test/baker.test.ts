import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgePercent, limitText, power, stakeCapacity, terms } from '../src/baker.ts';
import { renderTerms } from '../src/format.ts';
import { Rpc } from '../src/rpc.ts';
import { main } from '../bin/stakeclock.ts';
import { fixture, rebase, replay, MAINNET } from './helpers.ts';

const QUEUED = 'tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8';
const OVER = 'tz1ffYUjwjduZkoquw8ryKRQaUjoWJviFVK6';
const CLOSED = 'tz1Zhv3RkfU2pHrmaiDyxp7kFZpZrUCu1CiF';
const NONE = 'tz1burnburnburnburnburnburnburjAYjjX';
const NOW = new Date('2026-12-03T14:17:00Z');

const snap = (name: string, address: string) =>
  new Rpc([MAINNET], { fetch: replay(fixture(name)).fetch }).baker(address);

test('rule check: the parts give the node\'s own baking power for every recorded baker', async () => {
  for (const [name, a] of [['baker-queued', QUEUED], ['baker-overstaked', OVER], ['baker-closed', CLOSED]] as const) {
    const s = await snap(name, a);
    assert.equal(power(s).bakingPower, s.bakingPower, name);
    assert.ok(terms(s, 'mainnet').ruleCheck, name);
  }
});

test('overstaked: stake over own × limit is counted as delegated', async () => {
  const t = terms(await snap('baker-overstaked', OVER), 'mainnet');
  assert.equal(t.limit, 9);
  assert.equal(t.capacity, t.ownStaked * 9n);
  assert.equal(t.overstaked, t.externalStaked - t.capacity);
  assert.ok(t.overstaked > 9_000_000_000n);
  assert.equal(t.room, 0n);
  assert.match(renderTerms(t, NOW), /Over the limit: 9,407\.\d+ tez of the stakers' stake counts as delegated/);
});

test('queued change: edge 0% -> 100% from cycle 1437, dated from this cycle\'s pace', async () => {
  const t = terms(await snap('baker-queued', QUEUED), 'mainnet');
  assert.equal(t.changes.length, 1);
  const c = t.changes[0]!;
  assert.equal(c.cycle, 1437);
  assert.equal(c.from.edgeBillionth, 0);
  assert.equal(c.to.edgeBillionth, 1_000_000_000);
  assert.ok(c.likely >= c.earliest);
  // 5 cycles of 14,400 blocks minus the blocks already in cycle 1432, at 6 s at least
  const blocks = 5 * 14_400 - t.head.cyclePosition;
  assert.equal(c.earliest.getTime(), Date.parse(t.head.timestamp) + blocks * 6_000);
  assert.ok(t.overdelegated > 0n);
  const out = renderTerms(t, NOW);
  assert.match(out, /from cycle 1437 \(~2026-12-08 \d\d:\d\d UTC, in 4d \d+h\): edge 0% -> 100%/);
  assert.match(out, /the baker keeps all of its stakers' rewards/);
  assert.match(out, /Overdelegated: [\d,.]+ tez of delegation \(beyond 9x own stake\)/);
});

test('a baker with limit 0 takes no stakers', async () => {
  const t = terms(await snap('baker-closed', CLOSED), 'mainnet');
  assert.equal(t.acceptsStakers, false);
  assert.equal(t.capacity, 0n);
  const out = renderTerms(t, NOW);
  assert.match(out, /accepts stakers +no \(limit 0\)/);
  assert.doesNotMatch(out, /^edge/m);
});

test('an address that is not a baker gets a plain answer, not a node failover', async () => {
  const r = replay(fixture('baker-none'));
  await assert.rejects(new Rpc([MAINNET, 'https://never.example'], { fetch: r.fetch }).baker(NONE), /is not a baker/);
  assert.ok(!r.calls.some((u) => u.startsWith('https://never.example')));
});

test('a node that hands out a head it can\'t serve yet (404 on that block) fails over to the next', async () => {
  // rpc.tzbeta.net is load-balanced: on 12-03, 12 of 170 baker reads hit a backend that 404'd the head it had just given.
  const LAG = 'https://lagging.example';
  const tape = fixture('baker-queued');
  const lag = rebase(Object.fromEntries(Object.entries(tape).map(([k, v]) =>
    [k, /\/blocks\/B\w{50}\//.test(k) ? { $status: 404 } : v])), MAINNET, LAG);
  const { hash } = tape[`${MAINNET}/chains/main/blocks/head/header`] as { hash: string };
  lag[`${LAG}/chains/main/blocks/${hash}/header`] = { $status: 404 }; // nor the block itself
  const r = replay(lag, tape);
  const s = await new Rpc([LAG, MAINNET], { fetch: r.fetch, retryDelayMs: 0 }).baker(QUEUED);
  assert.equal(power(s).bakingPower, s.bakingPower);
  assert.ok(r.calls.some((u) => u.startsWith(LAG)) && r.calls.some((u) => u.startsWith(MAINNET)));
});

test('baker reads are pinned to one block and go one at a time', async () => {
  const r = replay(fixture('baker-queued'));
  const s = await new Rpc([MAINNET], { fetch: r.fetch }).baker(QUEUED);
  assert.equal(r.maxInFlight, 1);
  for (const u of r.calls.slice(1).filter((u) => !/\/blocks\/\d+\/header$/.test(u))) {
    assert.ok(u.includes(`/blocks/${s.head.hash}/`), u);
  }
});

test('capacity is capped by the global limit; units', () => {
  assert.equal(stakeCapacity(1_000_000n, 5_000_000, 9), 5_000_000n);
  assert.equal(stakeCapacity(1_000_000n, 20_000_000, 9), 9_000_000n);
  assert.equal(stakeCapacity(1_000_000n, 0, 9), 0n);
  assert.equal(stakeCapacity(3n, 1_500_000, 9), 4n); // rounds down, like the protocol
  assert.equal(edgePercent(0), '0%');
  assert.equal(edgePercent(25_000_000), '2.5%');
  assert.equal(edgePercent(1_000_000_000), '100%');
  assert.equal(limitText(9_000_000), '9x');
  assert.equal(limitText(0), '0x (no stakers)');
});

test('stakeclock baker: text and --json', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), fetch: replay(fixture('baker-queued')).fetch, now: () => NOW };
  assert.equal(await main(['baker', QUEUED], io), 0, err.join('\n'));
  assert.match(out[0]!, /^tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8 {2}mainnet, block \d+, cycle 1432/);
  assert.match(out[0]!, /Check: these numbers give the node's own baking power/);
  out.length = 0;
  assert.equal(await main(['baker', QUEUED, '--json'], { ...io, fetch: replay(fixture('baker-queued')).fetch }), 0);
  const j = JSON.parse(out[0]!);
  assert.equal(j.ruleCheck, true);
  assert.equal(j.changes[0].cycle, 1437);
  assert.equal(typeof j.externalStaked, 'string');
});
