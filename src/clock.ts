// The arithmetic: when an unstake request becomes finalizable, and when that is in wall-clock time.
// Pure functions over a Snapshot, so every rule here is tested without a network.
import type { Constants, Head, Snapshot } from './rpc.ts';

/**
 * First cycle in which a request made in `requestCycle` can be finalized.
 *
 * The protocol keeps unstaked tez frozen (and slashable) for `unstake_finalization_delay`
 * full cycles after the cycle of the request. Checked on mainnet 2026-11-12 at cycle 1411
 * (delay 3): requests from cycle 1407 were listed as finalizable, 1408 were not.
 */
export function finalizableFrom(requestCycle: number, c: Constants): number {
  return requestCycle + c.unstakeFinalizationDelay + 1;
}

/** Below this many blocks into a cycle, the observed pace is too noisy to use. */
export const MIN_PACE_SAMPLE = 100;

/**
 * Seconds per block so far in the current cycle. Blocks baked at a later round (a missed
 * slot) take longer than minimal_block_delay, so the real pace is a little slower: 6.096 s
 * on mainnet over the first half of cycle 1411 against a 6 s minimum.
 */
export function pace(head: Head, c: Constants): number {
  if (head.cyclePosition < MIN_PACE_SAMPLE) return c.minimalBlockDelay;
  const s = (Date.parse(head.timestamp) - Date.parse(head.cycleStartTimestamp)) / 1000 / head.cyclePosition;
  return Math.max(s, c.minimalBlockDelay);
}

/**
 * Estimated start time of a future `cycle` at `secondsPerBlock`. At minimal_block_delay it is
 * the earliest possible time: no block can come faster.
 */
export function cycleStart(head: Head, c: Constants, cycle: number, secondsPerBlock = c.minimalBlockDelay): Date {
  const blocks = (cycle - head.cycle) * c.blocksPerCycle - head.cyclePosition;
  return new Date(Date.parse(head.timestamp) + Math.round(blocks * secondsPerBlock * 1000));
}

export type RequestState = 'frozen' | 'finalizable';

export interface Request {
  cycle: number;
  amount: bigint;
  delegate: string;
  finalizableFrom: number;
  state: RequestState;
  /** For frozen requests: earliest possible time it becomes finalizable (every block at the minimum delay). */
  earliest: Date | null;
  /** For frozen requests: when it becomes finalizable if blocks keep this cycle's pace. */
  likely: Date | null;
}

export interface Statement {
  address: string;
  network: string;
  head: Head;
  constants: Constants;
  delegate: string | null;
  spendable: bigint;
  staked: bigint;
  frozen: bigint;
  finalizable: bigint;
  requests: Request[];
  /** The next frozen request to become finalizable, if any. */
  next: Request | null;
  /** Seconds per block used for `likely` times. */
  pace: number;
}

export function statement(s: Snapshot, network: string): Statement {
  const secondsPerBlock = pace(s.head, s.constants);
  const make = (cycle: number, amount: string, delegate: string, state: RequestState): Request => {
    const from = finalizableFrom(cycle, s.constants);
    const frozen = state === 'frozen';
    return {
      cycle, amount: BigInt(amount), delegate, finalizableFrom: from, state,
      earliest: frozen ? cycleStart(s.head, s.constants, from) : null,
      likely: frozen ? cycleStart(s.head, s.constants, from, secondsPerBlock) : null,
    };
  };
  const requests: Request[] = [];
  for (const r of s.requests?.finalizable ?? []) requests.push(make(r.cycle, r.amount, r.delegate, 'finalizable'));
  const unf = s.requests?.unfinalizable;
  for (const r of unf?.requests ?? []) requests.push(make(r.cycle, r.amount, unf!.delegate, 'frozen'));
  requests.sort((a, b) => a.cycle - b.cycle);

  // The protocol's own split must agree with the rule; if it ever doesn't, the rule changed.
  for (const r of requests) {
    const ruleSays: RequestState = r.finalizableFrom <= s.head.cycle ? 'finalizable' : 'frozen';
    if (ruleSays !== r.state) {
      throw new Error(`the node lists the cycle ${r.cycle} request as ${r.state}, but the rule `
        + `(cycle + unstake_finalization_delay + 1 = ${r.finalizableFrom}, head cycle ${s.head.cycle}) says ${ruleSays}: `
        + `the protocol's unstake rule has changed (protocol ${s.head.protocol})`);
    }
  }

  const sum = (state: RequestState) => requests.filter((r) => r.state === state).reduce((t, r) => t + r.amount, 0n);
  return {
    address: s.address,
    network,
    head: s.head,
    constants: s.constants,
    delegate: s.delegate,
    spendable: s.balance,
    staked: s.staked,
    frozen: sum('frozen'),
    finalizable: sum('finalizable'),
    requests,
    next: requests.find((r) => r.state === 'frozen') ?? null,
    pace: secondsPerBlock,
  };
}
