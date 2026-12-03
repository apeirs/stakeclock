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
  global_limit_of_staking_over_baking?: number;
  limit_of_delegation_over_baking?: number;
  edge_of_staking_over_delegation?: number;
  delegate_parameters_activation_delay?: number;
}

/** Protocol constants that bound what a baker's stakers and delegators count for. */
export interface StakeLimits {
  /** Cap on any baker's limit_of_staking_over_baking (9 since Quebec). */
  globalLimitOfStakingOverBaking: number;
  /** Delegated tez beyond this many times the baker's own stake add no baking power. */
  limitOfDelegationOverBaking: number;
  /** A staked tez weighs this many delegated tez in baking power. */
  edgeOfStakingOverDelegation: number;
  /** Cycles before new delegate parameters apply. */
  delegateParametersActivationDelay: number;
}

/** A baker's staking parameters, in the protocol's units. */
export interface StakingParams {
  /** Millionths: 9000000 = stakers may add up to 9 times the baker's own stake. 0 = no stakers. */
  limitMillionth: number;
  /** Billionths: 50000000 = the baker keeps 5% of the stakers' rewards. */
  edgeBillionth: number;
}

export interface BakerSnapshot {
  node: string;
  head: Head;
  constants: Constants;
  limits: StakeLimits;
  baker: string;
  ownStaked: bigint;
  externalStaked: bigint;
  /** Accounts staking with this baker, the baker itself not counted. */
  stakers: number;
  active: StakingParams;
  /** Changes already sent, with the cycle each takes effect. */
  pending: Array<{ cycle: number; params: StakingParams }>;
  /** Lowest delegated amount so far this cycle: what baking rights are computed from. */
  minDelegated: bigint;
  /** The node's own figure, used to check the rules in baker.ts. */
  bakingPower: bigint;
}

interface RawParams { limit_of_staking_over_baking_millionth: number; edge_of_baking_over_staking_billionth: number }

const params = (p: RawParams): StakingParams =>
  ({ limitMillionth: p.limit_of_staking_over_baking_millionth, edgeBillionth: p.edge_of_baking_over_staking_billionth });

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

export function parseStakeLimits(c: RawConstants): StakeLimits {
  const need = (v: number | undefined, name: string) => {
    if (typeof v !== 'number') throw new Error(`this protocol does not publish ${name} in its constants`);
    return v;
  };
  return {
    globalLimitOfStakingOverBaking: need(c.global_limit_of_staking_over_baking, 'global_limit_of_staking_over_baking'),
    limitOfDelegationOverBaking: need(c.limit_of_delegation_over_baking, 'limit_of_delegation_over_baking'),
    edgeOfStakingOverDelegation: need(c.edge_of_staking_over_delegation, 'edge_of_staking_over_delegation'),
    delegateParametersActivationDelay: need(c.delegate_parameters_activation_delay, 'delegate_parameters_activation_delay'),
  };
}

/**
 * A load-balanced endpoint (rpc.tzbeta.net) can hand out a head that the backend answering the next
 * read hasn't seen yet, and that backend answers 404. Worth asking the next node, unlike other 404s.
 */
class BlockNotHereYet extends HttpError {
  override get retryable(): boolean {
    return true;
  }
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
  snapshot(address: string): Promise<Snapshot> {
    return this.firstNode((node) => this.snapshotFrom(node, address));
  }

  /** A baker's staking terms and stake, from the first node that answers every read. */
  baker(address: string): Promise<BakerSnapshot> {
    return this.firstNode((node) => this.bakerFrom(node, address));
  }

  private async firstNode<T>(read: (node: string) => Promise<T>): Promise<T> {
    const errors: string[] = [];
    for (const node of this.nodes) {
      try {
        return await read(node);
      } catch (e) {
        if (!(e instanceof HttpError) || !e.retryable) throw e;
        errors.push(e.message);
      }
    }
    throw new Error(`no RPC node answered:\n  ${errors.join('\n  ')}`);
  }

