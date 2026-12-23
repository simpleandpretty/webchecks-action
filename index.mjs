// Web checks as a GitHub Action: runs the checks through the free Web checks API (webchecks.app/api/v1), writes a
// job summary, comments on the pull request (one comment, updated on each run) and fails on the thresholds given.
// No dependencies: Node's own fetch and the files GitHub hands every step.
import { appendFileSync, readFileSync } from 'node:fs';
import { DEFAULT_API, VERSION, authFor, collect, requestsFor, sanitize } from './lib.mjs';
import { EXIT, UsageError, changesOf, input, markdown, marker, optionsFrom, overallScore, pullNumber, verdict } from './action-lib.mjs';

const env = process.env;
const log = (s) => process.stdout.write(`${s}\n`);
/** A workflow command (::error:: and the like), its message kept to one line as GitHub needs. */
const command = (name, msg, title = 'Web checks') =>
  log(`::${name} title=${title}::${String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);

const ACTION_VERSION = '1.1.0';

async function get(api, path, auth) {
  const res = await fetch(`${api}${path}`, {
    headers: {
      ...auth,
      accept: 'application/json',
      'user-agent': `webchecks-action/${ACTION_VERSION} (cli ${VERSION}; node ${process.versions.node})`,
    },
    signal: AbortSignal.timeout(180_000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON: reported by status */
  }
  return { status: res.status, body };
}

/** Runs the checks the options ask for on one address; the CLI's collected shape. */
async function check(api, auth, o, url) {
  const req = requestsFor({ ...o, positional: [url] });
  const answers = await Promise.all(
    req.paths.map(async (path, i) => ({ ...(await get(api, path, auth)), check: req.kind === 'some' ? o.checks[i] : undefined })),
  );
  return sanitize(collect(req.kind, answers));
}

function output(name, value) {
  if (!env.GITHUB_OUTPUT) return;
  appendFileSync(env.GITHUB_OUTPUT, `${name}<<__WEBCHECKS__\n${value}\n__WEBCHECKS__\n`);
}

/** Posts the comment, or updates the Action's earlier one for this address. Never fails the run. */
async function comment(body, url) {
  const token = input(env, 'github-token');
  let event = null;
  try {
    event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : null;
  } catch {
    /* no event file */
  }
  const n = pullNumber(env.GITHUB_EVENT_NAME, event);
  if (!n || !token || !env.GITHUB_REPOSITORY) return;
  const gh = (env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/+$/, '');
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'user-agent': `webchecks-action/${ACTION_VERSION}`,
    'x-github-api-version': '2022-11-28',
  };
  const mark = marker(url);
  const text = `${mark}\n${body}`;
  try {
    let existing = null;
    for (let page = 1; page <= 10 && !existing; page++) {
      const res = await fetch(`${gh}/repos/${env.GITHUB_REPOSITORY}/issues/${n}/comments?per_page=100&page=${page}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      existing = list.find((c) => typeof c.body === 'string' && c.body.startsWith(mark)) ?? null;
      if (list.length < 100) break;
    }
    const res = existing
      ? await fetch(`${gh}/repos/${env.GITHUB_REPOSITORY}/issues/comments/${existing.id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ body: text }),
        })
      : await fetch(`${gh}/repos/${env.GITHUB_REPOSITORY}/issues/${n}/comments`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: text }),
        });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    command(
      'warning',
      `Couldn't comment on the pull request (${e.message}). It needs "pull-requests: write", and pull requests from forks only get a read-only token. The results are in this run's summary.`,
    );
  }
}

async function main() {
  let o;
  try {
    o = optionsFrom(env);
  } catch (e) {
    if (e instanceof UsageError) {
      command('error', e.message);
      return EXIT.usage;
    }
    throw e;
  }
  const api = (env.WEBCHECKS_API || DEFAULT_API).replace(/\/+$/, '');
  // An optional free key (the api-key input, from a secret): GitHub's runners share their addresses, so without one
  // a workflow shares the 10 fresh checks a day with whoever else ran from the same address.
  const key = input(env, 'api-key');
  if (key) log(`::add-mask::${key}`);
  let auth;
  try {
    auth = authFor(api, key);
  } catch (e) {
    if (e instanceof UsageError) {
      command('error', "The api-key input isn't a Web checks key: they start with wc_ and have 27 characters.");
      return EXIT.usage;
    }
    throw e;
  }
  const url = o.positional[0];
  log(`Checking ${url}${o.compareTo ? ` and ${o.compareTo}` : ''}… a fresh check can take up to a minute.`);
  const [here, base] = await Promise.all([check(api, auth, o, url), o.compareTo ? check(api, auth, o, o.compareTo) : null]);
  const rows = changesOf(here.items, base?.items ?? null);
  const v = verdict(o, rows);
  const score = overallScore(here.overall, rows);
  const reportUrl = here.overall?.reportUrl ?? (rows.length === 1 ? rows[0].result?.reportUrl : null) ?? null;
  const md = markdown({ url, overall: here.overall, rows, v, score, reportUrl, compareTo: o.compareTo });

  for (const r of rows) {
    if (r.error) command('warning', `${r.name} couldn't run: ${r.error}`);
    else log(`${r.name}: ${typeof r.result.score === 'number' ? `${r.result.score}/100` : 'no score'}, ${r.result.verdict}`);
  }
  for (const reason of v.reasons) command('error', reason);
  if (v.exit === EXIT.unchecked) command('error', 'Nothing could be checked.');

  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${md}\n`);
  output('score', score ?? '');
  output(
    'scores',
    JSON.stringify(
      Object.fromEntries(
        rows.filter((r) => typeof r.result?.score === 'number').map((r) => [r.tool === 'email-security' ? 'security' : r.tool, r.result.score]),
      ),
    ),
  );
  output('report-url', reportUrl ?? '');
  output('failed', String(v.exit !== EXIT.ok));
  if (o.comment) await comment(md, url);
  return v.exit;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    command(
      'error',
      e?.name === 'TimeoutError'
        ? 'The check took too long. Try again, or open the report on webchecks.app.'
        : `Couldn't reach Web checks: ${e?.cause?.code ?? e?.message ?? e}`,
    );
    process.exit(EXIT.unchecked);
  },
);
