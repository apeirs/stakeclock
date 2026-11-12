# When is my unstaked tez spendable? Reading staking state from a Tezos node

Unstaking on Tezos is a three-step affair: you send `unstake`, the tez stays frozen for a few cycles,
then a `finalize_unstake` moves it back into your spendable balance. Wallets show a countdown, but if
you write a bot, a dashboard or a payout script, you need the same answer from the chain yourself. This
tutorial gets it from public endpoints with `curl`, `jq` and a few lines of JavaScript (Node 22 or
newer, no packages). Every command below was run on mainnet on 2026-11-12 during cycle 1411, and the
output shown is what it printed.

[stakeclock](README.md) packages everything here into one command. The point of the tutorial is that
you shouldn't need it to understand the answer.

## 1. Ask the node for the unstake requests

Every Octez node has an RPC that lists an account's unstake requests. This baker unstaked a little in
each of the last four cycles:

```bash
RPC=https://rpc.tzkt.io/mainnet
curl -s $RPC/chains/main/blocks/head/context/contracts/tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N/unstake_requests | jq -c .
```

```json
{"finalizable":[],"unfinalizable":{"delegate":"tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N","requests":[{"cycle":1411,"amount":"5641390000"},{"cycle":1410,"amount":"5640400000"},{"cycle":1409,"amount":"16929898980"},{"cycle":1408,"amount":"1127716000"}]}}
```

Three things to note:

- Amounts are **mutez as strings** (1 tez = 1,000,000 mutez). Large balances pass 2^53, so parse
  them with `BigInt`, not `Number`, if you add them up.
- The node already splits requests into `finalizable` and `unfinalizable`, but it gives no date for
  the frozen ones, only the cycle the request was made in.
- An account that never unstaked returns `null`, not an empty object. Handle both.

Here is an account in the other state, where the wait is over but nobody has finalized:

```bash
curl -s $RPC/chains/main/blocks/head/context/contracts/tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM/unstake_requests | jq -c .
```

```json
{"finalizable":[{"delegate":"tz1ZGYjyXgPdJ6a8EXNHmP4jZbJtEQoeRYFQ","cycle":1407,"amount":"53623355942"}],"unfinalizable":{"delegate":"tz1ZGYjyXgPdJ6a8EXNHmP4jZbJtEQoeRYFQ","requests":[]}}
```

That is 53,623 tez that the owner could spend, except that it isn't in the spendable balance yet. More
on that in section 7.

## 2. Where are we, and what are the rules?

Two more reads give the current position in the cycle and the protocol constants that matter:

```bash
curl -s $RPC/chains/main/blocks/head/helpers/current_level | jq -c '{level, cycle, cycle_position}'
curl -s $RPC/chains/main/blocks/head/context/constants \
  | jq -c '{blocks_per_cycle, minimal_block_delay, consensus_rights_delay, unstake_finalization_delay}'
```

```json
{"level":15780324,"cycle":1411,"cycle_position":7235}
{"blocks_per_cycle":14400,"minimal_block_delay":"6","consensus_rights_delay":2,"unstake_finalization_delay":3}
```

A cycle is 14,400 blocks of at least 6 seconds, so about a day. Don't hard-code any of these: they
changed several times in 2025 and 2026 (blocks went from 10 s to 8 s to 6 s, and cycles were
shortened to about a day). Note that `minimal_block_delay` is a string and the delays are
numbers.

**Pin your reads to one block.** `head` moves every 6 seconds. If you read `current_level` at the
last block of cycle 1411 and `unstake_requests` at the first block of 1412, you mix two states and the
arithmetic is off by a cycle. Read the head header once, then use its hash for every other call:

```js
const { hash } = await get(`${RPC}/chains/main/blocks/head/header`);
const block = `${RPC}/chains/main/blocks/${hash}`;   // every read below sees the same block
```

