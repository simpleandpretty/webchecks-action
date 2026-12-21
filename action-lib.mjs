// The Action's parts that don't touch the network: inputs, score drops, the summary and the pull request comment.
// lib.mjs is the Web checks CLI's own (webchecks repo, cli/lib.mjs), copied as it is: keep the two in step.
import { CHECKS, UsageError, parseArgs, verdictOf, EXIT } from './lib.mjs';

/** An input as GitHub passes it to a JavaScript action (INPUT_<NAME>, spaces as underscores, upper case). */
export const input = (env, name) => (env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '').trim();

/** The CLI's options from the Action's inputs, plus the Action's own (compare-to, fail-on-drop, comment). */
export function optionsFrom(env) {
  const url = input(env, 'url');
  if (!url) throw new UsageError('The url input is required: the page to check.');
  const args = [url];
  const checks = input(env, 'checks');
  if (checks) args.push('--check', checks);
  const lang = input(env, 'lang');
  if (lang) args.push('--lang', lang);
  for (const name of ['fail-under', 'fail-on']) {
    const v = input(env, name);
    if (v) args.push(`--${name}`, v);
  }
  const o = parseArgs(args);
  const drop = input(env, 'fail-on-drop');
  let failOnDrop = null;
  if (drop) {
    failOnDrop = Number(drop);
    if (!Number.isFinite(failOnDrop) || failOnDrop < 0 || failOnDrop > 100)
      throw new UsageError('fail-on-drop takes a number of points from 0 to 100.');
  }
  const compareTo = input(env, 'compare-to') || null;
  if (compareTo && /\s/.test(compareTo)) throw new UsageError('compare-to takes one address.');
  const comment = !/^(false|no|off|0)$/i.test(input(env, 'comment') || 'true');
  return { ...o, failOnDrop, compareTo, comment };
}

/** The tool key a result carries ('email-security' for the Security check) as the check's public name. */
const keyOf = (tool) => (tool === 'email-security' ? 'security' : tool);

/**
 * Each check's score change: against the same check on compare-to when given, else against the address's last
 * check (the API's `previous`). A check with no score, or nothing to compare with, has no change.
 */
export function changesOf(items, baseline) {
  const base = new Map((baseline ?? []).filter((b) => typeof b.result?.score === 'number').map((b) => [keyOf(b.tool), b.result]));
  return items.map((it) => {
    const r = it.result;
    if (!r || typeof r.score !== 'number') return { ...it, from: null, change: null };
    if (baseline) {
      const b = base.get(keyOf(it.tool));
      return b ? { ...it, from: { score: b.score, label: 'compare-to' }, change: r.score - b.score } : { ...it, from: null, change: null };
    }
    const p = r.previous;
    return p && typeof p.score === 'number'
      ? { ...it, from: { score: p.score, label: 'last check', at: p.at }, change: r.score - p.score }
      : { ...it, from: null, change: null };
  });
}

/** The CLI's verdict (fail-under, fail-on), plus fail-on-drop. */
export function verdict(o, rows) {
  const v = verdictOf(o, rows);
  const reasons = [...v.reasons];
  if (o.failOnDrop !== null)
    for (const r of rows)
      if (r.change !== null && -r.change > o.failOnDrop)
        reasons.push(
          `${r.name} dropped ${-r.change} points (${r.from.score} to ${r.result.score}), more than ${o.failOnDrop}, since the ${r.from.label}.`,
        );
  const exit = v.exit === EXIT.unchecked ? EXIT.unchecked : reasons.length ? EXIT.failed : EXIT.ok;
  return { reasons, exit };
}

/** The score across the checks that ran: the hub's when all ran, else the plain average, Sport blocks left out. */
export function overallScore(overall, rows) {
  if (overall && typeof overall.score === 'number') return overall.score;
  const s = rows.filter((r) => keyOf(r.tool) !== 'sport-blocks' && typeof r.result?.score === 'number').map((r) => r.result.score);
  return s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null;
}

/** Text that came from the API or the inputs, safe inside a Markdown table cell. */
export const cell = (s) =>
  String(s)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])
    .replace(/([\\|`*_[\]])/g, '\\$1');

const change = (r) => {
  if (r.change === null) return '';
  if (r.change === 0) return 'No change';
  return r.change > 0 ? `▲ ${r.change}` : `▼ ${-r.change}`;
};

/** The marker that finds the Action's own comment again: one comment per checked address. */
export const marker = (url) => `<!-- webchecks-action ${encodeURIComponent(url.toLowerCase())} -->`;

/** The results as Markdown: the job summary, and the pull request comment (with its marker). */
export function markdown({ url, overall, rows, v, score, reportUrl, compareTo }) {
  const out = [];
  out.push(`### Web checks for ${cell(url)}${score !== null ? `: ${score}/100` : ''}`);
  if (overall?.summary) out.push('', cell(overall.summary));
  out.push('', '| Check | Score | Change | Fix first |', '| --- | --- | --- | --- |');
  for (const r of rows) {
    if (r.error) {
      out.push(`| ${cell(r.name)} | Couldn't run | | ${cell(r.error)} |`);
      continue;
    }
    const top = r.result.issues?.[0];
    const name = r.result.reportUrl ? `[${cell(r.name)}](${r.result.reportUrl})` : cell(r.name);
    out.push(
      `| ${name} | ${typeof r.result.score === 'number' ? `${r.result.score}/100` : 'No score'} | ${change(r)} | ${top ? cell(top.title) : 'Nothing to fix'} |`,
    );
  }
  const compared = rows.find((r) => r.from);
  if (compared) out.push('', compareTo ? `Changes compared with ${cell(compareTo)}.` : 'Changes since the address’s last check.');
  if (v.reasons.length) out.push('', '**Failed**', ...v.reasons.map((x) => `- ${cell(x)}`));
  else if (v.exit === EXIT.ok) out.push('', 'Passed.');
  if (reportUrl) out.push('', `[Full report on webchecks.app](${reportUrl})`);
  return out.join('\n');
}

/** The pull request number from the event GitHub ran the workflow for, or null. */
export function pullNumber(eventName, event) {
  if (!/^pull_request(_target)?$/.test(eventName ?? '')) return null;
  const n = event?.pull_request?.number ?? event?.number;
  return Number.isInteger(n) ? n : null;
}

export { CHECKS, EXIT, UsageError };
