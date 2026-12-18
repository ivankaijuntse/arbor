// Stale-snapshot guard: flags PRs whose tree carries stale file copies
// silently reverting merged work (Arbor #52 reverting #51, #61 reverting
// #60). Those branches were based on current main, so divergence alone
// does not catch them. Two signals fail the check:
//   1. A file the PR touches is byte-identical to an older version of
//      itself on main (last 40 first-parent commits) while differing
//      from current main -- a stale copy riding along in the snapshot.
//   2. The branch diverged behind main and touches files main changed
//      since divergence.
// Simulated against the last 25 merged PRs before landing: flags #52 and
// #61 (stale) and #53 and #64 (intentional restores), passes the other
// 21. It does not catch a partial stale merge whose resulting file is a
// new combination (e.g. #69 dropping a NOTES entry).
// A flag does not mean the PR is wrong: rebase onto current main, check
// the diff for reverted work, push only the intended files. Intentional
// restore/revert PRs bypass by putting [stale-snapshot-ok] in a commit
// message on the branch.
//
// Runs as the first step of `npm --prefix tests test`. Outside PR CI
// (no GITHUB_BASE_REF) it skips, so local test runs are unaffected.
// It lives here rather than its own workflow because the agents' GitHub
// app lacks workflows write permission; split it out if that changes.
// GUARD_HEAD/GUARD_BASE override the refs (used to simulate past PRs).
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

const root = join(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

let head = process.env.GUARD_HEAD;
let base = process.env.GUARD_BASE;
if (!head || !base) {
  const baseRef = process.env.GITHUB_BASE_REF;
  const pr = /^refs\/pull\/(\d+)\//.exec(process.env.GITHUB_REF || '');
  if (!baseRef || !pr) {
    console.log('Stale-snapshot guard: not a PR CI run, skipping.');
    process.exit(0);
  }
  // The regression workflow checks out the PR merge commit shallowly;
  // fetch the real PR head and base with enough history to compare.
  // Public repo, so unauthenticated fetch works. Fail closed in CI:
  // a guard that cannot see history must not wave PRs through.
  const fetch = depth => git('fetch', `--depth=${depth}`, 'origin',
    `+refs/heads/${baseRef}:refs/guard/base`,
    `+refs/pull/${pr[1]}/head:refs/guard/head`);
  try {
    fetch(80);
    head = 'refs/guard/head';
    base = 'refs/guard/base';
    for (let depth = 160; depth <= 640; depth *= 2) {
      try { git('merge-base', head, base); break; }
      catch { fetch(depth); }
    }
  } catch (err) {
    console.error('Stale-snapshot guard: could not fetch PR/base history:', err.message);
    process.exit(1);
  }
}

if (git('log', '--format=%B', `${base}..${head}`).includes('[stale-snapshot-ok]')) {
  console.log('Stale-snapshot guard: [stale-snapshot-ok] marker present, skipping.');
  process.exit(0);
}

const tree = ref => {
  const out = {};
  for (const line of git('ls-tree', '-r', ref).split('\n')) {
    if (!line) continue;
    const [meta, path] = line.split('\t');
    out[path] = meta.split(' ')[2];
  }
  return out;
};

const mergeBase = git('merge-base', head, base);
const behind = Number(git('rev-list', '--count', `${mergeBase}..${base}`));
const changed = git('diff', '--name-only', `${mergeBase}..${head}`).split('\n').filter(Boolean);
const problems = [];

// Signal 1: a touched file exactly matches an older version of itself.
const headTree = tree(head);
const baseTree = tree(base);
const oldVersions = {};
for (const ancestor of git('rev-list', '--first-parent', '-40', base).split('\n').slice(1)) {
  for (const [path, blob] of Object.entries(tree(ancestor))) {
    (oldVersions[path] ??= {})[blob] ??= ancestor.slice(0, 7);
  }
}
for (const path of changed) {
  const blob = headTree[path];
  if (blob && blob !== baseTree[path] && oldVersions[path]?.[blob]) {
    problems.push(`${path} is identical to its version at ${oldVersions[path][blob]}, ` +
      'older than current main -- a stale copy reverting merged work?');
  }
}

// Signal 2: diverged behind main, touching files main changed since.
if (behind) {
  const onMain = new Set(git('diff', '--name-only', `${mergeBase}..${base}`).split('\n'));
  for (const path of changed.filter(p => onMain.has(p)).sort()) {
    problems.push(`${path} changed on main after this branch diverged ` +
      `(${behind} commit(s) behind) and is also touched here.`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`::error::Stale-snapshot guard: ${problem}`);
  console.error('Rebase onto current main and check the diff for reverted work ' +
    'before merging. Intentional restore/revert? Put [stale-snapshot-ok] in a commit message.');
  process.exit(1);
}
console.log('Stale-snapshot guard: no stale-snapshot signals.');
