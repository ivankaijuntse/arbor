// Integrator-policy checks for pull requests, complementing the
// stale-snapshot guard (tests/stale-snapshot-guard.cjs, which covers
// stale copies / divergence vs main). This script covers the rest of
// the merge policy that can be checked mechanically:
//   1. Context updated: a PR that changes non-Markdown files must also
//      touch a context .md (NOTES.md, AGENTS.md, README.md, CLAUDE.md),
//      per the standing update-context-every-time rule. Bypass with
//      [context-ok] in a commit message when the context update truly
//      does not apply (e.g. a pure revert); dependabot PRs are exempt.
//   2. Diff size: >300 changed lines is flagged with a warning (not a
//      failure) so the integrator routes a second review (tier B).
// Diff *scope* against a task packet cannot be checked here; that
// stays with the integrator reading the diff.
//
// Runs as part of `npm --prefix tests test`, after the guard, reusing
// the refs/guard/* refs the guard fetched. Outside PR CI it skips, so
// local test runs are unaffected. POLICY_HEAD/POLICY_BASE override the
// refs (used by tests/integrator-policy.test.cjs). Fail closed in PR
// CI if the history cannot be fetched: a policy check that cannot see
// the diff must not wave PRs through.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

const root = join(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const tryGit = (...args) => { try { return git(...args); } catch { return null; } };

let head = process.env.POLICY_HEAD;
let base = process.env.POLICY_BASE;
if (!head || !base) {
  if (tryGit('rev-parse', '--verify', '-q', 'refs/guard/head') &&
      tryGit('rev-parse', '--verify', '-q', 'refs/guard/base')) {
    head = 'refs/guard/head';
    base = 'refs/guard/base';
  } else {
    const baseRef = process.env.GITHUB_BASE_REF;
    const pr = /^refs\/pull\/(\d+)\//.exec(process.env.GITHUB_REF || '');
    if (!baseRef || !pr) {
      console.log('Integrator policy: not a PR CI run, skipping.');
      process.exit(0);
    }
    const fetch = depth => git('fetch', `--depth=${depth}`, 'origin',
      `+refs/heads/${baseRef}:refs/guard/base`,
      `+refs/pull/${pr[1]}/head:refs/guard/head`);
    try {
      fetch(80);
      head = 'refs/guard/head';
      base = 'refs/guard/base';
      for (let depth = 160; depth <= 640; depth *= 2) {
        if (tryGit('merge-base', head, base)) break;
        fetch(depth);
      }
    } catch (err) {
      console.error('Integrator policy: could not fetch PR/base history:', err.message);
      process.exit(1);
    }
  }
}

const mergeBase = git('merge-base', head, base);
const changed = git('diff', '--name-only', `${mergeBase}..${head}`).split('\n').filter(Boolean);
const problems = [];

const contextFiles = ['NOTES.md', 'AGENTS.md', 'README.md', 'CLAUDE.md'];
const nonMarkdown = changed.filter(p => !p.endsWith('.md'));
const bypass = git('log', '--format=%B', `${base}..${head}`).includes('[context-ok]') ||
  process.env.GITHUB_ACTOR === 'dependabot[bot]';
if (nonMarkdown.length && !changed.some(p => contextFiles.includes(p)) && !bypass) {
  problems.push(`non-Markdown files changed (${nonMarkdown.slice(0, 5).join(', ')}` +
    `${nonMarkdown.length > 5 ? ', ...' : ''}) but no context .md ` +
    `(${contextFiles.join(', ')}) was updated -- update the context in the same PR, ` +
    'or put [context-ok] in a commit message if it truly does not apply.');
}

let lines = 0;
for (const row of git('diff', '--numstat', `${mergeBase}..${head}`).split('\n').filter(Boolean)) {
  const [added, deleted] = row.split('\t');
  if (added !== '-') lines += Number(added) + Number(deleted);
}
if (lines > 300) {
  console.log(`::warning::Integrator policy: ${lines} changed lines (>300) -- ` +
    'tier B, route a second review before merging.');
}

if (problems.length) {
  for (const problem of problems) console.error(`::error::Integrator policy: ${problem}`);
  process.exit(1);
}
console.log(`Integrator policy: context .md updated, ${lines} changed line(s).`);