  private async get<T>(node: string, path: string): Promise<T> {
    try {
      return await getJson<T>(node + path, this.http);
    } catch (e) {
      // A 404 under a block hash: data missing, or a backend without the block? Ask once more, then
      // ask for the block's header.
      const hash = e instanceof HttpError && e.status === 404 ? /^\/chains\/main\/blocks\/(B\w{50})\//.exec(path)?.[1] : undefined;
      if (hash && !path.endsWith('/header')) {
        await new Promise((r) => setTimeout(r, this.http.retryDelayMs ?? 1000));
        try {
          return await getJson<T>(node + path, this.http);
        } catch (again) {
          if (!(again instanceof HttpError && again.status === 404)) throw again;
        }
        const known = await getJson(`${node}/chains/main/blocks/${hash}/header`, this.http).then(() => true,
          (h) => !(h instanceof HttpError && h.status === 404));
        if (!known) throw new BlockNotHereYet(node + path, 404, `${node} does not have block ${hash} yet`);
      }
      throw e;
    }
  }

  /** Head, cycle position, the cycle's first block and constants, all pinned to one block. */
  private async pin(node: string): Promise<{ b: string; head: Head; raw: RawConstants }> {
    const header = await this.get<{ hash: string; level: number; timestamp: string; protocol: string }>(
      node, '/chains/main/blocks/head/header');
    const b = `/chains/main/blocks/${header.hash}`;
    // One read at a time: public nodes rate-limit bursts (rpc.tzkt.io answers 429 to five at once).
    const level = await this.get<{ cycle: number; cycle_position: number }>(node, `${b}/helpers/current_level`);
    // Past blocks are final, so addressing the cycle's first block by level is safe.
    const first = level.cycle_position === 0
      ? header
      : await this.get<{ timestamp: string }>(node, `/chains/main/blocks/${header.level - level.cycle_position}/header`);
    const raw = await this.get<RawConstants>(node, `${b}/context/constants`);
    const head: Head = {
      hash: header.hash,
      level: header.level,
      timestamp: header.timestamp,
      protocol: header.protocol,
      cycle: level.cycle,
      cyclePosition: level.cycle_position,
      cycleStartTimestamp: first.timestamp,
    };
    return { b, head, raw };
  }

  async snapshotFrom(node: string, address: string): Promise<Snapshot> {
    const { b, head, raw } = await this.pin(node);
    const c = `${b}/context/contracts/${address}`;
    const contract = await this.get<{ balance: string; delegate?: string }>(node, c);
    const staked = await this.get<string | null>(node, `${c}/staked_balance`);
    const requests = await this.get<UnstakeRequests | null>(node, `${c}/unstake_requests`);
    return {
      node,
      head,
      constants: parseConstants(raw),
      address,
      balance: BigInt(contract.balance),
      delegate: contract.delegate ?? null,
      staked: BigInt(staked ?? 0),
      requests,
    };
  }

  async bakerFrom(node: string, address: string): Promise<BakerSnapshot> {
    const { b, head, raw } = await this.pin(node);
    const d = `${b}/context/delegates/${address}`;
    let ownStaked: string;
    try {
      ownStaked = await this.get<string>(node, `${d}/own_staked`);
    } catch (e) {
      // Nodes answer 500 "delegate.not_registered" for an address that never registered as a baker.
      if (e instanceof HttpError && /delegate\.not_registered/.test(e.message)) {
        throw new Error(`${address} is not a baker (the node says delegate.not_registered)`);
      }
      throw e;
    }
    const active = await this.get<RawParams>(node, `${d}/active_staking_parameters`);
    const pending = await this.get<Array<{ cycle: number; parameters: RawParams }>>(node, `${d}/pending_staking_parameters`);
    const externalStaked = await this.get<string>(node, `${d}/external_staked`);
    const stakers = await this.get<Array<{ staker: string }>>(node, `${d}/stakers`);
    const minDelegated = await this.get<{ amount: string }>(node, `${d}/min_delegated_in_current_cycle`);
    const bakingPower = await this.get<string>(node, `${d}/baking_power`);
    return {
      node,
      head,
      constants: parseConstants(raw),
      limits: parseStakeLimits(raw),
      baker: address,
      ownStaked: BigInt(ownStaked),
      externalStaked: BigInt(externalStaked),
      stakers: stakers.filter((s) => s.staker !== address).length,
      active: params(active),
      pending: pending.map((p) => ({ cycle: p.cycle, params: params(p.parameters) })).sort((x, y) => x.cycle - y.cycle),
      minDelegated: BigInt(minDelegated.amount),
      bakingPower: BigInt(bakingPower),
    };
  }
}
