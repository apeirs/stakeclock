// When does each pending unstake request of an address become finalizable, in wall-clock time?
const RPC = process.env.RPC ?? 'https://rpc.tzkt.io/mainnet';
const address = process.argv[2];

const get = async (path) => {
  const res = await fetch(RPC + path, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
};

const head = await get('/chains/main/blocks/head/header');
const b = `/chains/main/blocks/${head.hash}`;
const { cycle, cycle_position: pos } = await get(`${b}/helpers/current_level`);
const k = await get(`${b}/context/constants`);
const first = await get(`/chains/main/blocks/${head.level - pos}/header`);   // first block of this cycle

const minimum = Number(k.minimal_block_delay);
const pace = (Date.parse(head.timestamp) - Date.parse(first.timestamp)) / 1000 / pos;
const startOf = (c, secondsPerBlock) =>
  new Date(Date.parse(head.timestamp) + ((c - cycle) * k.blocks_per_cycle - pos) * secondsPerBlock * 1000);

console.log(`head ${head.level} at ${head.timestamp}, cycle ${cycle}, block ${pos} of ${k.blocks_per_cycle}`);
console.log(`pace this cycle: ${pace.toFixed(3)} s/block (minimum ${minimum} s)`);

const r = await get(`${b}/context/contracts/${address}/unstake_requests`);
for (const q of r?.unfinalizable.requests ?? []) {
  const from = q.cycle + k.unstake_finalization_delay + 1;
  const iso = (d) => d.toISOString().slice(0, 16).replace('T', ' ');
  console.log(`${(Number(q.amount) / 1e6).toFixed(6).padStart(16)} tez  from cycle ${from}`
    + `  earliest ${iso(startOf(from, minimum))}  likely ${iso(startOf(from, pace))} UTC`);
}
