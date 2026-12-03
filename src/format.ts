// Turning statements and histories into text, CSV and SVG.
import { edgePercent, limitText, type Terms } from './baker.ts';
import type { Statement } from './clock.ts';
import type { CycleTotals, Update } from './tzkt.ts';

/** 53623355942n -> "53,623.355942". Mutez in, tez out, exact (bigint), trailing zeros trimmed. */
export function tez(mutez: bigint): string {
  const neg = mutez < 0n;
  const abs = neg ? -mutez : mutez;
  const whole = (abs / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** Whole tez, rounded half up, for tables and charts where decimals are noise. */
export function tezRound(mutez: bigint): string {
  return tez(((mutez + 500_000n) / 1_000_000n) * 1_000_000n);
}

/** Milliseconds -> "2d 11h", "3h 05m", "42m", "<1m". */
export function duration(ms: number): string {
  const m = Math.floor(Math.abs(ms) / 60_000);
  if (m < 1) return '<1m';
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(mm).padStart(2, '0')}m`;
  return `${mm}m`;
}

export function utc(d: Date | string): string {
  return new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function relative(at: Date, now: Date): string {
  const ms = at.getTime() - now.getTime();
  return ms >= 0 ? `in ${duration(ms)}` : `${duration(ms)} ago`;
}

/**
 * Text columns. A column whose body cells are all amounts ("1,234.5" or "1,234.5 tez") is
 * right-aligned, everything else left-aligned. The first row is a header unless `header` is false.
 */
export function table(rows: string[][], header = true): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  const body = header ? rows.slice(1) : rows;
  const numeric = widths.map((_, i) => body.every((r) => /^-?[\d,.]+( tez)?$/.test(r[i] ?? '')));
  return rows
    .map((r) => r.map((cell, i) => (numeric[i] ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))).join('  ').trimEnd())
    .join('\n');
}

export function renderStatement(s: Statement, now: Date): string {
  const out: string[] = [];
  out.push(`${s.address}  ${s.network}, block ${s.head.level}, cycle ${s.head.cycle}, ${utc(s.head.timestamp)}`);
  out.push('');
  out.push(`delegate               ${s.delegate ?? '(none)'}`);
  out.push(table([
    ['spendable', `${tez(s.spendable)} tez`],
    ['staked', `${tez(s.staked)} tez`],
    ['unstaked, frozen', `${tez(s.frozen)} tez`],
    ['unstaked, finalizable', `${tez(s.finalizable)} tez`],
  ], false));
  if (s.requests.length === 0) {
    out.push('', 'No unstake requests.');
  } else {
    out.push('');
    const rows = [['request cycle', 'amount', 'finalizable from', 'likely time', 'state']];
    for (const r of s.requests) {
      rows.push([
        String(r.cycle),
        `${tez(r.amount)} tez`,
        `cycle ${r.finalizableFrom}`,
        r.likely ? `~${utc(r.likely)} (${relative(r.likely, now)})` : '',
        r.state === 'frozen' ? 'frozen' : 'READY, needs finalize',
      ]);
    }
    out.push(table(rows));
  }
  if (s.finalizable > 0n) {
    out.push('', `${tez(s.finalizable)} tez can be finalized now. It stays unspendable until a finalize_unstake`,
      'for this account is included. Anyone may send it (the tez always go to the staker), and the',
      'next stake or unstake by this account finalizes it too. From a shell:',
      `  octez-client finalize unstake for ${s.address}`);
  }
  if (s.delegate && s.staked > 0n) {
    out.push('', `Your baker's terms (edge, room left, queued changes): stakeclock baker ${s.delegate}`);
  }
  const c = s.constants;
  out.push('', `Rule: a request made in cycle N is finalizable from the first block of cycle N + ${c.unstakeFinalizationDelay} + 1`,
    `(unstake_finalization_delay = ${c.unstakeFinalizationDelay}, protocol ${s.head.protocol.slice(0, 8)}).`);
  if (s.next?.earliest && s.next.likely) {
    const early = s.next.likely.getTime() - s.next.earliest.getTime();
    out.push(`Times use this cycle's pace so far (${s.pace.toFixed(3)} s/block, ${c.blocksPerCycle} blocks per cycle).`);
    if (early >= 60_000) out.push(`At the ${c.minimalBlockDelay} s minimum per block, the next one could come ${duration(early)} sooner.`);
  }
  return out.join('\n');
}

