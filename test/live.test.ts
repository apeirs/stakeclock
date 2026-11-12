// Against the real networks. Skipped unless STAKECLOCK_LIVE=1 (npm run test:live; CI runs it weekly),
// so a protocol upgrade that changes the unstake rule or an endpoint shows up as a failing job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statement } from '../src/clock.ts';
import { getJson } from '../src/http.ts';
import { NETWORKS } from '../src/networks.ts';
import { Rpc } from '../src/rpc.ts';
import { Tzkt } from '../src/tzkt.ts';

const skip = process.env.STAKECLOCK_LIVE !== '1' && 'set STAKECLOCK_LIVE=1 to run';

for (const name of ['mainnet', 'shadownet']) {
  const net = NETWORKS[name]!;
  test(`${name}: the rule agrees with the node for recent unstakers`, { skip, timeout: 120_000 }, async () => {
    // Recent unstakers have requests in several states, which is what tests the rule.
    const recent = await getJson<Array<{ address: string }>>(
      `${net.tzkt}/v1/staking/updates?type=unstake&sort.desc=id&limit=40&select=staker`);
    const addresses = [...new Set(recent.map((s) => s.address))].slice(0, 5);
    const rpc = new Rpc(net.rpc);
    let requests = 0;
    for (const a of addresses) {
      const st = statement(await rpc.snapshot(a), name); // throws if node and rule disagree
      requests += st.requests.length;
    }
    if (name === 'mainnet') assert.ok(requests > 0, 'expected at least one pending request');
  });
}

test('mainnet: TzKT network totals are non-zero and ordered', { skip, timeout: 60_000 }, async () => {
  const rows = await new Tzkt(NETWORKS.mainnet!.tzkt).network(5);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r, i) => i === 0 || r.cycle === rows[i - 1]!.cycle + 1));
  assert.ok(rows.every((r) => r.staked > 0n && r.delegated > 0n));
});