One practical note: public nodes rate-limit. `rpc.tzkt.io` answered five parallel reads with HTTP
429, so make the calls one after another (they're fast) and retry a 429 once after its `Retry-After`.

## 3. The rule, and checking it against the node

From the docs and the constants, the rule is: **a request made in cycle N becomes finalizable at the
first block of cycle N + `unstake_finalization_delay` + 1.** With a delay of 3, a request from cycle
1407 is finalizable from 1411 (the current cycle, so it should be listed as finalizable) and a request
from 1408 waits until 1412.

The section 1 output already agrees: the 1407 request is finalizable and the 1408 one is not. Don't
stop at two accounts, though. This script (`tutorial/check-rule.mjs`) takes the accounts that unstaked
most recently, according to TzKT, and compares the node's own split with the rule, all pinned to one
block:

```js
const { hash } = await get(`${RPC}/chains/main/blocks/head/header`);
const block = `${RPC}/chains/main/blocks/${hash}`;
const { cycle } = await get(`${block}/helpers/current_level`);
const { unstake_finalization_delay: delay } = await get(`${block}/context/constants`);

const recent = await get(`${TZKT}/v1/staking/updates?type=unstake&sort.desc=id&limit=30&select=staker`);
const stakers = [...new Set(recent.map((s) => s.address))].slice(0, 6);

for (const a of stakers) {
  const r = await get(`${block}/context/contracts/${a}/unstake_requests`);
  const rows = [
    ...(r?.finalizable ?? []).map((q) => [q.cycle, 'finalizable']),
    ...(r?.unfinalizable.requests ?? []).map((q) => [q.cycle, 'frozen']),
  ];
  for (const [c, nodeSays] of rows) {
    const ruleSays = c + delay + 1 <= cycle ? 'finalizable' : 'frozen';
    // count and print
  }
}
```

```
$ node tutorial/check-rule.mjs
head cycle 1411, unstake_finalization_delay 3
tz1h5UnFgh…  request cycle 1411  node: frozen       rule: frozen
tz1SYq214S…  request cycle 1411  node: frozen       rule: frozen
tz2Hd2TGK3…  request cycle 1411  node: frozen       rule: frozen
tz3W7k9v3u…  request cycle 1411  node: frozen       rule: frozen
tz3W7k9v3u…  request cycle 1410  node: frozen       rule: frozen
tz3W7k9v3u…  request cycle 1409  node: frozen       rule: frozen
tz3W7k9v3u…  request cycle 1408  node: frozen       rule: frozen
tz1RJVEx4H…  request cycle 1411  node: frozen       rule: frozen
tz1TkfqbuA…  request cycle 1411  node: frozen       rule: frozen
9/9 requests agree
```

Run it in your own code too. If the node and your rule ever disagree, the protocol changed under you,
and the right move is to stop and say so, not to print a date. stakeclock does exactly that, and its
weekly CI job runs this check on mainnet and Shadownet (Ghostnet, the old testnet, is retired).

## 4. From a cycle number to a time

The cycle is exact. The time it starts is not, because a cycle starts when its first block is baked.
The earliest possible start comes from assuming every remaining block at the 6 s minimum:

```
blocks_left = (target_cycle − cycle) × blocks_per_cycle − cycle_position
earliest    = head.timestamp + blocks_left × minimal_block_delay
```

Real blocks are a little slower. When a baker misses its slot, the block comes at a later round and
takes longer. To see how much, compare consecutive cycle starts on TzKT over the last 30 complete
cycles:

```bash
curl -s "https://api.tzkt.io/v1/cycles?sort.desc=index&limit=40&select=index,startTime" | jq -r '
  [.[] | select(.index <= 1411)] | sort_by(.index) | .[-31:]
  | [range(1; length) as $i | (.[$i].startTime|fromdate) - (.[$i-1].startTime|fromdate)]
  | "cycles: \(length)  mean: \((add/length/14400*1000|round)/1000) s/block  min: \(min/60|round) min  max: \(max/60|round) min per cycle"'
```

```
cycles: 30  mean: 6.06 s/block  min: 1446 min  max: 1468 min per cycle
```

That's 14 minutes a day on average, and up to 28. Over a four-day wait, an estimate at the minimum
comes out about an hour early. (TzKT also lists future cycles with a projected `startTime` at exactly
6 s per block, which is why the jq above filters to cycles that have started.)

A better estimate uses the pace of the current cycle: the time since its first block divided by the
blocks since. You get the first block by level, `head.level − cycle_position`. Here is
`tutorial/when.mjs`:

```js
const head = await get('/chains/main/blocks/head/header');
const b = `/chains/main/blocks/${head.hash}`;
const { cycle, cycle_position: pos } = await get(`${b}/helpers/current_level`);
const k = await get(`${b}/context/constants`);
const first = await get(`/chains/main/blocks/${head.level - pos}/header`);   // first block of this cycle

const minimum = Number(k.minimal_block_delay);
const pace = (Date.parse(head.timestamp) - Date.parse(first.timestamp)) / 1000 / pos;
const startOf = (c, secondsPerBlock) =>
  new Date(Date.parse(head.timestamp) + ((c - cycle) * k.blocks_per_cycle - pos) * secondsPerBlock * 1000);

const r = await get(`${b}/context/contracts/${address}/unstake_requests`);
for (const q of r?.unfinalizable.requests ?? []) {
  const from = q.cycle + k.unstake_finalization_delay + 1;
  // print amount, from, startOf(from, minimum), startOf(from, pace)
}
```

```
$ node tutorial/when.mjs tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N
head 15780325 at 2026-11-12T07:54:28Z, cycle 1411, block 7236 of 14400
pace this cycle: 6.096 s/block (minimum 6 s)
     5641.390000 tez  from cycle 1415  earliest 2026-11-15 19:50  likely 2026-11-15 21:11 UTC
     5640.400000 tez  from cycle 1414  earliest 2026-11-14 19:50  likely 2026-11-14 20:48 UTC
    16929.898980 tez  from cycle 1413  earliest 2026-11-13 19:50  likely 2026-11-13 20:25 UTC
     1127.716000 tez  from cycle 1412  earliest 2026-11-12 19:50  likely 2026-11-12 20:02 UTC
```

The earliest time for cycle 1412 is the same as TzKT's projected start (19:50 UTC). The likely
time is 12 minutes later. Show both, or show the likely one and say it's an estimate. Early in a
cycle there are too few blocks for a stable pace, so fall back to the minimum for the first hundred or
so.

## 5. History: use staking updates, not staking operations

To show what an account did and when, the obvious TzKT endpoint is `/v1/operations/staking`. It
misses things. This account changed its delegate on 2026-11-10, and a change of delegate unstakes
everything that was staked. Here is what the operations list shows:

```bash
curl -s "https://api.tzkt.io/v1/operations/staking?sender=tz1cg93LEsvZ7Uy64SkXpwAL7NUMZCwgZPxp&sort.desc=id&limit=3&select=timestamp,action,amount" | jq -c '.[]'
```

```json
{"timestamp":"2026-06-25T09:31:55Z","action":"stake","amount":919000000}
{"timestamp":"2026-05-26T16:41:25Z","action":"stake","amount":522000000}
{"timestamp":"2026-05-16T13:14:10Z","action":"stake","amount":892000000}
```

There's no unstake: none was sent, so there is no staking operation to list (the same trap is
discussed in [tzkt#185](https://github.com/baking-bad/tzkt/issues/185)). `/v1/staking/updates` records
every change to the staked and unstaked balances, whatever caused it:

```bash
curl -s "https://api.tzkt.io/v1/staking/updates?staker=tz1cg93LEsvZ7Uy64SkXpwAL7NUMZCwgZPxp&sort.desc=id&limit=3" \
  | jq -c '.[] | {timestamp, type, amount, cycle, stakingOpId, delegationOpId}'
```

```json
{"timestamp":"2026-11-10T18:22:25Z","type":"unstake","amount":21144535475,"cycle":1409,"stakingOpId":null,"delegationOpId":3061877813805056}
{"timestamp":"2026-06-25T09:31:55Z","type":"stake","amount":919000000,"cycle":1273,"stakingOpId":2724666393231360,"delegationOpId":null}
{"timestamp":"2026-05-26T16:41:25Z","type":"stake","amount":522000000,"cycle":1244,"stakingOpId":2655198921097216,"delegationOpId":null}
```

There it is: 21,144.5 tez unstaked in cycle 1409, caused by a delegation (`delegationOpId`), not a
staking operation. The cause is whichever `…OpId` field is set. If none is set, the protocol made the
change itself. To get operation hashes, look the ids up with
`/v1/operations/delegations?id.in=…&select=id,hash` and the matching staking endpoint. Note also that
on `finalize` updates, `cycle` is the cycle of the request that was settled, not the current one.

## 6. Network-wide: staked vs delegated since staking opened

A [Tezos Stack Exchange question](https://tezos.stackexchange.com/q/6437) from March 2025 asks for a
history of total staked and delegated tez, and it has no answer yet. TzKT keeps the totals at the end
of every cycle in `/v1/statistics/cyclic`, split into the bakers' own and external amounts:

```bash
curl -s "https://api.tzkt.io/v1/statistics/cyclic?sort.asc=cycle&cycle.ge=700&limit=1000&select=cycle,timestamp,totalOwnStaked,totalExternalStaked,totalOwnDelegated,totalExternalDelegated,totalStakers" \
  | jq -r '.[] | [.cycle, .timestamp, ((.totalOwnStaked+.totalExternalStaked)/1e6|floor),
                 ((.totalOwnDelegated+.totalExternalDelegated)/1e6|floor), .totalStakers] | @csv' > staked.csv
grep -E '^(747|748|1276|1410),' staked.csv
```

```
747,"2024-06-19T11:03:25Z",67487325,617526495,0
748,"2024-06-22T09:20:40Z",81404214,602614855,130
1276,"2026-06-29T00:14:25Z",323363685,322308194,2991
1410,"2026-11-11T19:39:13Z",351147642,312992226,3290
```

Four lines tell the story. Before cycle 748 only bakers staked (67 M tez, all own stake, 0 stakers).
External staking opened in cycle 748, in June 2024, and 130 accounts staked in its first cycle. Staked
tez first passed delegated tez in cycle 1276, at the end of June 2026. At the end of cycle 1410 it was
351 M staked against 313 M delegated (52.9%), from 3,290 stakers. `stakeclock network --svg` draws the
whole series, as in [docs/network.svg](docs/network.svg).

## 7. Finalizing: who can do it

Finalizable tez isn't spendable until a `finalize_unstake` operation for that account is included. Two
details that are easy to miss (both are in the Octez staking docs):

- **Anyone can send it.** The tez always go to the staker, so a delegate, a friend or a bot can
  finalize on someone's behalf and only pays the fee.
- **It also happens on its own.** The account's next `stake` or `unstake` finalizes whatever is
  finalizable first.

From a shell with Octez:

```bash
octez-client finalize unstake for tz1MNbBSJatXkjLHU3L1LR2Tpxsn4PwimoaM
```

So a payout bot that waits for unstaked tez should check `finalizable` (section 1), send the finalize
if it's non-zero, and only then expect the balance to change.

## 8. All of it in one command

stakeclock does sections 1 to 6, with block pinning, node fallback, the 429 retry, address checksum
checks and the rule check, and has a `--json` output for scripts:

```
$ node bin/stakeclock.ts tz3W7k9v3uniY1f2HQRKxymJybNvH3FgvZ5N
...
request cycle            amount  finalizable from  likely time                         state
         1408     1,127.716 tez  cycle 1412        ~2026-11-12 20:02 UTC (in 12h 10m)  frozen
         1409  16,929.89898 tez  cycle 1413        ~2026-11-13 20:25 UTC (in 1d 12h)   frozen
...
```

The [README](README.md) has the full output and the history and network commands. Everything above is
read-only: no keys and no wallet, just public endpoints.
