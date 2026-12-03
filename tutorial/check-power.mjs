// Do the staking limits work the way the docs say? Rebuilds each baker's baking power from its parts
// (own stake, stakers' stake capped by the limit, delegation capped and weighted) and compares it
// with the node's own baking_power. Takes the bakers with the most stakers (from TzKT).
const RPC = process.env.RPC ?? 'https://rpc.tzkt.io/mainnet';
const TZKT = process.env.TZKT ?? 'https://api.tzkt.io';
const N = Number(process.env.N ?? 8);

const get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};

const { hash } = await get(`${RPC}/chains/main/blocks/head/header`);
const block = `${RPC}/chains/main/blocks/${hash}`;            // every read below sees the same block
const k = await get(`${block}/context/constants`);
const global = BigInt(k.global_limit_of_staking_over_baking);  // 9
const delegationLimit = BigInt(k.limit_of_delegation_over_baking); // 9
const weight = BigInt(k.edge_of_staking_over_delegation);      // 3

const bakers = await get(`${TZKT}/v1/delegates?active=true&sort.desc=stakersCount&limit=${N}&select=address`);
let agree = 0;
for (const b of bakers) {
  const d = `${block}/context/delegates/${b}`;
  const own = BigInt(await get(`${d}/own_staked`));
  const external = BigInt(await get(`${d}/external_staked`));
  const { limit_of_staking_over_baking_millionth: limit } = await get(`${d}/active_staking_parameters`);
  const minDelegated = BigInt((await get(`${d}/min_delegated_in_current_cycle`)).amount);
  const nodeSays = BigInt(await get(`${d}/baking_power`));

  const limitM = BigInt(limit) < global * 1_000_000n ? BigInt(limit) : global * 1_000_000n;
  const capacity = (own * limitM) / 1_000_000n;
  const overstaked = external > capacity ? external - capacity : 0n;
  const delegated = minDelegated + overstaked;                 // overstake counts as delegation
  const counted = delegated < own * delegationLimit ? delegated : own * delegationLimit;
  const computed = own + external - overstaked + counted / weight;

  if (computed === nodeSays) agree++;
  console.log(`${b.slice(0, 10)}…  overstaked ${String(overstaked / 1_000_000n).padStart(6)} tez  `
    + `overdelegated ${String((delegated - counted) / 1_000_000n).padStart(7)} tez  ${computed === nodeSays ? 'match' : `DIFF ${computed - nodeSays}`}`);
}
console.log(`${agree}/${bakers.length} bakers: computed baking power = node's baking_power`);