export function renderTerms(t: Terms, now: Date): string {
  const out: string[] = [];
  out.push(`${t.baker}  ${t.network}, block ${t.head.level}, cycle ${t.head.cycle}, ${utc(t.head.timestamp)}`, '');
  const capped = t.active.limitMillionth / 1_000_000 > t.limit
    ? ` (baker set ${limitText(t.active.limitMillionth)}, global cap ${t.limits.globalLimitOfStakingOverBaking}x)` : '';
  out.push(table([
    ['own stake', `${tez(t.ownStaked)} tez`],
    ['stakers\' stake', `${tez(t.externalStaked)} tez from ${t.stakers} staker${t.stakers === 1 ? '' : 's'}`],
    ['accepts stakers', t.acceptsStakers ? `yes, up to ${limitText(t.limit * 1_000_000)} own stake = ${tez(t.capacity)} tez${capped}` : 'no (limit 0)'],
    ...(t.acceptsStakers ? [['room left', `${tez(t.room)} tez`]] : []),
    ...(t.acceptsStakers || t.externalStaked > 0n
      ? [['edge', `${edgePercent(t.active.edgeBillionth)} of the stakers' rewards go to the baker`]] : []),
  ], false));

  if (t.changes.length > 0) {
    out.push('', `Queued changes (a baker must send them at least ${t.limits.delegateParametersActivationDelay} full cycles ahead):`);
    for (const c of t.changes) {
      const what: string[] = [];
      if (c.from.edgeBillionth !== c.to.edgeBillionth) what.push(`edge ${edgePercent(c.from.edgeBillionth)} -> ${edgePercent(c.to.edgeBillionth)}`);
      if (c.from.limitMillionth !== c.to.limitMillionth) what.push(`limit ${limitText(c.from.limitMillionth)} -> ${limitText(c.to.limitMillionth)}`);
      out.push(`  from cycle ${c.cycle} (~${utc(c.likely)}, ${relative(c.likely, now)}): ${what.join(', ') || 'same parameters sent again'}`);
      if (c.to.edgeBillionth === 1_000_000_000 && c.from.edgeBillionth !== c.to.edgeBillionth) {
        out.push('    with a 100% edge the baker keeps all of its stakers\' rewards');
      }
      if (c.to.limitMillionth === 0 && c.from.limitMillionth !== 0) {
        out.push('    with limit 0 all stakers\' stake counts as delegated, while it stays frozen and slashable');
      }
    }
  }
  if (t.overstaked > 0n) {
    out.push('', `Over the limit: ${tez(t.overstaked)} tez of the stakers' stake counts as delegated for baking power,`,
      'yet stays frozen and slashable like the rest.');
  }
  if (t.overdelegated > 0n) {
    out.push('', `Overdelegated: ${tez(t.overdelegated)} tez of delegation (beyond ${t.limits.limitOfDelegationOverBaking}x own stake) adds no baking power.`);
  }
  out.push('', t.ruleCheck
    ? `Check: these numbers give the node's own baking power, ${tez(t.bakingPower)} tez (protocol ${t.head.protocol.slice(0, 8)}).`
    : `WARNING: these numbers do not give the node's baking power (${tez(t.bakingPower)} tez); the protocol's stake rules may have changed (protocol ${t.head.protocol.slice(0, 8)}).`);
  return out.join('\n');
}

const CAUSE_LABEL: Record<string, string> = {
  staking: 'staking op',
  delegation: 'delegate changed',
  autostaking: 'autostake',
  protocol: 'protocol',
};

export function renderHistory(address: string, updates: Update[]): string {
  if (updates.length === 0) return `${address}: no staking updates recorded.`;
  const rows = [['time (UTC)', 'type', 'amount', 'cycle', 'baker', 'caused by', 'operation']];
  for (const u of updates) {
    rows.push([
      u.timestamp.slice(0, 16).replace('T', ' '),
      u.type,
      `${tez(u.amount)} tez`,
      String(u.cycle),
      u.bakerAlias ?? short(u.baker),
      CAUSE_LABEL[u.cause] ?? u.cause,
      u.hash ?? (u.causeId !== null ? `#${u.causeId}` : ''),
    ]);
  }
  return `${address}: last ${updates.length} staking updates, newest first\n\n${table(rows)}`;
}

function short(a: string): string {
  return `${a.slice(0, 8)}…${a.slice(-4)}`;
}

export function csvCell(v: string | number | bigint): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function totalsCsv(rows: CycleTotals[]): string {
  const head = 'cycle,end_of_cycle_utc,staked_tez,delegated_tez,staked_share,stakers,delegators';
  const lines = rows.map((r) => [
    r.cycle, r.timestamp, tez(r.staked).replace(/,/g, ''), tez(r.delegated).replace(/,/g, ''),
    share(r).toFixed(4), r.stakers, r.delegators,
  ].map(csvCell).join(','));
  return [head, ...lines].join('\n') + '\n';
}

