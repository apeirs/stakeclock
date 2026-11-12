// Reads an account's staking state straight from a Tezos node, all at one block.
//
// Every read after the first is made against the block hash the first one returned, so
// the numbers can't straddle a cycle boundary. If a node fails (no answer, 429, 5xx),
// the whole snapshot is taken again from the next node; a 404 is an answer, not a failure.
import { getJson, HttpError, type HttpOptions } from './http.ts';

export interface Head {
  hash: string;
  level: number;
  timestamp: string;
  protocol: string;
  cycle: number;
  /** Position of the head in its cycle (0 = the cycle's first block). */
  cyclePosition: number;
  /** Timestamp of the current cycle's first block: with cyclePosition it gives the real pace. */
  cycleStartTimestamp: string;
}

export interface Constants {
  blocksPerCycle: number;
  /** Seconds between blocks when every block is baked at round 0. */
  minimalBlockDelay: number;
  consensusRightsDelay: number;
  /** Cycles an unstake request stays frozen after the cycle it was made in. */
  unstakeFinalizationDelay: number;
}

export interface UnstakeRequests {
  finalizable: Array<{ delegate: string; cycle: number; amount: string }>;
  unfinalizable: { delegate: string; requests: Array<{ cycle: number; amount: string }> };
}

export interface Snapshot {
  node: string;
  head: Head;
  constants: Constants;
  address: string;
  /** Spendable balance in mutez (excludes staked and unstaked tez). */
  balance: bigint;
  delegate: string | null;
  staked: bigint;
  requests: UnstakeRequests | null;
}

interface RawConstants {
  blocks_per_cycle: number;
  minimal_block_delay: string;
  consensus_rights_delay: number;
  unstake_finalization_delay?: number;
}

function required(v: number | undefined): number {
  if (typeof v !== 'number') {
    throw new Error('this protocol does not publish unstake_finalization_delay in its constants; '
      + 'stakeclock needs it to date unstake requests');
  }
  return v;
}

export function parseConstants(c: RawConstants): Constants {
  return {
    blocksPerCycle: c.blocks_per_cycle,
    minimalBlockDelay: Number(c.minimal_block_delay),
    consensusRightsDelay: c.consensus_rights_delay,
    unstakeFinalizationDelay: required(c.unstake_finalization_delay),
  };
}

export class Rpc {
  readonly nodes: string[];
  private readonly http: HttpOptions;

  constructor(nodes: string[], http: HttpOptions = {}) {
    if (nodes.length === 0) throw new Error('no RPC node given');
    this.nodes = [...nodes];
    this.http = http;
  }

  /** Take a snapshot from the first node that answers every read. */
  async snapshot(address: string): Promise<Snapshot> {
    const errors: string[] = [];
    for (const node of this.nodes) {
      try {
        return await this.snapshotFrom(node, address);
      } catch (e) {
        if (!(e instanceof HttpError) || !e.retryable) throw e;
        errors.push(e.message);
      }
    }
    throw new Error(`no RPC node answered:\n  ${errors.join('\n  ')}`);
  }

  private get<T>(node: string, path: string): Promise<T> {
    return getJson<T>(node + path, this.http);
  }

  async snapshotFrom(node: string, address: string): Promise<Snapshot> {
    const header = await this.get<{ hash: string; level: number; timestamp: string; protocol: string }>(
      node, '/chains/main/blocks/head/header');
    const b = `/chains/main/blocks/${header.hash}`;
    const c = `${b}/context/contracts/${address}`;
    // One read at a time: public nodes rate-limit bursts (rpc.tzkt.io answers 429 to five at once).
    const level = await this.get<{ cycle: number; cycle_position: number }>(node, `${b}/helpers/current_level`);
    // Past blocks are final, so addressing the cycle's first block by level is safe.
    const first = level.cycle_position === 0
      ? header
      : await this.get<{ timestamp: string }>(node, `/chains/main/blocks/${header.level - level.cycle_position}/header`);
    const rawConstants = await this.get<RawConstants>(node, `${b}/context/constants`);
    const contract = await this.get<{ balance: string; delegate?: string }>(node, c);
    const staked = await this.get<string | null>(node, `${c}/staked_balance`);
    const requests = await this.get<UnstakeRequests | null>(node, `${c}/unstake_requests`);
    return {
      node,
      head: {
        hash: header.hash,
        level: header.level,
        timestamp: header.timestamp,
        protocol: header.protocol,
        cycle: level.cycle,
        cyclePosition: level.cycle_position,
        cycleStartTimestamp: first.timestamp,
      },
      constants: parseConstants(rawConstants),
      address,
      balance: BigInt(contract.balance),
      delegate: contract.delegate ?? null,
      staked: BigInt(staked ?? 0),
      requests,
    };
  }
}
