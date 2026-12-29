// The Web checks CLI's parts that don't touch the network or the terminal: arguments, the API request, the readable
// output and the exit code. bin/webchecks.mjs wires them up. No dependencies: Node 18+'s own fetch.

export const VERSION = '0.2.0';
export const DEFAULT_API = 'https://webchecks.app/api/v1';

/** The checks by their names in the API's paths. */
export const CHECKS = ['ai-visibility', 'security', 'accessibility', 'design', 'performance', 'sport-blocks', 'seo', 'broken-links'];
const ALIASES = {
  ai: 'ai-visibility',
  email: 'security',
  'email-security': 'security',
  a11y: 'accessibility',
  speed: 'performance',
  blocks: 'sport-blocks',
  links: 'broken-links',
};
export const LANGS = ['en', 'es', 'fr', 'de', 'it', 'pt'];

/** Exit codes: 0 fine, 1 a --fail-under or --fail-on threshold failed, 2 a usage mistake, 3 nothing could be checked. */
export const EXIT = { ok: 0, failed: 1, usage: 2, unchecked: 3 };

export const HELP = `Web checks: free website checks from the command line (webchecks.app).

Usage
  webchecks <address> [options]          run every check, or the ones in --check
  webchecks guide <check> <issue-id>     show the fix guide for an issue

Options
  -c, --check <name>      one check, or several separated by commas:
                          ${CHECKS.join(', ')}
  -l, --lang <code>       language of the results: ${LANGS.join(', ')} (default en)
      --json              print the API's JSON instead of the summary
      --fail-under <n>    exit 1 if any check scores under n (0-100)
      --fail-on <status>  exit 1 if any issue is needs-fixing, or worth-fixing (or worse)
  -q, --quiet             print nothing but errors (use with the --fail options)
      --api <url>         another API address (default ${DEFAULT_API}, or WEBCHECKS_API)
  -h, --help              this help
  -v, --version           the version

Examples
  npx webchecks example.com
  npx webchecks example.com/pricing --check accessibility,design --fail-under 90
  npx webchecks you@example.com --check security --json
  npx webchecks guide security dmarc-record

Exit codes: 0 fine, 1 a threshold failed, 2 usage mistake, 3 nothing could be checked.
Limits are the website's: a few checks a minute and 10 a day per check. A check of the same
address from the last 10 minutes is reused and doesn't count.

A free API key gives you your own 10 a day, for servers and CI that share a connection. Put it in
WEBCHECKS_API_KEY. Get one at https://webchecks.app/integrations/api#key`;

export class UsageError extends Error {}

/**
 * The Authorization header for WEBCHECKS_API_KEY, or none without one. Only from the environment: an option would leave
 * the key in the shell's history and CI logs. Its shape is checked here, as fetch's own error would print the key, and
 * no message repeats it. Never sent unencrypted, except to this machine.
 */