/** Staked tez as a fraction of staked + delegated. */
export function share(r: CycleTotals): number {
  const total = r.staked + r.delegated;
  return total === 0n ? 0 : Number((r.staked * 1_000_000n) / total) / 1_000_000;
}

/** Drop the cycles before staking existed (all zero), so charts start where the story starts. */
export function fromFirstStake(rows: CycleTotals[]): CycleTotals[] {
  const i = rows.findIndex((r) => r.staked > 0n);
  return i < 0 ? [] : rows.slice(i);
}

export function renderTotals(rows: CycleTotals[], width = 40): string {
  if (rows.length === 0) return 'No cycles with staking in range.';
  const max = rows.reduce((m, r) => (r.staked + r.delegated > m ? r.staked + r.delegated : m), 0n);
  const bar = (v: bigint) => Math.round(Number((v * BigInt(width) * 1000n) / (max || 1n)) / 1000);
  const out = ['Network staked (#) and delegated (.) tez at the end of each cycle', ''];
  const rowsOut = [['cycle', 'end (UTC)', 'staked', 'delegated', 'staked %', 'stakers', '']];
  for (const r of rows) {
    const s = bar(r.staked);
    const d = Math.max(0, bar(r.staked + r.delegated) - s);
    rowsOut.push([String(r.cycle), r.timestamp.slice(0, 10), tezRound(r.staked), tezRound(r.delegated),
      (share(r) * 100).toFixed(1), String(r.stakers), '#'.repeat(s) + '.'.repeat(d)]);
  }
  out.push(table(rowsOut));
  return out.join('\n');
}

/** A small, dependency-free SVG line chart of staked and delegated tez per cycle. */
export function totalsSvg(rows: CycleTotals[], title = 'Tezos: staked and delegated tez per cycle'): string {
  const W = 760, H = 320, L = 70, R = 20, T = 40, B = 40;
  const n = rows.length;
  const maxM = rows.reduce((m, r) => Math.max(m, Number(r.staked / 1_000_000n), Number(r.delegated / 1_000_000n)), 1);
  const step = 10 ** Math.floor(Math.log10(maxM));
  const top = Math.ceil(maxM / step) * step;
  const x = (i: number) => L + (n <= 1 ? 0 : (i * (W - L - R)) / (n - 1));
  const y = (tezAmount: number) => T + (H - T - B) * (1 - tezAmount / top);
  const line = (pick: (r: CycleTotals) => bigint) =>
    rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(Number(pick(r) / 1_000_000n)).toFixed(1)}`).join(' ');
  const ticks: string[] = [];
  for (let v = 0; v <= top; v += step) {
    ticks.push(`<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#ddd"/>`
      + `<text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v / 1e6}M</text>`);
  }
  const first = rows[0], last = rows[n - 1];
  // Mark the cycle external staking opened (first cycle with stakers), when it is in range and not the first.
  const open = rows.findIndex((r) => r.stakers > 0);
  const marker = open > 0
    ? `<line x1="${x(open).toFixed(1)}" x2="${x(open).toFixed(1)}" y1="${T}" y2="${H - B}" stroke="#2c7be5" stroke-dasharray="4 3"/>`
      + `<text x="${(x(open) + 4).toFixed(1)}" y="${T + 12}" fill="#2c7be5">staking opens to all, cycle ${rows[open]!.cycle}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="12">
<rect width="${W}" height="${H}" fill="#fff"/>
<text x="${L}" y="22" font-size="15" font-weight="bold">${title}</text>
${ticks.join('\n')}
${marker}
<path d="${line((r) => r.delegated)}" fill="none" stroke="#8a8a8a" stroke-width="2"/>
<path d="${line((r) => r.staked)}" fill="none" stroke="#2c7be5" stroke-width="2.5"/>
<text x="${L}" y="${H - 12}">cycle ${first?.cycle ?? ''} (${first?.timestamp.slice(0, 10) ?? ''})</text>
<text x="${W - R}" y="${H - 12}" text-anchor="end">cycle ${last?.cycle ?? ''} (${last?.timestamp.slice(0, 10) ?? ''})</text>
<text x="${W - R}" y="22" text-anchor="end"><tspan fill="#2c7be5">staked</tspan>  <tspan fill="#8a8a8a">delegated</tspan></text>
</svg>
`;
}
