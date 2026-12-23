// The Action's own parts, with node:test (no dependencies). The CLI's parts are tested in the webchecks repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesOf, cell, marker, optionsFrom, overallScore, pullNumber, verdict, UsageError, EXIT } from '../action-lib.mjs';

const env = (inputs) => Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v]));
const result = (tool, score, extra = {}) => ({ tool, name: tool, result: { tool, score, issues: [], verdict: '', ...extra } });

test('inputs become the CLI options, plus the Action’s own', () => {
  const o = optionsFrom(env({ url: 'shop.example', checks: 'a11y,design', 'fail-under': '90', 'fail-on-drop': '5', comment: 'false', 'compare-to': 'live.example' }));
  assert.deepEqual(o.positional, ['shop.example']);
  assert.deepEqual(o.checks, ['accessibility', 'design']);
  assert.equal(o.failUnder, 90);
  assert.equal(o.failOnDrop, 5);
  assert.equal(o.compareTo, 'live.example');
  assert.equal(o.comment, false);
  assert.equal(optionsFrom(env({ url: 'shop.example' })).comment, true);
});

test('bad inputs are usage errors', () => {
  assert.throws(() => optionsFrom(env({ url: '' })), UsageError);
  assert.throws(() => optionsFrom(env({ url: 'a.example', 'fail-on-drop': '-1' })), UsageError);
  assert.throws(() => optionsFrom(env({ url: 'a.example', 'fail-on': 'everything' })), UsageError);
  assert.throws(() => optionsFrom(env({ url: 'a.example', 'compare-to': 'a.example b.example' })), UsageError);
});

test('changes come from the last check, or from compare-to', () => {
  const items = [result('accessibility', 80, { previous: { score: 90, at: '2026-12-20' } }), result('design', 70)];
  const [a, d] = changesOf(items, null);
  assert.equal(a.change, -10);
  assert.equal(a.from.label, 'last check');
  assert.equal(d.change, null);
  const [a2, d2] = changesOf(items, [result('accessibility', 85), result('design', 60)]);
  assert.equal(a2.change, -5);
  assert.equal(d2.change, 10);
  assert.equal(changesOf([result('email-security', 50)], [result('email-security', 60)])[0].change, -10);
});

test('fail-on-drop fails only past the number of points', () => {
  const rows = changesOf([result('accessibility', 80, { previous: { score: 90, at: 'x' } })], null);
  const o = { failUnder: null, failOn: null, failOnDrop: 10 };
  assert.equal(verdict(o, rows).exit, EXIT.ok);
  const v = verdict({ ...o, failOnDrop: 9 }, rows);
  assert.equal(v.exit, EXIT.failed);
  assert.match(v.reasons[0], /dropped 10 points \(90 to 80\), more than 9, since the last check/);
});

test('nothing checked stays exit 3', () => {
  assert.equal(verdict({ failUnder: null, failOn: null, failOnDrop: 1 }, [{ tool: 'all', name: 'x', error: 'no', from: null, change: null }]).exit, EXIT.unchecked);
});

test('the score leaves Sport blocks out, like webchecks.app', () => {
  assert.equal(overallScore(null, [result('accessibility', 80), result('design', 61), result('sport-blocks', 0)]), 71);
  assert.equal(overallScore({ score: 55 }, []), 55);
  assert.equal(overallScore(null, []), null);
});

test('text from outside can’t break the table or add HTML', () => {
  assert.equal(cell('a|b <img> *x*\nc'), 'a\\|b &lt;img&gt; \\*x\\* c');
});

test('one comment per address, and only on pull requests', () => {
  assert.equal(marker('Shop.example/a b'), '<!-- webchecks-action shop.example%2Fa%20b -->');
  assert.equal(pullNumber('pull_request', { pull_request: { number: 4 } }), 4);
  assert.equal(pullNumber('pull_request_target', { number: 5 }), 5);
  assert.equal(pullNumber('push', { pull_request: { number: 4 } }), null);
});

test('the CLI library here is the one with keys (0.2.0 or later): a key is only ever sent as a Bearer header over https', async () => {
  const { authFor, VERSION } = await import('../lib.mjs');
  assert.ok(Number(VERSION.split('.')[1]) >= 2 || Number(VERSION.split('.')[0]) >= 1);
  assert.deepEqual(authFor('https://webchecks.app/api/v1', ''), {});
  assert.deepEqual(authFor('https://webchecks.app/api/v1', 'wc_' + 'a'.repeat(24)), { authorization: `Bearer wc_${'a'.repeat(24)}` });
  assert.throws(() => authFor('http://example.com/api/v1', 'wc_' + 'a'.repeat(24)), UsageError);
  assert.throws(() => authFor('https://webchecks.app/api/v1', 'not-a-key'), UsageError);
});
