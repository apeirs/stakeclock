# Before you stake: reading a baker's terms from a Tezos node

When you stake tez with a baker, two numbers set by that baker decide what you get: how much stake it
accepts from stakers, and what share of their rewards it keeps. The baker can change both at any time.
A change takes effect 5 full cycles after the cycle it is sent in, so it is visible in advance, but
only if you look in the right place. This tutorial reads all of it from a public node with `curl` and
`jq`, then checks the rules against the node's own numbers. Every command was run on mainnet on 2026-12-03 during cycle
1432 (protocol PtUSHuaiA, Ushuaia), and the output shown is what it printed.

It follows on from [the unstaking tutorial](TUTORIAL.md). [stakeclock](README.md) packages the result
as `stakeclock baker <address>`.

## 1. The two numbers, and the queue

Bakers set their terms with the `set_delegate_parameters` pseudo-operation
([Octez docs, staking](https://octez.tezos.com/docs/active/staking.html)):

- **limit** (`limit_of_staking_over_baking`): how much stakers may add, as a multiple of the baker's
  own stake. 0, the default, means the baker takes no stakers. It is capped by the protocol constant
  `global_limit_of_staking_over_baking`, which is 9.
- **edge** (`edge_of_baking_over_staking`): the share of the stakers' rewards that goes to the baker's
  own frozen deposit. The rest is shared among the stakers. 0% gives stakers everything; 100% gives
  them nothing.

The node keeps the active values and the queued ones apart:

```bash
RPC=https://rpc.tzkt.io/mainnet
D=$RPC/chains/main/blocks/head/context/delegates/tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8
curl -s $D/active_staking_parameters | jq -c .
curl -s $D/pending_staking_parameters | jq -c .
curl -s $RPC/chains/main/blocks/head/context/constants \
  | jq -c '{global_limit_of_staking_over_baking, limit_of_delegation_over_baking, edge_of_staking_over_delegation, delegate_parameters_activation_delay}'
```

```json
{"limit_of_staking_over_baking_millionth":9000000,"edge_of_baking_over_staking_billionth":0}
[{"cycle":1437,"parameters":{"limit_of_staking_over_baking_millionth":9000000,"edge_of_baking_over_staking_billionth":1000000000}}]
{"global_limit_of_staking_over_baking":9,"limit_of_delegation_over_baking":9,"edge_of_staking_over_delegation":3,"delegate_parameters_activation_delay":5}
```

The units are easy to misread: the limit is in **millionths** (9000000 = 9×) and the edge in
**billionths** (1000000000 = 100%, 50000000 = 5%).

So this baker gives its stakers all of their rewards today (edge 0%), and has queued an edge of 100%
from cycle 1437. Its stakers hold 527,241 tez with it. TzKT's `/v1/delegates/<address>` record gives
the active values (`"edgeOfBakingOverStaking": 0` for this baker on 12-03); the queue is in its own
RPC. TzKT does keep the history of the operations that set them:

```bash
curl -s "https://api.tzkt.io/v1/operations/set_delegate_parameters?sender=tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8&sort.desc=id&limit=6&select=timestamp,edgeOfBakingOverStaking,activationCycle" \
  | jq -r '.[] | [.timestamp[0:10], .activationCycle, (.edgeOfBakingOverStaking/1e7|tostring)+"%"] | @tsv'
```

```
2026-12-02	1437	100%
2026-11-24	1429	0%
2026-11-19	1424	100%
2026-11-12	1417	0%
2026-11-05	1411	5%
2026-01-21	1126	0%
```

Each change applies from the cycle it was sent in + `delegate_parameters_activation_delay` + 1: the
last six were sent in cycles 1431, 1428, 1428, 1423, 1418 and 1416 and apply from 1437, 1434, 1434,
1429, 1424 and 1422 (the sending cycle is the `cycle` of the operation's block in TzKT's
`/v1/blocks/<level>`). That is the same shape as the unstake rule, and it means 5 to 6 days of
notice (a cycle is 14,400 blocks of about 6 s, close to a day). In November this baker's edge
alternated between 0% and 100% every few cycles. Whatever the reason, a staker who only checks the
active edge now and then can't see it coming; one who reads the queue can.

## 2. Room left, and stake over the limit

The capacity for stakers is the baker's own stake times the lower of its limit and the global cap.
Stake beyond that is **overstake**. The docs say what happens to it: "the exceeding stake is
automatically considered as delegation for the delegate's baking and voting power calculation, but it
does remain slashable." It stays frozen like the rest, but it adds baking power at the delegated weight.

```bash
B=tz1ffYUjwjduZkoquw8ryKRQaUjoWJviFVK6
D=$RPC/chains/main/blocks/$(curl -s $RPC/chains/main/blocks/head/hash | jq -r .)/context/delegates/$B
own=$(curl -s $D/own_staked | jq -r .)
ext=$(curl -s $D/external_staked | jq -r .)
limit=$(curl -s $D/active_staking_parameters | jq .limit_of_staking_over_baking_millionth)
jq -n --argjson own "$own" --argjson ext "$ext" --argjson limit "$limit" '
  ([$limit, 9000000] | min) as $l
  | ($own * $l / 1000000 | floor) as $cap
  | {own_tez: ($own/1e6), stakers_tez: ($ext/1e6), limit_x: ($l/1e6), capacity_tez: ($cap/1e6),
     room_tez: ([($cap-$ext), 0] | max / 1e6), over_tez: ([($ext-$cap), 0] | max / 1e6)}'
```

```json
{
  "own_tez": 20491.087714,
  "stakers_tez": 193827.754446,
  "limit_x": 9,
  "capacity_tez": 184419.789426,
  "room_tez": 0,
  "over_tez": 9407.96502
}
```

This baker is full: its 59 stakers hold 9,408 tez more than its 9× limit allows. Two things to note:

- The second line pins every read to one block hash, so the three numbers can't come from different
  blocks.
- `jq` uses floating point. That is fine for display at these sizes (mutez up to about 9 × 10^15 are
  exact), but use `BigInt` if you add up balances in code.

## 3. Check the rule against the node

The docs describe the rule in words. The node publishes a number it computes with the real rule,
`baking_power`, so the rule can be tested. Rebuild baking power from its parts:

- own stake, plus stakers' stake up to the capacity;
- delegation, taken at its lowest point this cycle (`min_delegated_in_current_cycle`), plus any
  overstake, capped at `limit_of_delegation_over_baking` (9) × own stake and divided by
  `edge_of_staking_over_delegation` (3, so a staked tez weighs three delegated ones).

[tutorial/check-power.mjs](tutorial/check-power.mjs) does that for the 8 bakers with the most stakers
(Node 22 or newer, no packages):

```bash
node tutorial/check-power.mjs
```

```
tz1aRoaRhS…  overstaked      0 tez  overdelegated       0 tez  match
tz3LV9aGKH…  overstaked      0 tez  overdelegated       0 tez  match
tz1T1fRJmp…  overstaked      0 tez  overdelegated  128039 tez  match
tz1RCFbB9G…  overstaked      0 tez  overdelegated       0 tez  match
tz1bHKi24y…  overstaked      0 tez  overdelegated       0 tez  match
tz1P2Po7YM…  overstaked      0 tez  overdelegated       0 tez  match
tz1PWCDnz7…  overstaked      0 tez  overdelegated       0 tez  match
tz1ZGYjyXg…  overstaked      0 tez  overdelegated       0 tez  match
8/8 bakers: computed baking power = node's baking_power
```

Equal to the mutez, including for a baker whose delegation passes the 9× cap. The same check over every
active mainnet baker is in section 6. Two details that matter for the match:

- Use `min_delegated_in_current_cycle`, not `total_delegated`. The node's `baking_power` counts the
  lowest delegated balance so far in the cycle; with `total_delegated` the overstaked baker of section 2
  comes out 33,092 tez too high, with the minimum it is exactly the node's 260,851.877379 tez.
- The script adds overstake to the delegated side before applying the 9× delegation cap. No mainnet
  baker is both overstaked and overdelegated today, so that order is not yet tested by a real case.

## 4. When does a queued change apply?

The queue gives a cycle, and section 4 of [the unstaking tutorial](TUTORIAL.md#4-from-a-cycle-number-to-a-time)
turns a cycle into a time: blocks left = (cycle − head cycle) × `blocks_per_cycle` − `cycle_position`,
times the real pace of the current cycle. At cycle 1432, block 5,806 of 14,400, with blocks averaging a
little over 6 s, cycle 1437 starts around 2026-12-08 07:46 UTC.

What a staker can do about a queued change is set by the unstaking rules: unstaked tez stops earning at
once ([Octez docs](https://octez.tezos.com/docs/active/staking.html)) and becomes finalizable 3 to 4
cycles later (`unstake_finalization_delay` = 3). Changing delegate unstakes everything implicitly, with
the same wait. The notice for a queued change (5 to 6 cycles) is longer than that wait, so a staker who
reads the queue has time to decide; one who reads only the active edge finds out afterwards.

## 5. All of it in one command

```bash
node bin/stakeclock.ts baker tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8
```

```
tz1V3yg82mcrPJbegqVCPn6bC8w1CSTRp3f8  mainnet, block 16081317, cycle 1432, 2026-12-03 14:24 UTC

own stake        90,050.572445 tez
stakers' stake   527,241.137138 tez from 50 stakers
accepts stakers  yes, up to 9x own stake = 810,455.152005 tez
room left        283,214.014867 tez
edge             0% of the stakers' rewards go to the baker

Queued changes (a baker must send them at least 5 full cycles ahead):
  from cycle 1437 (~2026-12-08 07:45 UTC, in 4d 17h): edge 0% -> 100%
    with a 100% edge the baker keeps all of its stakers' rewards

Overdelegated: 50,437.841306 tez of delegation (beyond 9x own stake) adds no baking power.

Check: these numbers give the node's own baking power, 887,443.426918 tez (protocol PtUSHuai).
```

`--json` gives the same fields with amounts in mutez, for a bot that warns stakers when their baker
queues a change. Every run repeats the check from section 3; if the node's baking power ever differs
from the rebuilt one, the output says the rules may have changed instead of printing numbers that
follow the old ones. The CI job runs it weekly against mainnet and Shadownet.

## 6. Every baker, 2026-12-03

`N=200 node tutorial/check-power.mjs` runs the section 3 check on every active mainnet baker (TzKT
lists 170). Its last line:

```
170/170 bakers: computed baking power = node's baking_power
```

From the same scan with `stakeclock baker` (blocks 16,081,424 to 16,081,433, about 14:35 UTC):

- 138 bakers accept stakers and 32 don't (limit 0). Together they hold 216,642,187 tez for 3,101
  stakers.
- One baker is over its limit (the 9,408 tez of section 2); five have delegation beyond 9× their own
  stake. None is both.
- 33 bakers that accept stakers have an active edge of 100%, with 105 stakers between them.
- Three have a change queued: the 0% -> 100% one of section 1, and two that lower their edge to 0%
  from cycle 1434 (9% -> 0% for a baker with 7 stakers, 5% -> 0% for one with 8).

None of the queued changes shows in the active values. Reading the queue and running the check takes
seven RPC reads per baker.