export function authFor(api, value) {
  const key = (value ?? '').trim();
  if (!key) return {};
  if (!/^wc_[A-Za-z0-9]{24}$/.test(key))
    throw new UsageError("WEBCHECKS_API_KEY isn't a Web checks key: they start with wc_ and have 27 characters.");
  let url;
  try {
    url = new URL(api);
  } catch {
    throw new UsageError('--api needs a full address, e.g. https://webchecks.app/api/v1.');
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new UsageError('A key is only sent over https.');
  return { authorization: `Bearer ${key}` };
}

/** Parses the command line (without node and the script). */
export function parseArgs(argv) {
  const o = {
    checks: [],
    lang: 'en',
    json: false,
    quiet: false,
    failUnder: null,
    failOn: null,
    api: null,
    help: false,
    version: false,
    positional: [],
  };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('-')) throw new UsageError(`${name} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    if (a.startsWith('--') && a.includes('=')) [a, inline] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];
    const take = (name) => {
      if (inline !== undefined) return inline;
      const v = value(i, name);
      i++;
      return v;
    };
    switch (a) {
      case '-h':
      case '--help':
        o.help = true;
        break;
      case '-v':
      case '--version':
        o.version = true;
        break;
      case '--json':
        o.json = true;
        break;
      case '-q':
      case '--quiet':
        o.quiet = true;
        break;
      case '-c':
      case '--check':
        for (const c of take('--check')
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)) {
          const name = ALIASES[c] ?? c;
          if (!CHECKS.includes(name)) throw new UsageError(`Unknown check "${c}". Checks: ${CHECKS.join(', ')}.`);
          if (!o.checks.includes(name)) o.checks.push(name);
        }
        break;
      case '-l':
      case '--lang': {
        const l = take('--lang').toLowerCase();
        if (!LANGS.includes(l)) throw new UsageError(`--lang must be one of ${LANGS.join(', ')}.`);
        o.lang = l;
        break;
      }
      case '--fail-under': {
        const n = Number(take('--fail-under'));
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new UsageError('--fail-under takes a score from 0 to 100.');
        o.failUnder = n;
        break;
      }
      case '--fail-on': {
        const s = take('--fail-on').toLowerCase().replace(/_/g, '-');
        if (s !== 'needs-fixing' && s !== 'worth-fixing') throw new UsageError('--fail-on takes needs-fixing or worth-fixing.');
        o.failOn = s;
        break;
      }
      case '--api':
        o.api = take('--api');
        break;
      default:
        if (a.startsWith('-') && a !== '-') throw new UsageError(`Unknown option ${a}. See webchecks --help.`);
        o.positional.push(a);
    }
  }
  return o;
}

/** The API requests the options call for: [label, path] pairs. */
export function requestsFor(o) {
  const [first, ...rest] = o.positional;
  const q = (p) => `${p}${p.includes('?') ? '&' : '?'}lang=${o.lang}`;
  if (first === 'guide') {
    if (rest.length !== 2) throw new UsageError('Usage: webchecks guide <check> <issue-id>');
    const check = ALIASES[rest[0]] ?? rest[0];
    if (!CHECKS.includes(check)) throw new UsageError(`Unknown check "${rest[0]}". Checks: ${CHECKS.join(', ')}.`);
    return { kind: 'guide', paths: [q(`/guides/${check}/${encodeURIComponent(rest[1])}`)] };
  }
  if (!first) throw new UsageError('Give an address to check, e.g. webchecks example.com');
  if (rest.length) throw new UsageError(`One address at a time (got ${o.positional.length}).`);
  const url = encodeURIComponent(first);
  if (!o.checks.length) return { kind: 'all', paths: [q(`/check?url=${url}`)] };
  return { kind: 'some', paths: o.checks.map((c) => q(`/check/${c}?url=${url}`)) };
}

/** Each check's result or error from the API's answers, in one shape: { name, tool, result?, error?, code? }. */
export function collect(kind, answers) {
  if (kind === 'all') {
    const [a] = answers;
    if (a.body?.results)
      return {
        overall: a.body,
        items: a.body.results.map((r) =>
          r.ok ? { tool: r.tool, name: r.name, result: r.result } : { tool: r.tool, name: r.name, error: r.error, code: r.code },
        ),
      };
    return {
      overall: null,
      items: [{ tool: 'all', name: 'Web checks', error: a.body?.error?.message ?? `HTTP ${a.status}`, code: a.body?.error?.code }],
    };
  }
  return {
    overall: null,
    items: answers.map((a, i) =>
      a.status === 200 && a.body?.tool
        ? { tool: a.body.tool, name: nameOf(a.body.tool), result: a.body }
        : {
            tool: a.check ?? String(i),
            name: nameOf(a.check),
            error: a.body?.error?.message ?? `HTTP ${a.status}`,
            code: a.body?.error?.code,
          },
    ),
  };
}

const NAMES = {
  'ai-visibility': 'AI visibility check',
  'email-security': 'Security check',
  security: 'Security check',
  accessibility: 'Accessibility check',
  design: 'Design check',
  performance: 'Performance check',
  'sport-blocks': 'Sport blocks check',
  seo: 'SEO check',
  'broken-links': 'Broken links check',
};
const nameOf = (t) => NAMES[t] ?? t;

/** Whether the run fails a threshold, and why (for the summary and CI annotations). */
export function verdictOf(o, items) {
  const reasons = [];
  for (const it of items) {
    const r = it.result;
    if (!r) continue;
    if (o.failUnder !== null && typeof r.score === 'number' && r.score < o.failUnder)
      reasons.push(`${it.name} scored ${r.score}, under ${o.failUnder}.`);
    if (o.failOn) {
      const bad = r.issues.filter((x) => x.status === 'needs_fixing' || (o.failOn === 'worth-fixing' && x.status === 'worth_fixing'));
      if (bad.length)
        reasons.push(
          `${it.name}: ${bad.length} ${bad.length === 1 ? 'issue' : 'issues'} ${o.failOn === 'needs-fixing' ? 'need' : 'worth'} fixing (${bad.map((x) => x.id).join(', ')}).`,
        );
    }
  }
  const checked = items.some((it) => it.result);
  return { reasons, exit: !checked ? EXIT.unchecked : reasons.length ? EXIT.failed : EXIT.ok };
}

// ── readable output ──────────────────────────────────────────────────────────────────────────────────────────────

export function paint(enabled) {
  const c = (code) => (s) => (enabled ? `\u001b[${code}m${s}\u001b[0m` : String(s));
  return { bold: c('1'), dim: c('2'), red: c('31'), green: c('32'), yellow: c('33'), cyan: c('36') };
}

const MARK = { needs_fixing: '✗', worth_fixing: '!' };

/** Text from the API without control characters, so nothing in a result can move the cursor or recolour the terminal. */
const clean = (s) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

/** A copy of the API's answer with every string cleaned (newlines kept). */
export function sanitize(v) {
  if (typeof v === 'string') return clean(v);
  if (Array.isArray(v)) return v.map(sanitize);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sanitize(x)]));
  return v;
}

/** The summary people read: per check its score, verdict, top issues and report link. */
export function format(raw, o, p = paint(false)) {
  const collected = sanitize(raw);
  const lines = [];
  const band = (r) => (r.band === 'good' ? p.green : r.band === 'ok' ? p.yellow : p.red);
  if (collected.overall) {
    const w = collected.overall;
    lines.push(p.bold(`Web checks for ${w.address}${typeof w.score === 'number' ? `: ${w.score}/100` : ''}`));
    if (w.summary) lines.push(w.summary);
    lines.push(p.cyan(w.reportUrl), '');
  }
  for (const it of collected.items) {
    if (it.error) {
      lines.push(`${p.bold(it.name)}  ${p.dim("couldn't run")}`, `  ${it.error}`, '');
      continue;
    }
    const r = it.result;
    const score = typeof r.score === 'number' ? band(r)(`${r.score}/100`) : p.dim('no score');
    lines.push(`${p.bold(it.name)}  ${score}  ${r.verdict}${r.cached ? p.dim('  (from the last 10 minutes)') : ''}`);
    const issues = r.issues ?? [];
    for (const x of issues.slice(0, 5))
      lines.push(`  ${x.status === 'needs_fixing' ? p.red(MARK[x.status]) : p.yellow(MARK[x.status])} ${x.title}${p.dim(`  [${x.id}]`)}`);
    if (issues.length > 5) lines.push(p.dim(`  and ${issues.length - 5} more`));
    lines.push(`  ${issues.length ? '' : `${r.passedCount} passed. `}${p.cyan(r.reportUrl)}`, '');
  }
  const ids = collected.items.flatMap((it) => (it.result?.issues?.length ? [[it.result.tool, it.result.issues[0].id]] : []));
  if (ids.length) {
    const [tool, id] = ids[0];
    lines.push(
      p.dim(
        `How to fix one: webchecks guide ${tool === 'email-security' ? 'security' : tool} ${id}${o.lang !== 'en' ? ` --lang ${o.lang}` : ''}`,
      ),
    );
  }
  return lines.join('\n').replace(/\n+$/, '');
}

/** A fix guide as text. */
export function formatGuide(raw, p = paint(false)) {
  const g = sanitize(raw);
  const out = [p.bold(g.title)];
  if (g.meaning) out.push('', g.meaning);
  if (g.why?.length) out.push('', p.bold('Why it matters'), ...g.why);
  if (g.steps?.length) {
    out.push('', p.bold('How to fix it'));
    g.steps.forEach((s, i) => {
      out.push(`${i + 1}. ${s.text}`);
      if (s.code) out.push(...s.code.split('\n').map((l) => `     ${l}`));
    });
  }
  for (const pl of g.platforms ?? []) {
    out.push('', p.bold(pl.title ?? pl.name));
    pl.steps.forEach((s, i) => {
      out.push(`${i + 1}. ${s.text}`);
      if (s.code) out.push(...s.code.split('\n').map((l) => `     ${l}`));
    });
    if (pl.docs) out.push(p.dim(`${pl.docs.label}: ${pl.docs.url}`));
  }
  if (g.mistakes?.length) out.push('', p.bold('Common mistakes'), ...g.mistakes.map((m) => `- ${m}`));
  if (g.url) out.push('', p.cyan(g.url));
  return out.join('\n');
}
