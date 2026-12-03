// Replays recorded API answers (test/fixtures/*.json, made by scripts/record-fixtures.ts).
import { readFileSync } from 'node:fs';
import type { Fetch } from '../src/http.ts';

export type Tape = Record<string, unknown>;

export function fixture(name: string): Tape {
  return JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8')) as Tape;
}

export interface Replay {
  fetch: Fetch;
  /** Every URL requested, in order. */
  calls: string[];
  /** Most requests that were in flight at the same time. */
  maxInFlight: number;
}

/** A fetch that answers from tapes. Unknown URLs fail like a dead host (no HTTP answer). */
export function replay(...tapes: Tape[]): Replay {
  const all: Tape = Object.assign({}, ...tapes);
  const r: Replay = { calls: [], maxInFlight: 0, fetch: async () => new Response() };
  let inFlight = 0;
  r.fetch = async (url) => {
    r.calls.push(url);
    inFlight++;
    r.maxInFlight = Math.max(r.maxInFlight, inFlight);
    try {
      await new Promise((res) => setTimeout(res, 1));
      if (!(url in all)) throw new TypeError(`fetch failed (no fixture for ${url})`);
      const body = all[url];
      if (body && typeof body === 'object' && '$status' in body) {
        const { $status, $body } = body as { $status: number; $body?: string };
        return new Response($body ?? '', { status: $status });
      }
      return new Response(body === null ? '' : JSON.stringify(body), { status: 200 });
    } finally {
      inFlight--;
    }
  };
  return r;
}

/** The same tape, served under another node's base URL. */
export function rebase(tape: Tape, from: string, to: string): Tape {
  return Object.fromEntries(Object.entries(tape).map(([k, v]) => [k.replace(from, to), v]));
}

/** First value whose URL ends with `suffix`. */
export function at<T>(tape: Tape, suffix: string): T {
  const k = Object.keys(tape).find((u) => u.endsWith(suffix));
  if (!k) throw new Error(`no ${suffix} in tape`);
  return tape[k] as T;
}

export const MAINNET = 'https://rpc.tzkt.io/mainnet';
