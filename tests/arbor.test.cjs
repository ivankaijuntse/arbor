const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');
const { Script } = require('node:vm');
const { chromium } = require('playwright-core');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n?/g, '\n');
const key = 'arbor.store.v1';
const root = '.node.root .body';
let browser, url;
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(req.url === '/' ? html : '<title>Storage fixture</title>');
});

before(async () => {
  browser = await chromium.launch({ channel: 'chrome' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  url = 'http://127.0.0.1:' + server.address().port + '/';
});

after(async () => {
  server.close();
  await browser?.close();
});

test('both inline scripts parse and match the content security policy', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  const policy = html.match(/script-src ([^;]+)/)[1];
  for (const [, code] of scripts) {
    new Script(code);
    const hash = createHash('sha256').update(code).digest('base64');
    assert.ok(policy.includes("'sha256-" + hash + "'"), 'Refresh the inline script hashes');
  }
});

// Each context has its own storage. Only the handoff test shares one between tabs.
async function profile(t) {
  const context = await browser.newContext({ reducedMotion: 'reduce', colorScheme: 'light' });
  context.setDefaultTimeout(10000);
  await context.addInitScript(() => { window.showDirectoryPicker = undefined; });
  const errors = [];
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], 'Unexpected browser errors: ' + errors.join('\n'));
  });
  return context;
}

async function editable(page) {
  await page.waitForFunction(() => window.Arbor && !document.body.inert &&
    !document.querySelector('#spaceName').readOnly && !document.querySelector('#recovery').open);
}

async function example(t) {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.click('#loadExample');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.spaces[Arbor.space.id]?.rootId, key);
  return page;
}

async function menu(page, name) {
  await page.click('#spacesBtn');
  await page.getByRole('menuitem', { name }).click();
}

test('native typing undo, grouped toolbar history and phone controls stay in sync', async t => {
  const page = await example(t);
  await page.click(root);
  const body = page.locator('#noteText');
  const original = await body.inputValue();
  await body.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('example');
  await page.keyboard.press('Control+z');
  assert.equal(await body.inputValue(), original);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await body.inputValue(), original + 'example');
  await page.keyboard.press('Home');
  await page.keyboard.type('more');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#undoBtn');
  assert.equal(await body.inputValue(), original);
  await page.focus('#noteTitle');
  await page.click('#redoBtn');
  assert.match(await body.inputValue(), /more/);
  assert.equal(await page.evaluate(() => Arbor.space.nodes[Arbor.space.rootId].text), await body.inputValue());
});

test('a failed save warns, exports unsaved edits and persists them after Retry', async t => {
  const page = await example(t);
  await page.click(root);
  await page.evaluate(k => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === k) throw new DOMException('Test quota', 'QuotaExceededError');
      return set.call(this, name, value);
    };
    window.allowWrites = () => { Storage.prototype.setItem = set; };
  }, key);
  await page.fill('#noteText', 'Unsaved draft');
  await page.waitForSelector('#saveWarning:visible');
  const download = page.waitForEvent('download');
  await page.click('#saveBackup');
  const backup = JSON.parse(readFileSync(await (await download).path(), 'utf8')).spaces[0];
  assert.equal(backup.nodes[backup.rootId].text, 'Unsaved draft');
  assert.ok(!(await page.evaluate(k => localStorage.getItem(k), key)).includes('Unsaved draft'));
  await page.evaluate(() => window.allowWrites());
  await page.click('#retrySave');
  await page.waitForSelector('#saveWarning', { state: 'hidden' });
  await page.reload();
  await editable(page);
  await page.click(root);
  assert.equal(await page.inputValue('#noteText'), 'Unsaved draft');
});

test('a damaged save survives until the recovery copy is accepted', async t => {
  const page = await example(t);
  const original = await page.evaluate(() => Arbor.space.nodes);
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('arbor');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('kv').objectStore('kv').get('lastGood');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => resolve(!!JSON.parse(read.result?.text || '{}').spaces?.[Arbor.space.id]?.rootId);
      db.close();
    };
  }));
  // Leave the app first so a pending pagehide save cannot replace the fixture.
  await page.goto(url + 'fixture');
  await page.evaluate(k => localStorage.setItem(k, '{damaged'), key);
  await page.goto(url);
  await page.waitForSelector('#recoverCopy:visible');
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), '{damaged');
  page.once('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.click('#recoverCopy')]);
  await editable(page);
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes), original);
});

