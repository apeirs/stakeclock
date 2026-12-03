// A baker's terms for stakers: does it take stakers, how much room is left, what share of the
// stakers' rewards it keeps, and which changes are already queued. Pure functions over a BakerSnapshot.
import { cycleStart, pace } from './clock.ts';
import type { BakerSnapshot, StakingParams } from './rpc.ts';

/**
 * External stake a baker can take: own stake × min(its limit, the global limit).
 * Stake beyond it still sits frozen (and slashable) but counts as delegated for baking power.
 */
export function stakeCapacity(own: bigint, limitMillionth: number, globalLimit: number): bigint {
  const limit = BigInt(Math.min(limitMillionth, globalLimit * 1_000_000));
  return (own * limit) / 1_000_000n;
}

export interface Power {
  /** External stake over the capacity, counted as delegated. */
  overstaked: bigint;
  /** Delegated tez (with overstake) beyond limit_of_delegation_over_baking × own stake: no baking power. */
  overdelegated: bigint;
  /** own + counted external stake + counted delegation / edge_of_staking_over_delegation. */
  bakingPower: bigint;
}

/**
 * Baking power from the parts, as the protocol counts it. Checked on mainnet 2026-12-03 (cycle 1432)
 * against the node's baking_power: exact for an overstaked baker (tz1ffYUj…, 9.4k tez over) and
 * an overdelegated one (tz1V3yg8…, 50.4k tez over), using min_delegated_in_current_cycle.
 */
export function power(s: BakerSnapshot): Power {
  const L = s.limits;
  const capacity = stakeCapacity(s.ownStaked, s.active.limitMillionth, L.globalLimitOfStakingOverBaking);
  const overstaked = s.externalStaked > capacity ? s.externalStaked - capacity : 0n;
  const delegated = s.minDelegated + overstaked;
  const delegationCap = s.ownStaked * BigInt(L.limitOfDelegationOverBaking);
  const counted = delegated < delegationCap ? delegated : delegationCap;
  return {
    overstaked,
    overdelegated: delegated - counted,
    bakingPower: s.ownStaked + s.externalStaked - overstaked + counted / BigInt(L.edgeOfStakingOverDelegation),
  };
}

export interface Change {
  cycle: number;
  from: StakingParams;
  to: StakingParams;
  /** Earliest possible start of `cycle` (every block at the minimum delay). */
  earliest: Date;
  /** Start of `cycle` at this cycle's pace so far. */
  likely: Date;
}

export interface Terms {
  baker: string;
  network: string;
  head: BakerSnapshot['head'];
  limits: BakerSnapshot['limits'];
  ownStaked: bigint;
  externalStaked: bigint;
  stakers: number;
  active: StakingParams;
  acceptsStakers: boolean;
  /** Effective multiple of own stake that stakers may add (the lower of the baker's and the global limit). */
  limit: number;
  capacity: bigint;
  room: bigint;
  overstaked: bigint;
  overdelegated: bigint;
  /** Queued changes, oldest first, each compared with the parameters before it. */
  changes: Change[];
  bakingPower: bigint;
  /** True when the rule-based baking power equals the node's: the numbers above follow the protocol's rules. */
  ruleCheck: boolean;
}

export function terms(s: BakerSnapshot, network: string): Terms {
  const L = s.limits;
  const capacity = stakeCapacity(s.ownStaked, s.active.limitMillionth, L.globalLimitOfStakingOverBaking);
  const p = power(s);
  const secondsPerBlock = pace(s.head, s.constants);
  let before = s.active;
  const changes: Change[] = s.pending.map(({ cycle, params }) => {
    const c: Change = {
      cycle, from: before, to: params,
      earliest: cycleStart(s.head, s.constants, cycle),
      likely: cycleStart(s.head, s.constants, cycle, secondsPerBlock),
    };
    before = params;
    return c;
  });
  return {
    baker: s.baker,
    network,
    head: s.head,
    limits: L,
    ownStaked: s.ownStaked,
    externalStaked: s.externalStaked,
    stakers: s.stakers,
    active: s.active,
    acceptsStakers: s.active.limitMillionth > 0,
    limit: Math.min(s.active.limitMillionth / 1_000_000, L.globalLimitOfStakingOverBaking),
    capacity,
    room: capacity > s.externalStaked ? capacity - s.externalStaked : 0n,
    overstaked: p.overstaked,
    overdelegated: p.overdelegated,
    changes,
    bakingPower: s.bakingPower,
    ruleCheck: p.bakingPower === s.bakingPower,
  };
}

/** 50000000 billionths -> "5%", 25000000 -> "2.5%", 1000000000 -> "100%". */
export function edgePercent(billionth: number): string {
  return `${Number((billionth / 10_000_000).toFixed(4))}%`;
}

/** 9000000 millionths -> "9x", 0 -> "0x (no stakers)". */
export function limitText(millionth: number): string {
  const x = millionth / 1_000_000;
  return x === 0 ? '0x (no stakers)' : `${Number(x.toFixed(6))}x`;
}
