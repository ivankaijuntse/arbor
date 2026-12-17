// Performance benchmarks: node tests/bench.cjs [sizes...]
// Serves the app locally, seeds spaces of the given sizes, and times
// load/render, Tidy, search indexing (spaceStats) and link packing.
const { chromium } = require('playwright-core');
const { existsSync, readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { extname, join, normalize } = require('node:path');

const rootDir = join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  if (path === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  const file = normalize(join(rootDir, path === '/' ? 'index.html' : path));
  if (!file.startsWith(rootDir) || !existsSync(file)) { res.statusCode = 404; res.end('Not found'); return; }
  res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await chromium.launch({ channel: 'chrome' });
  console.log('notes\tload ms\ttidy ms\tstats ms\tpack ms');
  for (const size of sizes.length ? sizes : [100, 500, 1000, 5000]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url);
    await page.evaluate(n => {
      const nodes = {};
      for (let i = 0; i < n; i++) {
        const parent = i ? 'n' + Math.floor((i - 1) / 3) : null;
        nodes['n' + i] = { id: 'n' + i, title: 'Note ' + i, text: 'Some text about topic ' + i,
          parents: parent ? [parent] : [], children: [], x: (i % 50) * 160, y: Math.floor(i / 50) * 160, created: 1 };
        if (parent) nodes[parent].children.push('n' + i);
      }
      localStorage.setItem('arbor.store.v1', JSON.stringify({
        spaces: { s: { id: 's', name: 'Bench', rootId: 'n0', nodes, oppositions: [] } },
        order: ['s'], currentId: 's', views: {}, helpHidden: true,
      }));
    }, size);
    const loadStart = Date.now();
    await page.reload();
    await page.waitForFunction(() => window.Arbor && !document.body.inert);
    const load = Date.now() - loadStart;
    const times = await page.evaluate(async () => {
      const time = async fn => { const t = performance.now(); await fn(); return Math.round(performance.now() - t); };
      return {
        stats: await time(() => Arbor.spaceStats()),
        pack: await time(() => Arbor.SpaceCodec.toLink(Arbor.space, 'https://example.test/').catch(() => {})),
      };
    });
    await page.click('.node.root .body').catch(() => {});
    const tidyStart = Date.now();
    await page.keyboard.press('t');
    await page.waitForTimeout(50);
    const tidy = Date.now() - tidyStart;
    console.log(`${size}\t${load}\t${tidy}\t${times.stats}\t${times.pack}`);
    await context.close();
  }
  await browser.close();
  server.close();
})();
