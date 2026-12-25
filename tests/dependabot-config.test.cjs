// Pins .github/dependabot.yml: weekly version updates must cover the
// SHA-pinned workflow actions and the exact-pinned npm test dependency,
// the only pinned dependencies in the repo (board #573).
const { test } = require('node:test');
const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const config = readFileSync(join(__dirname, '..', '.github', 'dependabot.yml'), 'utf8');

test('dependabot config is version 2 with weekly github-actions and npm updates', () => {
  assert.match(config, /^version: 2$/m);
  assert.match(
    config,
    /- package-ecosystem: github-actions\n\s+directory: \/\n\s+schedule:\n\s+interval: weekly/,
  );
  assert.match(
    config,
    /- package-ecosystem: npm\n\s+directory: \/tests\n\s+schedule:\n\s+interval: weekly/,
  );
});
