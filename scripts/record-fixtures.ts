// Records live mainnet answers into test/fixtures/, so the tests replay real data offline.
// Run: npm run fixtures. Each fixture is { "<url>": <JSON body or {"$status": n}> }.
import { writeFileSync } from 'node:fs';
import { Rpc } from '../src/rpc.ts';
import { Tzkt } from '../src/tzkt.ts';
import { NETWORKS } from '../src/networks.ts';
import type { Fetch } from '../src/http.ts';

const dir = new URL('../test/fixtures/', import.meta.url);

function recorder(): { fetch: Fetch; tape: Record<string, unknown> } {
  const tape: Record<string, unknown> = {};
  const rec: Fetch = async (url, init) => {
    const res = await fetch(url, init);
    const text = await res.text();
    tape[url] = res.ok ? (text === '' ? null : JSON.parse(text)) : { $status: res.status, $body: text.slice(0, 500) };
    return new Response(text, { status: res.status, headers: res.headers });
  };
  return { fetch: rec, tape };
}

const node = NETWORKS.mainnet!.rpc[0]!;
const accounts: Record<string, string> = {
  // 53.6k tez finalizable since cycle 1411 but not finalized (11-12)
  ready: 'tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM',
  // a baker with one unstake request in each of the last four cycles
  queue: 'tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N',
  // unstaked everything, then removed its delegate; the request keeps the old one
  undelegated: 'tz1h5UnFghbrA9LTdfG62oVMXUKVuatbsxRL',
  // never staked
  plain: 'tz1burnburnburnburnburnburnburjAYjjX',
};

for (const [name, address] of Object.entries(accounts)) {
  const r = recorder();
  await new Rpc([node], { fetch: r.fetch }).snapshot(address);
  writeFileSync(new URL(`rpc-${name}.json`, dir), JSON.stringify(r.tape, null, 1) + '\n');
  console.log(`rpc-${name}.json  ${address}`);
}

const bakers: Record<string, string> = {
  // queued edge change 0% -> 100% from cycle 1437, and overdelegated (12-03)
  queued: 'tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8',
  // stakers' stake over its 9x limit by 9.4k tez (12-03)
  overstaked: 'tz1ffYUjwjduZkoquw8ryKRQaUjoWJviFVK6',
  // limit 0: takes no stakers
  closed: 'tz1Zhv3RkfU2pHrmaiDyxp7kFZpZrUCu1CiF',
  // not a baker: the node answers 500 delegate.not_registered
  none: 'tz1burnburnburnburnburnburnburjAYjjX',
};

for (const [name, address] of Object.entries(bakers)) {
  const r = recorder();
  await new Rpc([node], { fetch: r.fetch }).baker(address).catch((e: Error) => console.log(`  (${e.message})`));
  writeFileSync(new URL(`baker-${name}.json`, dir), JSON.stringify(r.tape, null, 1) + '\n');
  console.log(`baker-${name}.json  ${address}`);
}

{
  const r = recorder();
  // re-delegated 11-10: TzKT shows an unstake caused by a delegation, not a staking operation
  await new Tzkt(NETWORKS.mainnet!.tzkt, { fetch: r.fetch }).history('tz1cg93LEsvZ7Uy64SkXpwAL7NUMZCwgZPxp', 10);
  writeFileSync(new URL('tzkt-history.json', dir), JSON.stringify(r.tape, null, 1) + '\n');
  console.log('tzkt-history.json');
}
{
  const r = recorder();
  await new Tzkt(NETWORKS.mainnet!.tzkt, { fetch: r.fetch }).network(30);
  writeFileSync(new URL('tzkt-network.json', dir), JSON.stringify(r.tape, null, 1) + '\n');
  console.log('tzkt-network.json');
}
