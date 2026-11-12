// Does "finalizable from cycle N + unstake_finalization_delay + 1" match what the node says?
// Takes the last accounts that unstaked (from TzKT) and compares the node's own split with the rule.
const RPC = process.env.RPC ?? 'https://rpc.tzkt.io/mainnet';
const TZKT = process.env.TZKT ?? 'https://api.tzkt.io';

const get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};

const { hash } = await get(`${RPC}/chains/main/blocks/head/header`);
const block = `${RPC}/chains/main/blocks/${hash}`;            // every read below sees the same block
const { cycle } = await get(`${block}/helpers/current_level`);
const { unstake_finalization_delay: delay } = await get(`${block}/context/constants`);
console.log(`head cycle ${cycle}, unstake_finalization_delay ${delay}`);

const recent = await get(`${TZKT}/v1/staking/updates?type=unstake&sort.desc=id&limit=30&select=staker`);
const stakers = [...new Set(recent.map((s) => s.address))].slice(0, 6);

let agree = 0, total = 0;
for (const a of stakers) {
  const r = await get(`${block}/context/contracts/${a}/unstake_requests`);
  const rows = [
    ...(r?.finalizable ?? []).map((q) => [q.cycle, 'finalizable']),
    ...(r?.unfinalizable.requests ?? []).map((q) => [q.cycle, 'frozen']),
  ];
  for (const [c, nodeSays] of rows) {
    const ruleSays = c + delay + 1 <= cycle ? 'finalizable' : 'frozen';
    total++;
    if (ruleSays === nodeSays) agree++;
    console.log(`${a.slice(0, 10)}…  request cycle ${c}  node: ${nodeSays.padEnd(11)}  rule: ${ruleSays}`);
  }
}
console.log(`${agree}/${total} requests agree`);
