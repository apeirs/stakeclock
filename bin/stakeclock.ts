#!/usr/bin/env node
// stakeclock command line.
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkAddress } from '../src/address.ts';
import { terms } from '../src/baker.ts';
import { statement } from '../src/clock.ts';
import { renderHistory, renderStatement, renderTerms, renderTotals, totalsCsv, totalsSvg, fromFirstStake } from '../src/format.ts';
import type { Fetch } from '../src/http.ts';
import { network } from '../src/networks.ts';
import { Rpc } from '../src/rpc.ts';
import { Tzkt } from '../src/tzkt.ts';

const HELP = `stakeclock: when does unstaked tez become spendable?

  stakeclock <address>                    staking statement: balances, unstake requests,
                                          the cycle and time each one becomes finalizable
  stakeclock baker <baker address>       a baker's terms for stakers: limit, room left,
                                          edge, queued changes and when they apply
  stakeclock history <address> [--limit 20]
                                          staking updates TzKT recorded, with their cause
  stakeclock network [--cycles 90] [--csv] [--svg FILE]
                                          network staked/delegated tez per cycle

  --network mainnet|shadownet   (default mainnet)
  --rpc URL                     RPC node (repeatable; tried in order)
  --tzkt URL                    TzKT API base
  --json                        machine-readable output
  --timeout MS                  per request (default 15000)

Read-only: no keys, no wallet, no transactions.
`;

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  fetch?: Fetch;
  now?: () => Date;
}

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);

export async function main(argv: string[], io: Io): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        network: { type: 'string', default: 'mainnet' },
        rpc: { type: 'string', multiple: true },
        tzkt: { type: 'string' },
        json: { type: 'boolean', default: false },
        csv: { type: 'boolean', default: false },
        svg: { type: 'string' },
        limit: { type: 'string', default: '20' },
        cycles: { type: 'string', default: '90' },
        timeout: { type: 'string', default: '15000' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values: o, positionals: p } = args;
  if (o.help || p.length === 0) {
    io.out(HELP);
    return p.length === 0 && !o.help ? 2 : 0;
  }

  try {
    const net = network(o.network, o.rpc, o.tzkt);
    const http = { fetch: io.fetch, timeoutMs: positiveInt(o.timeout, '--timeout') };
    const now = io.now?.() ?? new Date();
    const [cmd, arg] = ['history', 'network', 'status', 'baker'].includes(p[0]!) ? [p[0], p[1]] : ['status', p[0]];

    if (cmd === 'network') {
      const rows = fromFirstStake(await new Tzkt(net.tzkt, http).network(positiveInt(o.cycles, '--cycles')));
      if (o.svg) {
        writeFileSync(o.svg, totalsSvg(rows));
        io.err(`wrote ${o.svg}`);
      }
      io.out(o.json ? json(rows) : o.csv ? totalsCsv(rows).trimEnd() : renderTotals(rows));
      return 0;
    }

    if (!arg) throw new Error(`${cmd} needs an address`);
    checkAddress(arg);

    if (cmd === 'history') {
      const updates = await new Tzkt(net.tzkt, http).history(arg, positiveInt(o.limit, '--limit'));
      io.out(o.json ? json(updates) : renderHistory(arg, updates));
      return 0;
    }

    if (cmd === 'baker') {
      const t = terms(await new Rpc(net.rpc, http).baker(arg), net.name);
      io.out(o.json ? json(t) : renderTerms(t, now));
      return 0;
    }

    const snap = await new Rpc(net.rpc, http).snapshot(arg);
    const st = statement(snap, net.name);
    io.out(o.json ? json({ ...st, node: snap.node }) : renderStatement(st, now));
    return 0;
  } catch (e) {
    io.err(`stakeclock: ${(e as Error).message}`);
    return 1;
  }
}

function positiveInt(v: string, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number, got ${JSON.stringify(v)}`);
  return n;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const code = await main(process.argv.slice(2), {
    out: (s) => process.stdout.write(s + '\n'),
    err: (s) => process.stderr.write(s + '\n'),
  });
  process.exitCode = code;
}
