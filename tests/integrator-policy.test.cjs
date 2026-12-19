// Pins tests/integrator-policy.cjs against throwaway git repos.
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, mkdirSync, copyFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

function repoWith(change, message = 'change') {
  const dir = mkdtempSync(join(tmpdir(), 'arbor-policy-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'NOTES.md'), 'notes\n');
  writeFileSync(join(dir, 'app.js'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  change(dir);
  git('add', '-A');
  git('commit', '-qm', message);
  // The script resolves its repo root as its own parent directory.
  mkdirSync(join(dir, 'tests'));
  copyFileSync(join(__dirname, 'integrator-policy.cjs'), join(dir, 'tests', 'integrator-policy.cjs'));
  return spawnSync('node', [join(dir, 'tests', 'integrator-policy.cjs')], {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, POLICY_HEAD: 'HEAD', POLICY_BASE: base, GITHUB_ACTOR: '' },
  });
}

test('code change without context .md fails', () => {
  const run = repoWith(dir => writeFileSync(join(dir, 'app.js'), 'two\n'));
  assert.strictEqual(run.status, 1);
  assert.match(run.stderr, /no context \.md/);
});

test('code change with NOTES.md passes', () => {
  const run = repoWith(dir => {
    writeFileSync(join(dir, 'app.js'), 'two\n');
    writeFileSync(join(dir, 'NOTES.md'), 'notes\nmore\n');
  });
  assert.strictEqual(run.status, 0, run.stderr);
});

test('[context-ok] marker bypasses', () => {
  const run = repoWith(dir => writeFileSync(join(dir, 'app.js'), 'two\n'), 'revert [context-ok]');
  assert.strictEqual(run.status, 0, run.stderr);
});

test('markdown-only change passes', () => {
  const run = repoWith(dir => writeFileSync(join(dir, 'NOTES.md'), 'notes\nmore\n'));
  assert.strictEqual(run.status, 0, run.stderr);
});

test('>300 changed lines warns but passes', () => {
  const run = repoWith(dir => {
    writeFileSync(join(dir, 'app.js'), 'x\n'.repeat(301));
    writeFileSync(join(dir, 'NOTES.md'), 'notes\nmore\n');
  });
  assert.strictEqual(run.status, 0, run.stderr);
  assert.match(run.stdout, /::warning::.*tier B/);
});
