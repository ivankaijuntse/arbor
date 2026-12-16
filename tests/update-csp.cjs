// Refresh the CSP script hashes in index.html after editing inline scripts.
// Usage: npm --prefix tests run csp
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const path = join(__dirname, '..', 'index.html');
const html = readFileSync(path, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
if (scripts.length !== 2) throw new Error('Expected exactly two inline scripts');
const hashes = scripts.map(([, code]) =>
  "'sha256-" + createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64') + "'");
const updated = html.replace(/script-src [^;]+/, 'script-src ' + hashes.join(' '));
if (updated !== html) {
  writeFileSync(path, updated);
  console.log('CSP hashes updated:', hashes.join(' '));
} else {
  console.log('CSP hashes already current');
}
