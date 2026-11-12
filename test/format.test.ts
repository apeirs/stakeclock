import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, duration, fromFirstStake, renderStatement, renderTotals, share, table, tez, tezRound, totalsCsv, totalsSvg } from '../src/format.ts';
import { statement } from '../src/clock.ts';
import { Rpc } from '../src/rpc.ts';
import { Tzkt, type CycleTotals } from '../src/tzkt.ts';
import { fixture, replay, MAINNET } from './helpers.ts';

test('tez: exact mutez to tez, separators, trailing zeros trimmed', () => {
  assert.equal(tez(0n), '0');
  assert.equal(tez(1n), '0.000001');
  assert.equal(tez(53623355942n), '53,623.355942');
  assert.equal(tez(5640400000n), '5,640.4');
  assert.equal(tez(-1500000n), '-1.5');
  assert.equal(tez(123456789012345678n), '123,456,789,012.345678'); // beyond 2^53, no float
  assert.equal(tezRound(1499999n), '1');
  assert.equal(tezRound(1500000n), '2');
});

test('duration', () => {
  assert.equal(duration(30_000), '<1m');
  assert.equal(duration(42 * 60_000), '42m');
  assert.equal(duration((3 * 60 + 5) * 60_000), '3h 05m');
  assert.equal(duration(((2 * 24 + 11) * 60 + 59) * 60_000), '2d 11h');
  assert.equal(duration(-42 * 60_000), '42m');
});

test('table right-aligns amount columns only', () => {
  const t = table([['name', 'amount'], ['a', '1 tez'], ['bb', '1,000 tez']]);
  assert.equal(t, 'name     amount\na         1 tez\nbb    1,000 tez');
  assert.equal(table([['x', '1'], ['y', '22']], false), 'x   1\ny  22');
});

test('csv quoting', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell(12n), '12');
});

const row = (cycle: number, staked: bigint, delegated: bigint): CycleTotals =>
  ({ cycle, timestamp: '2026-01-01T00:00:00Z', staked, delegated, stakers: 1, delegators: 2 });

test('share and trimming the cycles before staking existed', () => {
  assert.equal(share(row(1, 1n, 3n)), 0.25);
  assert.equal(share(row(1, 0n, 0n)), 0);
  const rows = [row(1, 0n, 5n), row(2, 0n, 6n), row(3, 1n, 6n)];
  assert.deepEqual(fromFirstStake(rows).map((r) => r.cycle), [3]);
  assert.deepEqual(fromFirstStake([row(1, 0n, 1n)]), []);
});

test('network CSV, text chart and SVG from recorded totals', async () => {
  const rows = await new Tzkt('https://api.tzkt.io', { fetch: replay(fixture('tzkt-network')).fetch }).network(30);
  const csv = totalsCsv(rows).trim().split('\n');
  assert.equal(csv[0], 'cycle,end_of_cycle_utc,staked_tez,delegated_tez,staked_share,stakers,delegators');
  assert.equal(csv.length, 31);
  assert.equal(csv.at(-1), '1410,2026-11-11T19:39:13Z,351147642.533608,312992226.983822,0.5287,3290,137788');
  const text = renderTotals(rows);
  assert.match(text, /1410 +2026-11-11 +351,147,643 +312,992,227 +52\.9 +3290 +#+\.+/);
  const svg = totalsSvg(rows);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.equal((svg.match(/<path /g) ?? []).length, 2);
  assert.match(svg, /cycle 1381/);
  assert.ok(!/NaN|undefined/.test(svg));
});

test('statement text: the ready-but-not-finalized case explains what to do', async () => {
  const snap = await new Rpc([MAINNET], { fetch: replay(fixture('rpc-ready')).fetch }).snapshot('tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM');
  const text = renderStatement(statement(snap, 'mainnet'), new Date('2026-11-12T07:47:25Z'));
  assert.match(text, /unstaked, finalizable +53,623\.355942 tez/);
  assert.match(text, /1407 +53,623\.355942 tez +cycle 1411 +READY, needs finalize/);
  assert.match(text, /octez-client finalize unstake for tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM/);
});

test('statement text: frozen requests show the likely time and how far off it is', async () => {
  const snap = await new Rpc([MAINNET], { fetch: replay(fixture('rpc-queue')).fetch }).snapshot('tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N');
  const text = renderStatement(statement(snap, 'mainnet'), new Date('2026-11-12T07:47:31Z'));
  assert.match(text, /1408 +1,127\.716 tez +cycle 1412 +~2026-11-12 20:02 UTC \(in 12h 14m\) +frozen/);
  assert.match(text, /6\.095 s\/block/);
  assert.match(text, /could come 11m sooner/);
});
