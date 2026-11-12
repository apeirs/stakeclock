// What the TzKT indexer remembers that a node doesn't: an account's past staking updates,
// and network-wide staked/delegated totals per cycle.
import { getJson, type HttpOptions } from './http.ts';

export type UpdateType = 'stake' | 'unstake' | 'restake' | 'finalize' | 'slash_staked' | 'slash_unstaked' | string;

export interface Update {
  id: number;
  level: number;
  timestamp: string;
  /** For stake/unstake: the cycle it happened in. For finalize/restake: the cycle of the request it settled. */
  cycle: number;
  type: UpdateType;
  amount: bigint;
  baker: string;
  bakerAlias: string | null;
  /** What caused it: 'staking' (a stake/unstake/finalize operation), 'delegation' (a change of
   *  delegate unstakes everything), 'autostaking', 'doubleBaking' and so on. */
  cause: string;
  causeId: number | null;
  /** Operation hash, when the cause is an operation TzKT can resolve. */
  hash: string | null;
}

interface RawUpdate {
  id: number;
  level: number;
  timestamp: string;
  cycle: number;
  type: string;
  amount: number;
  baker: { address: string; alias?: string };
  [k: string]: unknown;
}

/** Which operation tables hold the causes we resolve to hashes. */
const OP_TABLES: Record<string, string> = { staking: 'staking', delegation: 'delegations' };

export function parseUpdate(u: RawUpdate): Update {
  const causeKey = Object.keys(u).find((k) => k.endsWith('OpId') && typeof u[k] === 'number');
  return {
    id: u.id,
    level: u.level,
    timestamp: u.timestamp,
    cycle: u.cycle,
    type: u.type,
    amount: BigInt(u.amount),
    baker: u.baker.address,
    bakerAlias: u.baker.alias ?? null,
    cause: causeKey ? causeKey.slice(0, -'OpId'.length) : 'protocol',
    causeId: causeKey ? (u[causeKey] as number) : null,
    hash: null,
  };
}

export class Tzkt {
  readonly base: string;
  private readonly http: HttpOptions;

  constructor(base: string, http: HttpOptions = {}) {
    this.base = base;
    this.http = http;
  }

  private get<T>(path: string): Promise<T> {
    return getJson<T>(this.base + path, this.http);
  }

  /**
   * The account's staking updates, newest first. Uses /v1/staking/updates rather than
   * /v1/operations/staking: the operations list misses updates caused by something other
   * than a staking operation, such as the full unstake a change of delegate triggers.
   */
  async history(address: string, limit = 20): Promise<Update[]> {
    const raw = await this.get<RawUpdate[]>(`/v1/staking/updates?staker=${address}&sort.desc=id&limit=${limit}`);
    const updates = raw.map(parseUpdate);
    for (const [cause, table] of Object.entries(OP_TABLES)) {
      const ids = [...new Set(updates.filter((u) => u.cause === cause && u.causeId !== null).map((u) => u.causeId))];
      if (ids.length === 0) continue;
      const rows = await this.get<Array<{ id: number; hash: string }>>(
        `/v1/operations/${table}?id.in=${ids.join(',')}&select=id,hash&limit=${ids.length}`);
      const byId = new Map(rows.map((r) => [r.id, r.hash]));
      for (const u of updates) if (u.cause === cause && u.causeId !== null) u.hash = byId.get(u.causeId) ?? null;
    }
    return updates;
  }

  /** Network totals at the end of each of the last `cycles` finished cycles, oldest first. */
  async network(cycles = 90): Promise<CycleTotals[]> {
    const fields = 'cycle,timestamp,totalOwnStaked,totalExternalStaked,totalOwnDelegated,totalExternalDelegated,totalStakers,totalDelegators';
    const raw = await this.get<RawTotals[]>(`/v1/statistics/cyclic?sort.desc=cycle&limit=${cycles}&select=${fields}`);
    return raw.map(parseTotals).reverse();
  }
}

interface RawTotals {
  cycle: number;
  timestamp: string;
  totalOwnStaked: number;
  totalExternalStaked: number;
  totalOwnDelegated: number;
  totalExternalDelegated: number;
  totalStakers: number;
  totalDelegators: number;
}

export interface CycleTotals {
  cycle: number;
  /** Time of the cycle's last block. */
  timestamp: string;
  /** Staked by bakers themselves plus by their stakers (frozen, slashable). */
  staked: bigint;
  /** Delegated: bakers' own liquid balance plus delegators' balances (never frozen). */
  delegated: bigint;
  stakers: number;
  delegators: number;
}

export function parseTotals(r: RawTotals): CycleTotals {
  return {
    cycle: r.cycle,
    timestamp: r.timestamp,
    staked: BigInt(r.totalOwnStaked) + BigInt(r.totalExternalStaked),
    delegated: BigInt(r.totalOwnDelegated) + BigInt(r.totalExternalDelegated),
    stakers: r.totalStakers,
    delegators: r.totalDelegators,
  };
}
