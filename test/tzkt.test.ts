import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tzkt, parseUpdate } from '../src/tzkt.ts';
import { fixture, replay } from './helpers.ts';

const TZKT = 'https://api.tzkt.io';
const STAKER = 'tz1cg93LEsvZ7Uy64SkXpwAL7NUMZCwgZPxp';

test('history reads /v1/staking/updates, so an unstake caused by a delegate change is there', async () => {
  const r = replay(fixture('tzkt-history'));
  const updates = await new Tzkt(TZKT, { fetch: r.fetch }).history(STAKER, 10);
  assert.ok(r.calls[0]!.startsWith(`${TZKT}/v1/staking/updates?staker=${STAKER}`));
  const first = updates[0]!;
  assert.equal(first.type, 'unstake');
  assert.equal(first.cause, 'delegation');
  assert.equal(first.amount, 21144535475n);
  assert.equal(first.hash, 'oo4vwncPRexGjKjY6W3xzx7zP5aPbeKbPMQZJawZ3fbg4CgTCq2');
  assert.equal(updates.filter((u) => u.cause === 'delegation').length, 2);
});

test('history resolves operation hashes in one request per operation table', async () => {
  const r = replay(fixture('tzkt-history'));
  const updates = await new Tzkt(TZKT, { fetch: r.fetch }).history(STAKER, 10);
  assert.equal(r.calls.length, 3);
  assert.ok(updates.every((u) => u.hash?.startsWith('o')));
});

test('a finalize carries the cycle of the request it settled, not the cycle it happened in', async () => {
  const updates = await new Tzkt(TZKT, { fetch: replay(fixture('tzkt-history')).fetch }).history(STAKER, 10);
  const fin = updates.find((u) => u.type === 'finalize' && u.timestamp.startsWith('2025-11-25'))!;
  const req = updates.find((u) => u.type === 'unstake' && u.timestamp.startsWith('2025-11-21'))!;
  assert.equal(fin.cycle, req.cycle);
  assert.equal(fin.amount, req.amount);
});

test('an update with no operation id is labelled as the protocol\'s own', () => {
  const u = parseUpdate({ id: 1, level: 2, timestamp: 't', cycle: 3, type: 'slash_staked', amount: 5, baker: { address: 'tz1x' } });
  assert.equal(u.cause, 'protocol');
  assert.equal(u.causeId, null);
});

test('network totals come back oldest first, staked = own + external', async () => {
  const rows = await new Tzkt(TZKT, { fetch: replay(fixture('tzkt-network')).fetch }).network(30);
  assert.equal(rows.length, 30);
  assert.equal(rows[0]!.cycle, 1381);
  assert.equal(rows.at(-1)!.cycle, 1410);
  // cycle 1410, TzKT: totalOwnStaked 133206538212895 + totalExternalStaked 217941104320713
  assert.equal(rows.at(-1)!.staked, 133206538212895n + 217941104320713n);
  assert.equal(rows.at(-1)!.delegated, 13864562520577n + 299127664463245n);
  assert.equal(rows.at(-1)!.stakers, 3290);
});