test('a second tab follows edits and takes over without losing pending text', async t => {
  const first = await example(t);
  const second = await first.context().newPage();
  await second.goto(url);
  await second.waitForSelector('body.watching #takeOver:enabled');
  for (const page of [first, second]) await page.click(root);
  assert.ok(await second.locator('#noteText').evaluate(el => el.readOnly));
  await first.fill('#noteText', 'Live edit');
  await second.waitForFunction(() => document.querySelector('#noteText').value === 'Live edit');
  await first.fill('#noteText', 'Last edit before takeover');
  await second.click('#takeOver');
  await editable(second);
  await first.waitForSelector('body.watching #takeOver:enabled');
  assert.equal(await second.inputValue('#noteText'), 'Last edit before takeover');
  assert.ok(await first.locator('#noteText').evaluate(el => el.readOnly));
  await second.fill('#noteText', 'New editor');
  await first.waitForFunction(() => document.querySelector('#noteText').value === 'New editor');
});

test('shared links and files preserve settings and open read-only until copied', async t => {
  const sender = await example(t);
  await sender.click('#themeBtn');
  await sender.click('#autoTidyBtn');
  await sender.fill('#spaceName', 'Inquiry 🌿');
  await sender.click('#shareBtn');
  await sender.waitForFunction(() => document.querySelector('#shareLink').value.includes('#s='));
  const link = await sender.inputValue('#shareLink');
  assert.ok(link.startsWith(url + '#s='));
  const download = sender.waitForEvent('download');
  await sender.click('#downloadBtn');
  const file = readFileSync(await (await download).path());
  const source = await sender.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space));
  for (const type of ['link', 'file']) {
    const recipient = await profile(t);
    const page = await recipient.newPage();
    if (type === 'link') {
      await page.goto(link);
    } else {
      await page.goto(url);
      await editable(page);
      await page.setInputFiles('#fileInput', { name: 'test.arbor.json', mimeType: 'application/json', buffer: file });
    }
    await page.waitForSelector('body.previewing');
    assert.ok(await page.locator('#spaceName').evaluate(el => el.readOnly));
    assert.deepEqual(await page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space)), source);
    await page.click('#saveCopyBtn');
    await editable(page);
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.spaces[Arbor.space.id]?.name === 'Inquiry 🌿', key);
    await page.reload();
    await editable(page);
    assert.equal(await page.inputValue('#spaceName'), 'Inquiry 🌿');
    assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
    assert.equal(await page.getAttribute('#autoTidyBtn', 'aria-checked'), 'true');
    assert.deepEqual(await page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space)), source);
  }
});

test('version history restores a separate space and preserves the current one', async t => {
  const page = await example(t);
  const original = await page.evaluate(() => Arbor.space);
  await page.fill('#spaceName', 'Renamed space');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id].name === 'Renamed space', key);
  await menu(page, 'Version history');
  await page.locator('#historyList button').first().click();
  await page.waitForSelector('body.previewing');
  assert.equal(await page.inputValue('#spaceName'), original.name);
  await page.click('#saveCopyBtn');
  await editable(page);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).order.length === 2, key);
  const copy = await page.evaluate(() => Arbor.space);
  assert.notEqual(copy.id, original.id);
  assert.deepEqual(copy.nodes, original.nodes);
  const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  assert.equal(saved.spaces[original.id].name, 'Renamed space');
});

test('Recently Deleted restores a note and its branch after a reload', async t => {
  const page = await example(t);
  await page.click(root);
  await page.click('#addBranch');
  await page.fill('#noteTitle', 'Test branch');
  const id = await page.locator('.node.selected').getAttribute('data-id');
  const parent = await page.evaluate(() => Arbor.space.rootId);
  await page.click('#deleteBtn');
  await page.waitForFunction(([k, id]) => {
    const space = JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id];
    return !Arbor.space.nodes[id] && !space.nodes[id] && !document.body.inert;
  }, [key, id]);
  await page.reload();
  await editable(page);
  await menu(page, 'Recently Deleted');
  await page.locator('#trashList .solid').first().click();
  await page.waitForFunction(id => Arbor.space.nodes[id], id);
  const nodes = await page.evaluate(() => Arbor.space.nodes);
  assert.equal(nodes[id].title, 'Test branch');
  assert.deepEqual(nodes[id].parents, [parent]);
  assert.ok(nodes[parent].children.includes(id));
});
