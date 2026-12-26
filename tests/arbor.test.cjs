const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { extname, join, normalize } = require('node:path');
const { Script } = require('node:vm');
const { deflateRawSync } = require('node:zlib');
const { chromium } = require('playwright-core');

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8').replace(/\r\n?/g, '\n');
const key = 'arbor.store.v1';
const root = '.node.root .body';
let browser, url;
const rootDir = join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  if (path === '/fixture') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<title>Storage fixture</title>');
    return;
  }
  if (path === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  const file = normalize(join(rootDir, path === '/' ? 'index.html' : path));
  if (!file.startsWith(rootDir) || !existsSync(file)) { res.statusCode = 404; res.end('Not found'); return; }
  res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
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

test('app files parse, load in order and match the content security policy', () => {
  assert.equal(html.toLowerCase().split('<style').length, 1, 'No inline style block');
  assert.match(html, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client; style-src 'self' 'unsafe-inline'; img-src data:; frame-src https:\/\/accounts\.google\.com\/gsi\/; connect-src https:\/\/accounts\.google\.com\/gsi\/ https:\/\/www\.googleapis\.com;/);
  assert.ok(html.includes('<link rel="stylesheet" href="style.css">'));
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/gi)].map(m => m[1]);
  assert.equal(html.toLowerCase().split('<script').length - 1, srcs.length, 'No inline scripts');
  assert.deepEqual(srcs, ['js/theme.js', 'js/codec.js', 'js/store.js', 'js/layout.js',
    'js/render.js', 'js/panel.js', 'js/canvas.js', 'js/search.js', 'js/spaces.js',
    'js/backup.js', 'js/folder-backup.js', 'js/drive.js', 'js/drive-sync.js',
    'js/drive-upload.js', 'js/drive-apply.js', 'js/restore.js',
    'js/tutorial.js', 'js/boot.js']);
  for (const src of srcs) new Script(readFileSync(join(rootDir, src), 'utf8'));
});

test('no duplicate top-level declarations across the shared-scope scripts', () => {
  // All js/*.js share one top-level scope, so a repeated name silently
  // overrides the earlier definition when parallel agents add code.
  // Compiling the scripts concatenated catches duplicate let/const/class
  // (and any clash with them) as a SyntaxError; duplicate function/var
  // declarations are legal JS, so those names are also collected directly.
  // Top-level declarations sit at column 0 (nested code is indented).
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/gi)].map(m => m[1]);
  const sources = srcs.map(src => [src, readFileSync(join(rootDir, src), 'utf8')]);
  new Script(sources.map(([, source]) => source).join('\n'));
  const seen = new Map();
  for (const [src, source] of sources) {
    source.split('\n').forEach((line, i) => {
      const names = [];
      const fn = line.match(/^(?:async )?function ([A-Za-z_$][\w$]*)/) || line.match(/^class ([A-Za-z_$][\w$]*)/);
      if (fn) names.push(fn[1]);
      const vars = line.match(/^var (.+)$/);
      if (vars) {
        // Declarator names: split on commas outside (), [] and {}.
        let depth = 0, part = '';
        for (const ch of vars[1].replace(/\/\/.*$/, '')) {
          if ('([{'.includes(ch)) depth++;
          if (')]}'.includes(ch)) depth--;
          if (ch === ',' && depth === 0) { names.push(part); part = ''; } else part += ch;
        }
        names.push(part);
        for (let j = 0; j < names.length; j++) names[j] = names[j].split('=')[0].trim();
      }
      for (const name of names.filter(n => /^[A-Za-z_$][\w$]*$/.test(n))) {
        assert.ok(!seen.has(name),
          `duplicate top-level declaration ${name}: ${seen.get(name)} and ${src}:${i + 1}`);
        seen.set(name, `${src}:${i + 1}`);
      }
    });
  }
  assert.ok(seen.size > 300, 'declaration scan found the app scripts: ' + seen.size);
});

test('privacy policy page exists, is linked from the app and states the Drive terms', () => {
  // Google OAuth brand verification needs a public privacy page linked from
  // the app home page; pin the link and the load-bearing claims.
  assert.ok(html.includes('<a href="privacy.html"'), 'index.html links privacy.html');
  const privacy = readFileSync(join(rootDir, 'privacy.html'), 'utf8');
  assert.match(privacy, /Arbor Privacy Policy/);
  assert.match(privacy, /Effective date:/);
  assert.match(privacy, /drive\.file/);
  assert.match(privacy, /myaccount\.google\.com\/permissions/);
  assert.match(privacy, /Limited Use/);
  assert.equal(privacy.toLowerCase().split('<script').length, 1, 'No scripts on the privacy page');
});

// Each context has its own storage. Only the handoff test shares one between tabs.
async function profile(t, options = {}) {
  const { tutorial = false, backupPrompt = false, ...contextOptions } = options;
  const context = await browser.newContext({ reducedMotion: 'reduce', colorScheme: 'light', ...contextOptions });
  context.setDefaultTimeout(10000);
  // Most tests are not about onboarding: mark the first-visit tutorial seen
  // so its dialog does not cover the canvas, and the startup backup-connect
  // prompt dismissed so its card does not either. Opt out per test with
  // { tutorial: true } / { backupPrompt: true }.
  await context.addInitScript(({ showTutorial, showBackupPrompt }) => {
    window.showDirectoryPicker = undefined;
    if (!showTutorial) try { localStorage.setItem('arbor.tutorial.v1', '1'); } catch {}
    if (!showBackupPrompt) try {
      localStorage.setItem('arbor.backupPrompt.v1', JSON.stringify({ folder: 1, drive: 1 }));
    } catch {}
  }, { showTutorial: tutorial, showBackupPrompt: backupPrompt });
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

// Downloaded files are binary now; read them back through the app's own codec.
async function readDownloaded(page, buffer) {
  return page.evaluate(async bytes =>
    Arbor.SpaceCodec.readFile(new File([new Uint8Array(bytes)], 'download.arbor')), [...buffer]);
}

// The primary store is the IndexedDB `store` record (board #612);
// localStorage `key` is only a small-store mirror.
const idbGet = (page, k) => page.evaluate(k => new Promise((resolve, reject) => {
  const open = indexedDB.open('arbor', 1);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const read = open.result.transaction('kv').objectStore('kv').get(k);
    read.onerror = () => reject(read.error);
    read.onsuccess = () => { open.result.close(); resolve(read.result ?? null); };
  };
}), k);
const idbPut = (page, k, value) => page.evaluate(({ k, value }) => new Promise((resolve, reject) => {
  const open = indexedDB.open('arbor', 1);
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, k);
    tx.oncomplete = () => { open.result.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  };
}), { k, value });

// Same hash the app stamps on pagehide journals (js/backup.js mirrorHash).
const journalHash = value => {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return value.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
};

async function menu(page, name) {
  await page.click('#spacesBtn');
  await page.getByRole('menuitem', { name }).click();
}

// Advanced mode is off in a fresh profile (board #321); tests of gated
// features turn it on first. Seeded stores predate the setting and
// default on, so layoutExample pages need no help.
async function enableAdvanced(page) {
  await page.click('#spacesBtn');
  const item = page.getByRole('menuitem', { name: /Advanced mode/ });
  if ((await item.textContent()).includes('off')) await item.click();
  else await page.keyboard.press('Escape');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).advanced === true, key);
}

async function backupMenu(page, name) {
  await page.click('#backupStatus');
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
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, k) {
      if (k === 'store') throw new DOMException('Test quota', 'QuotaExceededError');
      return put.call(this, value, k);
    };
    window.allowWrites = () => { IDBObjectStore.prototype.put = put; };
  });
  await page.fill('#noteText', 'Unsaved draft');
  await page.waitForSelector('#saveWarning:visible');
  const download = page.waitForEvent('download');
  await page.click('#saveBackup');
  const backup = (await readDownloaded(page, readFileSync(await (await download).path()))).spaces[0];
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
  await idbPut(page, 'store', { text: '{damaged', saved: 1 });
  await page.goto(url);
  await page.waitForSelector('#recoverCopy:visible');
  assert.equal((await idbGet(page, 'store')).text, '{damaged');
  page.once('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.click('#recoverCopy')]);
  await editable(page);
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes), original);
});

test('a space over 5 MiB saves locally in IndexedDB and survives reload', async t => {
  const page = await example(t);
  await page.click(root);
  await page.fill('#noteText', 'x'.repeat(7500000));
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('arbor', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const read = open.result.transaction('kv').objectStore('kv').get('store');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => { open.result.close(); resolve((read.result?.text || '').length > 7500000); };
    };
  }));
  assert.equal(await page.locator('#saveWarning').isVisible(), false);
  // Too large for the localStorage mirror, which must not keep a stale copy.
  await page.waitForFunction(k => localStorage.getItem(k) === null, key);
  await page.fill('#spaceName', 'Large_space');
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('arbor', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const read = open.result.transaction('kv').objectStore('kv').get('store');
      read.onerror = () => reject(read.error);
      read.onsuccess = () => { open.result.close(); resolve((read.result?.text || '').includes('Large_space')); };
    };
  }));
  // Let the rename save fully settle (baseline/mirror) before reloading,
  // as a user's reload would; the primary record already holds it above.
  await page.waitForTimeout(700);
  await page.reload();
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Large_space');
  assert.equal(await page.locator('#saveWarning').isVisible(), false);
  await page.click(root);
  assert.equal((await page.inputValue('#noteText')).length, 7500000);
});

test('a pre-IndexedDB localStorage store migrates, and an older-version write merges', async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(k => {
    const s = { id: 's', name: 'Migrated space', rootId: 'root', oppositions: [],
      nodes: { root: { id: 'root', title: 'Root', text: 'keep me', parents: [], children: [], x: 0, y: 0, created: 1 } } };
    localStorage.setItem(k, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: {}, helpHidden: true }));
  }, key);
  await page.goto(url);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Migrated space');
  assert.ok((await idbGet(page, 'store')).text.includes('Migrated space'));
  assert.ok(await page.evaluate(k => localStorage.getItem(k + '.mirror'), key));
  await page.fill('#spaceName', 'Migrated renamed');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces.s.name === 'Migrated renamed', key);
  await page.reload();
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Migrated renamed');
  // An older Arbor version writes only localStorage: that write merges
  // into the IndexedDB primary instead of being overwritten.
  await page.goto(url + 'fixture');
  await page.evaluate(k => {
    const store = JSON.parse(localStorage.getItem(k));
    store.spaces.s.name = 'Old version edit';
    localStorage.setItem(k, JSON.stringify(store));
  }, key);
  await page.goto(url);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Old version edit');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces.s.name === 'Old version edit', key);
  assert.ok((await idbGet(page, 'store')).text.includes('Old version edit'));
});

test('without IndexedDB, Arbor falls back to localStorage and warns honestly', async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(k => {
    const s = { id: 's', name: 'Fallback space', rootId: 'root', oppositions: [],
      nodes: { root: { id: 'root', title: 'Root', text: 'before', parents: [], children: [], x: 0, y: 0, created: 1 } } };
    localStorage.setItem(k, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: {}, helpHidden: true }));
  }, key);
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', {
    configurable: true, value: { open() { throw new Error('blocked'); } },
  }));
  await page.goto(url);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Fallback space');
  await page.click(root);
  await page.fill('#noteText', 'Fallback edit');
  await page.waitForFunction(k => localStorage.getItem(k).includes('Fallback edit'), key);
  await page.reload();
  await editable(page);
  assert.equal(await page.evaluate(() => Arbor.space.nodes.root.text), 'Fallback edit');
  // A space past the localStorage ceiling still fails honestly here.
  await page.click(root);
  await page.fill('#noteText', 'x'.repeat(7500000));
  await page.waitForSelector('#saveWarning:visible');
});

test('a space created while a save is in flight is not discarded (board #624)', { timeout: 90000 }, async t => {
  const page = await example(t);
  // Hold the IndexedDB persist open so the new space is inserted while
  // syncStore is awaiting it; `store = remote` must not drop it.
  await page.evaluate(() => {
    const original = persistStore;
    window.persistHeld = false;
    persistStore = async text => {
      if (!window.persistHeld) {
        window.persistHeld = true;
        await new Promise(resolve => { window.releasePersist = resolve; });
      }
      return original(text);
    };
  });
  await page.fill('#spaceName', 'Renamed during save');
  await page.waitForFunction(() => window.persistHeld);
  await menu(page, '＋ New space');
  await page.evaluate(() => window.releasePersist());
  await editable(page);
  await page.fill('#spaceName', 'Inserted during save');
  await page.waitForFunction(k => {
    const names = Object.values(JSON.parse(localStorage.getItem(k)).spaces).map(s => s.name);
    return names.includes('Renamed during save') && names.includes('Inserted during save');
  }, key);
  await page.reload();
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Inserted during save');
  await page.click('#spacesBtn');
  await page.getByRole('menuitem', { name: /Renamed during save/ }).click();
  assert.equal(await page.inputValue('#spaceName'), 'Renamed during save');
});

test('a blind localStorage fallback cannot delete IndexedDB-only spaces (board #624)', { timeout: 90000 }, async t => {
  const context = await profile(t);
  const page = await context.newPage();
  // IndexedDB holds two spaces and there is no localStorage mirror, as
  // with a store too large to mirror. Visit the app first so the
  // database and its kv store exist before seeding the record.
  await page.goto(url);
  await editable(page);
  await page.goto(url + 'fixture');
  const space = (id, name) => ({ id, name, rootId: 'root', oppositions: [],
    nodes: { root: { id: 'root', title: 'Root', text: name, parents: [], children: [], x: 0, y: 0, created: 1 } } });
  await idbPut(page, 'store', { saved: 1, text: JSON.stringify({
    spaces: { a: space('a', 'IndexedDB A'), b: space('b', 'IndexedDB B') },
    currentId: 'a', order: ['a', 'b'], views: {}, helpHidden: true }) });
  await page.evaluate(k => { localStorage.removeItem(k); localStorage.setItem('blockIdb', '1'); }, key);
  await page.addInitScript(() => {
    if (!localStorage.getItem('blockIdb')) return;
    Object.defineProperty(window, 'indexedDB', {
      configurable: true, value: { open() { throw new Error('blocked'); } },
    });
  });
  await page.goto(url);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'First space');
  await page.fill('#spaceName', 'Fallback space');
  await page.waitForFunction(k => localStorage.getItem(k)?.includes('Fallback space'), key);
  // IndexedDB returns: the fallback save is adopted additively, and the
  // spaces it never saw survive.
  await page.goto(url + 'fixture');
  await page.evaluate(() => localStorage.removeItem('blockIdb'));
  await page.goto(url);
  await editable(page);
  await page.waitForFunction(k => {
    const names = Object.values(JSON.parse(localStorage.getItem(k) || '{"spaces":{}}').spaces).map(s => s.name);
    return names.includes('IndexedDB A') && names.includes('IndexedDB B') && names.includes('Fallback space');
  }, key);
  const primary = JSON.parse((await idbGet(page, 'store')).text);
  assert.deepEqual(Object.values(primary.spaces).map(s => s.name).sort(),
    ['Fallback space', 'IndexedDB A', 'IndexedDB B']);
});

test('two tabs journaling on pagehide both survive (board #624)', { timeout: 90000 }, async t => {
  const context = await profile(t);
  const first = await context.newPage();
  await first.goto(url + 'fixture');
  const space = (id, name) => ({ id, name, rootId: 'root', oppositions: [],
    nodes: { root: { id: 'root', title: 'Root', text: 'before ' + id, parents: [], children: [], x: 0, y: 0, created: 1 } } });
  await first.evaluate(({ k, text }) => localStorage.setItem(k, text), { k: key, text: JSON.stringify({
    spaces: { a: space('a', 'Space A'), b: space('b', 'Space B') },
    currentId: 'a', order: ['a', 'b'], views: {}, helpHidden: true }) });
  await first.goto(url);
  await editable(first);
  const second = await first.context().newPage();
  await second.goto(url);
  await second.click('#spacesBtn');
  await second.getByRole('menuitem', { name: /Space B/ }).click();
  await editable(second);
  // Block the primary write in both tabs so only the pagehide journals
  // can carry these edits, then journal from both tabs.
  for (const page of [first, second]) {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, k) {
        if (k === 'store') throw new DOMException('Test quota', 'QuotaExceededError');
        return put.call(this, value, k);
      };
    });
    await page.click(root);
  }
  await first.fill('#noteText', 'journal from tab one');
  await second.fill('#noteText', 'journal from tab two');
  for (const page of [first, second]) {
    await page.waitForSelector('#saveWarning:visible');
    await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  }
  const journals = await first.evaluate(k =>
    Object.keys(localStorage).filter(name => name.startsWith(k + '.journal.')), key);
  assert.equal(journals.length, 2, 'each tab journaled under its own key');
  await first.close({ runBeforeUnload: false });
  await second.close({ runBeforeUnload: false });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.waitForFunction(k => {
    const texts = Object.values(JSON.parse(localStorage.getItem(k)).spaces)
      .map(s => s.nodes.root.text);
    return texts.includes('journal from tab one') && texts.includes('journal from tab two');
  }, key);
  const primary = JSON.parse((await idbGet(page, 'store')).text);
  assert.deepEqual(Object.values(primary.spaces).map(s => s.nodes.root.text).sort(),
    ['journal from tab one', 'journal from tab two']);
});

test('an in-place edit during a held persist keeps its journal (board #624)', { timeout: 90000 }, async t => {
  const page = await example(t);
  await page.evaluate(() => {
    const original = persistStore;
    window.persistHeld = false;
    persistStore = async text => {
      if (!window.persistHeld) {
        window.persistHeld = true;
        await new Promise(resolve => { window.releasePersist = resolve; });
      }
      return original(text);
    };
  });
  await page.fill('#spaceName', 'First rename');
  await page.waitForFunction(() => window.persistHeld);
  // Let the held persist land, block every later primary write: only
  // the journal can carry the second rename from here.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let allowed = 1;
    IDBObjectStore.prototype.put = function (value, k) {
      if (k === 'store' && !allowed--) throw new DOMException('Test quota', 'QuotaExceededError');
      return put.call(this, value, k);
    };
  });
  await page.fill('#spaceName', 'Second rename');
  await page.evaluate(() => window.releasePersist());
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id].name === 'First rename', key);
  await page.waitForFunction(k => Object.keys(localStorage)
    .filter(name => name.startsWith(k + '.journal.'))
    .some(name => localStorage.getItem(name).includes('Second rename')), key);
  await page.close({ runBeforeUnload: false });
  const reopened = await page.context().newPage();
  await reopened.goto(url);
  await editable(reopened);
  assert.equal(await reopened.inputValue('#spaceName'), 'Second rename');
});

test('a journal updated during a held persist is not deleted (board #624)', { timeout: 90000 }, async t => {
  const page = await example(t);
  const writeJournal = name => page.evaluate(({ k, name }) => {
    const store = JSON.parse(localStorage.getItem(k));
    store.spaces[Arbor.space.id].name = name;
    const text = JSON.stringify(store);
    localStorage.setItem(k + '.journal.other', JSON.stringify(
      { j: mirrorHash(text), s: [Arbor.space.id], f: {}, k: [], text }));
  }, { k: key, name });
  await writeJournal('Journal one');
  await page.evaluate(() => {
    const original = persistStore;
    window.persistHeld = false;
    persistStore = async text => {
      if (!window.persistHeld) {
        window.persistHeld = true;
        await new Promise(resolve => { window.releasePersist = resolve; });
      }
      return original(text);
    };
  });
  await page.fill('#spaceName', 'Trigger save');
  await page.waitForFunction(() => window.persistHeld);
  await writeJournal('Journal two');
  await page.evaluate(() => window.releasePersist());
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id].name === 'Trigger save', key);
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(k => localStorage.getItem(k + '.journal.other')?.includes('Journal two'), key),
    'newer journal revision survives the save that adopted the older one');
  await page.evaluate(() => saveNow());
  assert.equal(await page.inputValue('#spaceName'), 'Journal two');
  assert.equal(await page.evaluate(k => localStorage.getItem(k + '.journal.other'), key), null);
});

test('a journal-only first visit recovers at boot (board #624)', { timeout: 90000 }, async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  const space = { id: 's', name: 'Journal only space', rootId: 'root', oppositions: [],
    nodes: { root: { id: 'root', title: 'Root', text: 'keep me', parents: [], children: [], x: 0, y: 0, created: 1 } } };
  const text = JSON.stringify({ spaces: { s: space }, currentId: 's', order: ['s'], views: {}, helpHidden: true });
  const mirrorHash = value => {
    let a = 0x811c9dc5, b = 5381;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
    return value.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
  };
  await page.evaluate(({ k, journal }) => localStorage.setItem(k + '.journal.other', journal),
    { k: key, journal: JSON.stringify({ j: mirrorHash(text), s: ['s'], f: {}, k: [], text }) });
  await page.goto(url);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Journal only space');
  await page.waitForFunction(k => localStorage.getItem(k + '.journal.other') === null, key);
  assert.ok((await idbGet(page, 'store')).text.includes('Journal only space'));
});

test('initial migration waits for the store lock and reconciles a migrated primary (board #624)', { timeout: 90000 }, async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  const space = name => ({ id: 's', name, rootId: 'root', oppositions: [],
    nodes: { root: { id: 'root', title: 'Root', text: 'keep me', parents: [], children: [], x: 0, y: 0, created: 1 } } });
  const storeText = name => JSON.stringify(
    { spaces: { s: space(name) }, currentId: 's', order: ['s'], views: {}, helpHidden: true });
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('arbor', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => { open.result.close(); resolve(); };
  }));
  await page.evaluate(({ k, text }) => localStorage.setItem(k, text),
    { k: key, text: storeText('Original space') });
  // Hold the store lock as a tab mid-migration/save would: this tab's
  // boot migration must wait instead of persisting its stale snapshot.
  await page.evaluate(k => {
    navigator.locks.request(k, async () => {
      window.lockAcquired = true;
      await new Promise(resolve => { window.releaseLock = resolve; });
    });
  }, key);
  await page.waitForFunction(() => window.lockAcquired);
  const tab = await context.newPage();
  await tab.goto(url);
  await tab.waitForTimeout(700);
  assert.equal(await idbGet(page, 'store'), null, 'migration waits for the store lock');
  assert.equal(await tab.evaluate(() => document.body.inert), true);
  // Meanwhile the other tab migrated and edited: its primary (and no
  // mirror, as after a large edit) is what this tab must reconcile with.
  await idbPut(page, 'store', { text: storeText('Edited after migration'), saved: 1 });
  await page.evaluate(k => { localStorage.removeItem(k); localStorage.removeItem(k + '.mirror'); }, key);
  await page.evaluate(() => window.releaseLock());
  await editable(tab);
  assert.equal(await tab.inputValue('#spaceName'), 'Edited after migration');
  assert.ok((await idbGet(page, 'store')).text.includes('Edited after migration'));
});

test('restoring a copy retires a superseded journal instead of re-adopting it (board #624)', { timeout: 90000 }, async t => {
  const page = await example(t);
  const id = await page.evaluate(() => Arbor.space.id);
  const name = await page.inputValue('#spaceName');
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
  const mirror = JSON.parse(await page.evaluate(k => localStorage.getItem(k), key));
  mirror.spaces[id].name = 'Superseded journal';
  const text = JSON.stringify(mirror);
  const journal = JSON.stringify({ j: journalHash(text), s: [id], f: {}, k: [], text });
  await page.goto(url + 'fixture');
  await page.evaluate(({ k, journal }) => {
    localStorage.setItem(k, '{damaged');
    localStorage.setItem(k + '.journal.other', journal);
  }, { k: key, journal });
  await idbPut(page, 'store', { text: '{damaged', saved: 1 });
  await page.goto(url);
  await page.waitForSelector('#recoverCopy:visible');
  page.once('dialog', dialog => dialog.accept());
  await Promise.all([page.waitForEvent('load'), page.click('#recoverCopy')]);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), name, 'the chosen copy wins over the journal');
  assert.equal(await page.evaluate(k => localStorage.getItem(k + '.journal.other'), key), null);
  assert.ok(!(await idbGet(page, 'store')).text.includes('Superseded journal'));
});

test('a journal rewritten during a restore persist is preserved (board #624)', { timeout: 90000 }, async t => {
  const page = await example(t);
  const id = await page.evaluate(() => Arbor.space.id);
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
  const mirror = JSON.parse(await page.evaluate(k => localStorage.getItem(k), key));
  const journalFor = name => {
    const store = JSON.parse(JSON.stringify(mirror));
    store.spaces[id].name = name;
    const text = JSON.stringify(store);
    return JSON.stringify({ j: journalHash(text), s: [id], f: {}, k: [], text });
  };
  await page.goto(url + 'fixture');
  await page.evaluate(({ k, journal }) => {
    localStorage.setItem(k, '{damaged');
    localStorage.setItem(k + '.journal.other', journal);
  }, { k: key, journal: journalFor('Superseded journal') });
  await idbPut(page, 'store', { text: '{damaged', saved: 1 });
  await page.goto(url);
  await page.waitForSelector('#recoverCopy:visible');
  await page.evaluate(() => {
    const original = persistStore;
    window.persistHeld = false;
    persistStore = async text => {
      if (!window.persistHeld) {
        window.persistHeld = true;
        await new Promise(resolve => { window.releasePersist = resolve; });
      }
      return original(text);
    };
  });
  page.once('dialog', dialog => dialog.accept());
  await page.click('#recoverCopy');
  await page.waitForFunction(() => window.persistHeld);
  // Another tab journals a genuinely newer edit while the restore is
  // in flight: retiring the captured revision must not delete it.
  await page.evaluate(({ k, journal }) => localStorage.setItem(k + '.journal.other', journal),
    { k: key, journal: journalFor('Concurrent journal') });
  const loaded = page.waitForEvent('load');
  await page.evaluate(() => window.releasePersist());
  await loaded;
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Concurrent journal');
  await page.waitForFunction(k => localStorage.getItem(k + '.journal.other') === null, key);
  assert.ok((await idbGet(page, 'store')).text.includes('Concurrent journal'));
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

test('takeover waits for the save marker before enabling a new editor', async t => {
  const first = await example(t);
  const second = await first.context().newPage();
  await second.addInitScript(k => {
    window.addEventListener('storage', e => {
      if (e.key !== k + '.ready' || !e.newValue || window.marker) return;
      e.stopImmediatePropagation();
      window.marker = { key: e.key, newValue: e.newValue };
    }, true);
  }, key);
  await second.goto(url);
  await second.waitForSelector('body.watching #takeOver:enabled');
  for (const page of [first, second]) await page.click(root);
  await first.fill('#noteText', 'Pending before handoff');
  await second.click('#takeOver');
  await second.waitForFunction(() => window.marker);
  await second.evaluate(() => dispatchEvent(new StorageEvent('storage', { ...window.marker, newValue: 'stale ticket' })));
  for (const page of [first, second]) assert.ok(await page.locator('#noteText').evaluate(el => el.readOnly));
  await second.evaluate(() => dispatchEvent(new StorageEvent('storage', window.marker)));
  await editable(second);
  assert.equal(await second.inputValue('#noteText'), 'Pending before handoff');
  await first.waitForSelector('body.watching #takeOver:enabled');
  assert.equal(await first.inputValue('#noteText'), 'Pending before handoff');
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
  await enableAdvanced(page);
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

async function layoutExample(t, rows, oppositions = [], view) {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(({ key, rows, oppositions, view }) => {
    const nodes = {};
    for (const [id, parents, x, y] of rows) {
      nodes[id] = { id, title: id, text: '', parents, children: [], x, y, created: 1 };
      for (const p of parents) nodes[p].children.push(id);
    }
    const s = { id: 's', name: 'Layout', rootId: rows[0][0], nodes, oppositions };
    localStorage.setItem(key, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: { s: view }, helpHidden: true }));
  }, { key, rows, oppositions, view });
  await page.goto(url);
  await editable(page);
  return page;
}

const panelBox = page => page.locator('#panel').boundingBox();
const panelGrip = edge => '.panel-grip[data-edge="' + edge + '"]';
async function dragGrip(page, edge, dx, dy, cancel = false) {
  const grip = await page.locator(panelGrip(edge)).boundingBox();
  const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
}
async function panelExample(t) {
  const page = await layoutExample(t, [['a', [], 0, 0], ['b', ['a'], 160, 0]], [], { x: 180, y: 260, k: 1 });
  await page.click(root);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).transform === 'none');
  return page;
}

test('docked and floating panel sizes persist independently without moving the graph', async t => {
  const page = await panelExample(t);
  const graph = () => page.evaluate(() => [Arbor.space, document.querySelector('#world').getAttribute('transform')]);
  const start = await graph(), dock = await panelBox(page);
  await dragGrip(page, 'w', -116, 0);
  const wider = await panelBox(page);
  assert.deepEqual(wider, { ...dock, x: dock.x - 116, width: dock.width + 116 });
  await page.click('#panelDock');
  const initial = await panelBox(page);
  assert.equal(initial.width, 386);
  await dragGrip(page, 'sw', -74, -94);
  const resized = await panelBox(page);
  assert.deepEqual(resized, { ...initial, x: initial.x - 74, width: initial.width + 74, height: initial.height - 94 });
  assert.deepEqual(await graph(), start);
  assert.ok(await page.isDisabled('#undoBtn'));
  await page.click('#panelClose');
  await page.click(root);
  assert.deepEqual(await panelBox(page), resized);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).panelSizes?.height === 506, key);
  await page.reload();
  await editable(page);
  await page.click(root);
  assert.deepEqual(await panelBox(page), resized);
  await page.click('#panelDock');
  assert.deepEqual(await panelBox(page), wider);
  assert.deepEqual(await graph(), start);
  await page.click('#fitBtn');
  const last = await page.locator('.node[data-id="b"] .body').boundingBox();
  assert.ok(last.x + last.width < wider.x);
  const left = await page.locator(root).boundingBox();
  assert.ok(Math.abs((left.x + last.x + last.width) / 2 - (wider.x - 14) / 2) < 1);
});

test('panel grips support keyboard, reset, cancellation and a smaller window', async t => {
  const page = await panelExample(t);
  const initial = await panelBox(page);
  await page.press(panelGrip('w'), 'Shift+ArrowLeft');
  assert.equal((await panelBox(page)).width, initial.width + 40);
  await dragGrip(page, 'w', -150, 0, true);
  assert.equal((await panelBox(page)).width, initial.width + 40);
  await dragGrip(page, 'w', -440, 0);
  const wide = await panelBox(page);
  await page.setViewportSize({ width: 780, height: 640 });
  await page.waitForFunction(() => document.querySelector('#panel').offsetWidth <= 405);
  const small = await panelBox(page);
  assert.equal(small.x + small.width, 766);
  for (const id of ['#topbar', '#viewbar']) {
    await page.locator(id).scrollIntoViewIfNeeded();
    const r = await page.locator(id).boundingBox();
    assert.ok(r.x >= 0 && r.x + r.width < small.x, id);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForFunction(w => document.querySelector('#panel').offsetWidth === w, wide.width);
  await page.dblclick(panelGrip('w'));
  assert.deepEqual(await panelBox(page), initial);
  await page.click('#panelDock');
  const floating = await panelBox(page);
  await dragGrip(page, 'nw', 50, 80);
  const changed = await panelBox(page);
  assert.equal(changed.x, floating.x + 50);
  assert.equal(changed.y, floating.y + 80);
  assert.equal(changed.height, floating.height - 80);
  await page.press(panelGrip('s'), 'Enter');
  assert.deepEqual(await panelBox(page), floating);
});

test('phone sheet remembers height and preview sizing stays temporary', async t => {
  const page = await panelExample(t);
  await page.click('#themeBtn');
  await dragGrip(page, 'w', -64, 0);
  const desktop = await panelBox(page);
  assert.equal(desktop.width, 450);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.waitForSelector(panelGrip('n') + '[aria-valuenow]');
  const sheet = await panelBox(page);
  await dragGrip(page, 'n', 0, 85);
  const shorter = await panelBox(page);
  assert.ok(Math.abs(shorter.height - sheet.height + 85) < 1);
  assert.equal(shorter.width, 300);
  assert.ok(await page.isHidden(panelGrip('w')));
  const controls = await page.locator('#viewbar').boundingBox();
  assert.ok(controls.y + controls.height < shorter.y);
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k)).panelSizes.sheet, key);
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).panelSizes.dock, key), desktop.width);
  await page.reload();
  await editable(page);
  await page.click(root);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).transform === 'none');
  assert.deepEqual(await panelBox(page), shorter);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForSelector(panelGrip('w') + '[aria-valuenow="450"]');
  assert.deepEqual(await panelBox(page), desktop);
  const link = await page.evaluate(() => Arbor.SpaceCodec.toLink(Arbor.space, location.origin + '/'));
  await page.goto(link);
  await page.waitForSelector('body.previewing');
  await page.click(root);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).transform === 'none');
  await dragGrip(page, 'w', -50, 0);
  assert.equal((await panelBox(page)).width, desktop.width + 50);
  assert.ok(await page.locator('#noteText').evaluate(el => el.readOnly));
  await page.click('#closePreviewBtn');
  await editable(page);
  await page.click(root);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#panel')).transform === 'none');
  assert.deepEqual(await panelBox(page), desktop);
  const snapshot = await page.evaluate(() => Arbor.SpaceCodec.encode(Arbor.space));
  assert.ok(!JSON.stringify(snapshot).includes('panelSizes'));
});

test('viewport keeps crossing ties interactive with both ends off-screen', async t => {
  const page = await layoutExample(t, [
    ['a', [], -500, 300], ['b', ['a'], 1700, 300],
    ['c', [], -400, 600], ['d', ['c'], 100, 1400],
    ['e', [], 1500, -600], ['f', ['e'], 2000, 100]
  ], [['a', 'b']], { x: 0, y: 0, k: 1 });
  assert.equal(await page.locator('.node:visible').count(), 0);
  const visibleEdges = () => page.locator('.edge').evaluateAll(all =>
    all.filter(g => getComputedStyle(g).display !== 'none').map(g => g.dataset.p));
  assert.deepEqual(await visibleEdges(), ['a', 'a']);
  await page.mouse.move(550, 260);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(550, 340);
  assert.equal(await page.locator('.edge.cutting').count(), 2);
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.b.parents), ['a']);
  await page.mouse.up({ button: 'middle' });
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.b.parents), []);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), []);
  await page.click('#undoBtn');
  await page.waitForSelector('.edge.opposition .vis[x1]', { state: 'attached' });
  assert.deepEqual(await visibleEdges(), ['a', 'a']);
  await page.setViewportSize({ width: 1800, height: 720 });
  await page.waitForSelector('.node[data-id="b"]:visible');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.waitForSelector('.node[data-id="b"]', { state: 'hidden' });
  assert.deepEqual(await visibleEdges(), ['a', 'a']);
});

test('a large pan batches pointer updates and reuses unchanged SVG geometry', async t => {
  const rows = Array.from({ length: 1000 }, (_, i) =>
    ['n' + i, i ? ['n' + (i - 1)] : [], 100 + i * 180, 300]);
  const page = await layoutExample(t, rows, [], { x: 0, y: 0, k: 1 });
  const before = await page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space));
  const stats = await page.evaluate(async () => {
    const canvas = document.querySelector('#canvas'), world = document.querySelector('#world');
    let writes = 0, camera = 0;
    const observer = new MutationObserver(records => {
      for (const r of records) {
        if (r.target === world) camera++;
        else writes++;
      }
    });
    observer.observe(world, { attributes: true, subtree: true });
    const send = (type, clientX) => canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 17, button: 0, clientX, clientY: 500, bubbles: true
    }));
    send('pointerdown', 1100);
    for (let i = 1; i <= 20; i++) send('pointermove', 1100 - 45 * i);
    send('pointerup', 200);
    await new Promise(requestAnimationFrame);
    observer.disconnect();
    return { camera, writes };
  });
  assert.equal(stats.camera, 1);
  assert.ok(stats.writes < 200, 'Only boundary crossings should need SVG changes');
  assert.ok(await page.isHidden(root));
  assert.ok(await page.isVisible('.node[data-id="n5"]'));
  assert.ok(await page.locator('.node:visible').count() < 12);
  await page.click('#zoomOut');
  await page.waitForFunction(() => document.querySelector('#zoomLabel').textContent === '80%');
  assert.deepEqual(await page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space)), before);
  await page.click('#searchBtn');
  await page.fill('#searchInput', 'n999');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#noteTitle'), 'n999');
  await page.click('#focusBtn');
  await page.click('#fitBtn');
  await page.waitForSelector('.node[data-id="n999"]:visible');
});

test('dragging and title edits refresh only the affected line endpoints', async t => {
  const page = await layoutExample(t, [
    ['a', [], 150, 250], ['b', ['a'], 420, 250], ['c', ['b'], 750, 250]
  ], [], { x: 0, y: 0, k: 1 });
  const line = page.locator('.edge[data-p="a"] .vis');
  const other = page.locator('.edge[data-p="b"] .vis');
  const start = Number(await line.getAttribute('x1'));
  const before = await other.evaluate(el => el.outerHTML);
  await page.mouse.move(150, 250);
  await page.mouse.down();
  await page.mouse.move(210, 250);
  await page.mouse.up();
  await page.waitForFunction(x => +document.querySelector('.edge[data-p="a"] .vis').getAttribute('x1') === x, start + 60);
  await page.click(root);
  await page.fill('#noteTitle', 'An unusually long title for this note');
  await page.waitForFunction(x => +document.querySelector('.edge[data-p="a"] .vis').getAttribute('x1') > x, start + 60);
  assert.equal(await other.evaluate(el => el.outerHTML), before);
  await page.click('#undoBtn');
  await page.click('#undoBtn');
  await page.waitForFunction(x => +document.querySelector('.edge[data-p="a"] .vis').getAttribute('x1') === x, start);
});

test('slow frames shorten animation temporarily without changing the final layout', async t => {
  const page = await layoutExample(t, [['a', [], 0, 0], ['b', ['a'], 450, 0]]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await editable(page);
  await page.click(root);
  const result = await page.evaluate(() => {
    const raf = window.requestAnimationFrame;
    const pending = [];
    window.requestAnimationFrame = callback => pending.push(callback);
    const canvas = document.querySelector('#canvas');
    const child = document.querySelector('.node[data-id="b"]');
    const point = () => child.transform.baseVal.getItem(0).matrix.e;
    const initial = point();
    document.querySelector('#tidyBtn').click();
    const target = Arbor.space.nodes.b.x;
    const step = time => pending.splice(0).forEach(fn => fn(time));
    step(1000);
    const first = point();
    for (const time of [1040, 1080, 1120]) step(time);
    window.requestAnimationFrame = raf;
    return { initial, first, final: point(), target, fast: canvas.classList.contains('fast-motion') };
  });
  assert.notEqual(result.initial, result.first);
  assert.notEqual(result.first, result.target);
  assert.ok(result.fast);
  assert.ok(Math.abs(result.final - result.target) < 0.001);
  await page.waitForSelector('#canvas:not(.fast-motion)');
  assert.equal(await page.evaluate(() => Arbor.space.nodes.b.x), result.target);
});

const dragView = { x: 0, y: 0, k: 1 };
const sharedRows = [
  ['a', [], 240, 240], ['b', [], 640, 240], ['own', ['a'], 120, 360],
  ['join', ['a', 'b'], 440, 340], ['tail', ['join'], 440, 500],
  ['deep', ['own', 'tail'], 240, 520]
];
const readGraph = page => page.evaluate(() => Arbor.space.nodes);
async function dragNote(page, id, dx, dy, during) {
  const body = page.locator('.node[data-id="' + id + '"] .body');
  const box = await body.boundingBox();
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  if (during) await during();
  await page.mouse.up();
}
function translated(nodes, ids, dx, dy) {
  const copy = structuredClone(nodes);
  for (const id of ids) { copy[id].x += dx; copy[id].y += dy; }
  return copy;
}

test('plain drag moves only the note; Shift-drag moves the branch, shared joins stay until all parents move', async t => {
  const page = await layoutExample(t, sharedRows, [['a', 'tail']], dragView);
  const initial = await readGraph(page);
  const expected = translated(initial, ['a'], 84, -40);   // plain drag: children stay
  await dragNote(page, 'a', 84, -40, async () => assert.deepEqual(await readGraph(page), expected));
  assert.deepEqual(await readGraph(page), expected);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), [['a', 'tail']]);
  await page.click('#undoBtn');
  assert.deepEqual(await readGraph(page), initial);
  await page.click('#redoBtn');
  assert.deepEqual(await readGraph(page), expected);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces.s.nodes.a.x === 324, key);
  await page.reload();
  await editable(page);
  assert.deepEqual(await readGraph(page), expected);
  // Shift-drag a: its own branch follows, but join (also b's child) and
  // deep (own + tail) stay until all their parents move.
  await page.keyboard.down('Shift');
  await dragNote(page, 'a', 60, 40);
  await page.keyboard.up('Shift');
  assert.deepEqual(await readGraph(page), translated(expected, ['a', 'own'], 60, 40));
  const before = await readGraph(page);
  await page.keyboard.down('Shift');
  await dragNote(page, 'join', 20, 40);
  await page.keyboard.up('Shift');
  assert.deepEqual(await readGraph(page), translated(before, ['join', 'tail'], 20, 40));
});

test('plain drag leaves a collapsed branch; Shift-dragging a common ancestor moves it exactly once', async t => {
  const page = await layoutExample(t, [
    ['a', [], 250, 150], ['b', ['a'], 150, 300], ['c', ['a'], 500, 250],
    ['d', ['c'], 600, 350], ['join', ['d', 'b', 'a'], 400, 380],
    ['nested', ['join', 'a'], 350, 510], ['tail', ['nested'], 500, 560],
    ['other', [], 780, 420]
  ], [['join', 'other']], dragView);
  await page.click(root);
  await page.click('#collapseBtn');
  await page.click('#panelClose');
  assert.equal(await page.locator('.node:visible').count(), 2);
  const initial = await readGraph(page);
  await dragNote(page, 'a', 40, 60);
  const alone = translated(initial, ['a'], 40, 60);   // plain drag: hidden branch stays
  assert.deepEqual(await readGraph(page), alone);
  await page.keyboard.down('Shift');
  await dragNote(page, 'a', -20, 40);
  await page.keyboard.up('Shift');
  assert.deepEqual(await readGraph(page),
    translated(alone, ['a', 'b', 'c', 'd', 'join', 'nested', 'tail'], -20, 40));
});

test('dragging a selection moves only it; Shift-dragging brings both parents branches and the shared child', async t => {
  const page = await layoutExample(t, sharedRows, [], dragView);
  const initial = await readGraph(page);
  for (const id of ['a', 'b']) await page.click('.node[data-id="' + id + '"] .body', { modifiers: ['Shift'] });
  await dragNote(page, 'b', 40, 48);
  const selected = translated(initial, ['a', 'b'], 40, 48);   // plain drag: selection only
  assert.deepEqual(await readGraph(page), selected);
  assert.equal(await page.locator('.node.picked').count(), 2);
  await page.keyboard.down('Shift');
  await dragNote(page, 'b', -16, 24);
  await page.keyboard.up('Shift');
  // Shift-drag: both branches follow, including own, the shared join and
  // tail, and deep once own and tail both move.
  assert.deepEqual(await readGraph(page),
    translated(selected, ['a', 'b', 'own', 'join', 'tail', 'deep'], -16, 24));
  assert.equal(await page.locator('.node.picked').count(), 2);
});

test('Auto tidy re-tidies perfectly after a drag, wherever the branch was dropped', async t => {
  const page = await layoutExample(t, [
    ['a', [], 300, 300], ['b', [], 600, 300], ['join', ['a', 'b'], 450, 400],
    ['tail', ['join'], 450, 540], ['other', [], 820, 400]
  ], [['tail', 'other']], dragView);
  await page.click('#autoTidyBtn');
  const initial = await readGraph(page);
  await dragNote(page, 'a', -120, 40);
  const after = await readGraph(page);
  // Perfectly tidy beats not moving notes: the dropped branch takes its
  // canonical place again. Only the starting root's new place anchors the
  // layout, so the whole shape translates with it.
  assert.deepEqual(after, translated(initial, Object.keys(initial), -120, 40));
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), [['tail', 'other']]);
  await page.click('#undoBtn');
  assert.deepEqual(await readGraph(page), initial);
  await page.click('#redoBtn');
  assert.deepEqual(await readGraph(page), after);
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  const tidied = await readGraph(page);
  assert.deepEqual(tidied, after);
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), tidied);
});

test('dragging two of three parents in a narrow dark layout re-tidies around the starting root', async t => {
  const page = await layoutExample(t, [
    ['a', [], 100, 220], ['b', [], 290, 220], ['c', [], 200, 470],
    ['join', ['a', 'b', 'c'], 190, 320]
  ], [], dragView);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.click('#themeBtn');
  await page.click('#autoTidyBtn');
  const initial = await readGraph(page);
  for (const id of ['a', 'b']) await page.click('.node[data-id="' + id + '"] .body', { modifiers: ['Shift'] });
  await dragNote(page, 'a', 12, -40);
  assert.deepEqual(await readGraph(page), translated(initial, Object.keys(initial), 12, -40));
});

test('manual Tidy separates isolated roots locally, keeping the starting root fixed', async t => {
  const page = await layoutExample(t, [
    ['b', [], 280, 300], ['a', [], 250, 260], ['c', [], 600, 300], ['d', [], 620, 300],
  ], [], dragView);
  await page.click('.node[data-id="a"] .body', { button: 'right' });
  await page.getByText('Make this the starting note', { exact: true }).click();
  const initial = await readGraph(page);
  await page.click('.node[data-id="b"] .body');
  await page.click('.node.root .body');
  await page.keyboard.press('t');   // Tidy has no hotkey
  assert.deepEqual(await readGraph(page), initial);
  await page.click('#tidyBtn');
  const after = await readGraph(page);
  assert.deepEqual(after, translated(initial, ['b'], 18, 24));
  assert.ok(await page.isDisabled('#tidyBtn'));
  await page.click('#undoBtn');
  assert.deepEqual(await readGraph(page), initial);
  await page.click('#redoBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Auto tidy leaves unconnected notes where the user put them', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', [], 40, 10], ['c', [], 120, 0], ['d', [], 185, 0],
  ]);
  const initial = await readGraph(page);
  await page.click('#themeBtn');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  assert.deepEqual(after, initial);   // no ties, no Auto tidy movement
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('adding an unattached note under Auto tidy moves no existing notes', async t => {
  // Six chains of four: a loose note used to be ring-seeded during Auto tidy
  // and act as an obstacle that pushed the k1 branch aside.
  const rows = [['a', [], 0, 0]];
  for (let i = 0; i < 6; i++) {
    let parent = 'a';
    for (let j = 0; j < 4; j++) { rows.push(['k' + i + '_' + j, [parent], i * 50, j * 50]); parent = 'k' + i + '_' + j; }
  }
  const page = await layoutExample(t, rows, [], { x: 640, y: 360, k: 1 });
  await page.click('#autoTidyBtn');
  const before = await readGraph(page);
  const existing = async () => {
    const nodes = await readGraph(page);
    return Object.fromEntries(Object.keys(before).map(id => [id, nodes[id]]));
  };
  await page.mouse.click(1100, 600);   // empty canvas, far from the tree
  let nodes = await readGraph(page);
  assert.equal(Object.keys(nodes).length, Object.keys(before).length + 1);
  assert.deepEqual(await existing(), before);
  await page.fill('#noteTitle', 'loose');
  await page.click('#panelClose');   // finishing the title re-tidies too
  assert.deepEqual(await existing(), before);
  // Clicking just beside k5_0 would overlap it: only the new note shifts clear.
  const near = before.k5_0;
  await page.mouse.click(640 + near.x - 40, 360 + near.y);
  nodes = await readGraph(page);
  assert.equal(Object.keys(nodes).length, Object.keys(before).length + 2);
  assert.deepEqual(await existing(), before);
  const added = Object.values(nodes).filter(n => !before[n.id] && n.title !== 'loose');
  assert.equal(added.length, 1);
  assert.deepEqual([added[0].parents, added[0].children], [[], []]);
  assert.ok(Math.hypot(added[0].x - (near.x - 40), added[0].y - near.y) > 1, 'new note shifted clear');
  const radii = await page.locator('.node').evaluateAll(all => Object.fromEntries(
    all.map(el => [el.dataset.id, Number(el.querySelector('.body').getAttribute('r'))])));
  for (const n of Object.values(nodes)) {
    if (n.id === added[0].id) continue;
    assert.ok(Math.hypot(n.x - added[0].x, n.y - added[0].y) >= radii[n.id] + radii[added[0].id] + 15.99,
      'new note clear of ' + n.id);
  }
});

test('Auto tidy separates stacked roots once, using title sizes and preserving shared branches', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['largeTitleHere', [], 0, 0], ['c', [], 0, 0], ['d', [], 0, 0],
    ['join', ['a', 'c'], 50, 90], ['leaf', ['largeTitleHere'], 80, 130], ['dchild', ['d'], 20, 160],
  ]);
  const initial = await readGraph(page);
  const radii = await page.locator('.node').evaluateAll(all => Object.fromEntries(
    all.map(el => [el.dataset.id, Number(el.querySelector('.body').getAttribute('r'))])));
  assert.ok(radii.largeTitleHere > radii.a);
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  assert.deepEqual(after.a, initial.a);
  for (const a of Object.values(after)) {
    assert.deepEqual(a.parents, initial[a.id].parents);
    assert.deepEqual(a.children, initial[a.id].children);
    for (const b of Object.values(after)) {
      if (b.id <= a.id) continue;
      assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= radii[a.id] + radii[b.id] + 15.99, a.id + ' / ' + b.id);
    }
  }
  await page.click('#undoBtn');
  assert.deepEqual(await readGraph(page), initial);
  await page.click('#redoBtn');
  assert.deepEqual(await readGraph(page), after);
  await page.reload();
  await editable(page);
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Tidy from an opposing root keeps the starting note and mutual tie intact', async t => {
  const page = await layoutExample(t, [['a', [], 250, 300], ['b', [], 294, 300]], [['a', 'b']], dragView);
  const initial = await readGraph(page);
  await page.click('.node[data-id="b"] .body');
  await page.click('#tidyBtn');
  const after = await readGraph(page);
  assert.deepEqual(after.a, initial.a);
  assert.ok(Math.hypot(after.a.x - after.b.x, after.a.y - after.b.y) >= 80);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), [['a', 'b']]);
  await page.click('#tidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('manual Tidy clears a stacked root without covering an unrelated branch', async t => {
  const page = await layoutExample(t, [
    ['a', [], 240, 300], ['b', [], 280, 300], ['c', [], 550, 300], ['d', ['c'], 365, 300],
  ], [], dragView);
  const initial = await readGraph(page);
  await page.click('.node[data-id="a"] .body');
  await page.click('#tidyBtn');
  const after = await readGraph(page);
  for (const id of ['a', 'c', 'd']) assert.deepEqual(after[id], initial[id]);
  for (const n of [after.a, after.d]) assert.ok(Math.hypot(after.b.x - n.x, after.b.y - n.y) >= 79.99);
});

test('an opposition tie alone attaches a note, and the example shows one', async t => {
  const page = await layoutExample(t, [
    ['a', [], 250, 300], ['b', ['a'], 450, 300], ['c', [], 650, 300],
    ['d', [], 250, 520], ['e', [], 450, 520], ['f', [], 650, 520],
  ], [['b', 'c'], ['e', 'f']], { x: 0, y: 0, k: 1 });
  const floating = id => page.locator(`.node[data-id="${id}"]`).evaluate(g => g.classList.contains('floating'));
  assert.equal(await floating('c'), false);   // tied to the tree by opposition only
  assert.equal(await floating('d'), true);    // no ties at all
  assert.equal(await floating('e'), true);    // opposes f, but neither reaches the tree
  assert.equal(await floating('f'), true);
  // The brand mark is the tree logo, as in the favicon.
  assert.equal(await page.locator('.brand .logo-tree').count(), 1);

  const examplePage = await example(t);
  const titles = await examplePage.evaluate(() => Arbor.space.oppositions.map(pair =>
    pair.map(id => Arbor.space.nodes[id].title).sort()));
  assert.deepEqual(titles, [['Reliabilism', 'Virtue epistemology']]);
  assert.equal(await examplePage.locator('.edge.opposition').count(), 1);
});

test('turning Auto tidy on does not move the example space', async t => {
  const page = await example(t);
  const positions = () => page.evaluate(() => Object.fromEntries(
    Object.values(Arbor.space.nodes).map(n => [n.title, [n.x, n.y]])));
  const before = await positions();
  assert.equal(Object.keys(before).length, 13);
  assert.equal(await page.locator('.edge.opposition').count(), 1);
  await page.click('#autoTidyBtn');
  assert.equal(await page.locator('#autoTidyBtn').getAttribute('aria-checked'), 'true');
  assert.deepEqual(await positions(), before);
});

test('backup state sits quietly in the top bar instead of toasts', async t => {
  // Folder backup: the status offers setup, then confirms each backup in place.
  const context = await profile(t);
  await context.addInitScript(() => {
    window.__files = {};
    const dir = {
      name: 'Backups',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFileHandle: async name => ({ createWritable: async () => ({
        write: async data => { window.__files[name] = data; }, close: async () => {},
      }), move: async to => { window.__files[to] = window.__files[name]; delete window.__files[name]; } }),
      removeEntry: async () => {},
    };
    window.showDirectoryPicker = async () => dir;
    // A fake handle cannot be structured-cloned into IndexedDB; store a stand-in.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, k) {
      return put.call(this, k === 'backupDir' ? 'fake-handle' : value, k);
    };
  });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  const status = page.locator('#backupStatus');
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Back up');
  assert.equal(await page.locator('#savedPill').count(), 0);
  assert.equal(await page.locator('#toast.show').count(), 0);   // no prompt on open
  await status.click();
  await page.getByRole('menuitem', { name: /Computer folder/ }).click();
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  assert.match(await status.getAttribute('title'), /Backing up to “Backups”/);
  assert.equal(await page.evaluate(() => Object.keys(window.__files).length), 1);

  // Without folder access, a week-old backup shows as a top-bar download offer.
  const plain = await profile(t);
  const stale = await plain.newPage();
  await stale.goto(url + 'fixture');
  await stale.evaluate(k => {
    const s = { id: 's', name: 'Old', rootId: 'a', oppositions: [],
      nodes: { a: { id: 'a', title: 'a', text: '', parents: [], children: [], x: 0, y: 0, created: 1 } } };
    localStorage.setItem(k, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: {},
      helpHidden: true, backup: { since: Date.now() - 8 * 864e5 } }));
  }, key);
  await stale.goto(url);
  await editable(stale);
  await stale.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Download backup');
  assert.equal(await stale.locator('#toast.show').count(), 0);
  const download = stale.waitForEvent('download');
  await stale.click('#backupStatus');
  await stale.getByRole('menuitem', { name: 'Download all spaces' }).click();
  await download;
  await stale.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Back up');
});

test('startup prompt offers each unconnected backup destination until dismissed', async t => {
  const fakeFolder = context => context.addInitScript(() => {
    window.__files = {};
    const dir = {
      name: 'Backups',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFileHandle: async name => ({ createWritable: async () => ({
        write: async data => { window.__files[name] = data; }, close: async () => {},
      }), move: async to => { window.__files[to] = window.__files[name]; delete window.__files[name]; } }),
      removeEntry: async () => {},
    };
    window.showDirectoryPicker = async () => dir;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, k) {
      return put.call(this, k === 'backupDir' ? 'fake-handle' : value, k);
    };
  });
  const seed = async (page, backup, dismissed) => {
    await page.goto(url + 'fixture');
    await page.evaluate(({ k, backup, dismissed }) => {
      const s = { id: 's', name: 'Old', rootId: 'a', oppositions: [],
        nodes: { a: { id: 'a', title: 'a', text: '', parents: [], children: [], x: 0, y: 0, created: 1 } } };
      localStorage.setItem(k, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: {},
        helpHidden: true, backup }));
      localStorage.setItem('arbor.backupPrompt.v1', JSON.stringify(dismissed));
    }, { k: key, backup, dismissed });
  };

  // Neither connected: both rows show, the app stays usable, and each row
  // drops as its destination connects (one connected, then both).
  const context = await profile(t, { backupPrompt: true });
  await fakeFolder(context);
  const backupSource = readFileSync(join(rootDir, 'js/backup.js'), 'utf8')
    .replace(/const GOOGLE_DRIVE_CLIENT_ID = '[^']*';/, "const GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';");
  await context.route('**/js/backup.js', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: backupSource }));
  await context.route('https://accounts.google.com/gsi/client', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `
      window.google = { accounts: { oauth2: { initTokenClient: config => ({
        requestAccessToken: () => config.callback({ access_token: 'test-token', expires_in: 3600 }),
      }) } } };` }));
  await context.addInitScript(() => {
    window.__drive = { files: {}, seq: 0 };
    const reply = (status, data) => new Response(JSON.stringify(data),
      { status, headers: { 'Content-Type': 'application/json' } });
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      if (!String(url).startsWith('https://www.googleapis.com/')) return realFetch(url, options);
      const drive = window.__drive, method = options.method || 'GET';
      const bodyText = options.body ? await new Blob([options.body]).text() : '';
      const parsed = new URL(url);
      if (method === 'GET' && parsed.pathname === '/drive/v3/files') {
        const q = parsed.searchParams.get('q') || '';
        const files = Object.values(drive.files).filter(f => !f.trashed &&
          (q.includes('application/vnd.google-apps.folder')
            ? f.mimeType === 'application/vnd.google-apps.folder' && f.appProperties?.arborBackupFolder === '1'
            : f.parents?.includes(q.match(/'([^']+)' in parents/)?.[1]) && (f.appProperties?.arborBackupFile === '1' || f.appProperties?.arborSyncManifest === '1')));
        return reply(200, { files });
      }
      if (method === 'POST' && parsed.pathname === '/drive/v3/files') {
        const meta = JSON.parse(bodyText), id = 'drive-folder-' + (++drive.seq);
        drive.files[id] = { id, ...meta, createdTime: '2026-12-22T00:00:0' + drive.seq + 'Z' };
        return reply(200, { id, name: meta.name });
      }
      const metaPatch = parsed.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (method === 'GET' && metaPatch && parsed.searchParams.get('alt') === 'media') {
        const f = drive.files[decodeURIComponent(metaPatch[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        return new Response(new Uint8Array(f.bodyBytes || []),
          { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      }
      if (method === 'PATCH' && metaPatch) {
        const f = drive.files[decodeURIComponent(metaPatch[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        const meta = JSON.parse(await new Blob([options.body]).text());
        f.appProperties = { ...f.appProperties, ...meta.appProperties };
        f.modifiedTime = '2026-12-22T04:00:' + String(++drive.seq % 60).padStart(2, '0') + 'Z';
        f.md5Checksum = 'md5-' + drive.seq;
        return reply(200, { id: f.id, name: f.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      if (parsed.pathname.startsWith('/upload/drive/v3/files')) {
        const meta = JSON.parse(bodyText.split('\r\n\r\n')[1].split('\r\n--')[0]);
        const existingId = parsed.pathname.split('/').pop();
        if (method === 'PATCH' && !drive.files[existingId]) return reply(404, { error: { message: 'gone' } });
        const id = method === 'PATCH' ? existingId : 'drive-file-' + (++drive.seq);
        drive.files[id] = { ...drive.files[id], id, name: meta.name,
          bodyBytes: meta.appProperties?.arborSyncManifest
            ? [...new TextEncoder().encode(bodyText.split('\r\n\r\n')[2].split('\r\n--')[0])]
            : drive.files[id]?.bodyBytes,
          parents: meta.parents || drive.files[id]?.parents,
          appProperties: meta.appProperties || drive.files[id]?.appProperties, trashed: false,
          modifiedTime: '2026-12-22T01:00:' + String(++drive.seq).padStart(2, '0') + 'Z',
          size: String(bodyText.length), md5Checksum: 'md5-' + drive.seq };
        const f = drive.files[id];
        return reply(200, { id, name: meta.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      return reply(404, { error: { message: 'unknown endpoint' } });
    };
  });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.waitForFunction(() => !document.querySelector('#connectPrompt').hidden);
  assert.equal(await page.locator('#connectFolderRow').isVisible(), true);
  assert.equal(await page.locator('#connectDriveRow').isVisible(), true);
  assert.match(await page.locator('#connectFolderText').textContent(), /not connected/);
  assert.match(await page.locator('#connectDriveText').textContent(), /not connected/);
  await page.click('#loadExample');   // the prompt never blocks using the app
  await page.click('#connectFolderBtn');
  await page.waitForFunction(() => document.querySelector('#connectFolderRow').hidden &&
    !document.querySelector('#connectDriveRow').hidden &&
    !document.querySelector('#connectPrompt').hidden);
  await page.click('#connectDriveBtn');
  await page.waitForFunction(() => document.querySelector('#connectPrompt').hidden &&
    document.querySelector('#backupStatus').title.includes('Google Drive'));
  assert.deepEqual(await page.evaluate(() =>
    JSON.parse(localStorage.getItem('arbor.backupPrompt.v1') || '{}')), {});

  // Dismissed: "Not now" is remembered per destination across loads.
  const dismissedContext = await profile(t, { backupPrompt: true });
  await fakeFolder(dismissedContext);
  const dismissedPage = await dismissedContext.newPage();
  await dismissedPage.goto(url);
  await editable(dismissedPage);
  await dismissedPage.waitForFunction(() => !document.querySelector('#connectPrompt').hidden);
  await dismissedPage.click('#connectPromptDismiss');
  await dismissedPage.waitForFunction(() => document.querySelector('#connectPrompt').hidden);
  const storedDismissal = await dismissedPage.evaluate(() =>
    JSON.parse(localStorage.getItem('arbor.backupPrompt.v1')));
  assert.ok(storedDismissal.folder && storedDismissal.drive);
  await dismissedPage.reload();
  await editable(dismissedPage);
  await dismissedPage.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Back up');
  await dismissedPage.waitForTimeout(500);   // initBackup decides after the label
  assert.equal(await dismissedPage.locator('#connectPrompt').isHidden(), true);

  // One destination paused, the other dismissed: only the paused row shows.
  // (Drive is always paused at startup: its token is memory-only, so a
  // both-connected startup cannot happen; both-connected is covered above.)
  const driveContext = await profile(t, { backupPrompt: true });
  await fakeFolder(driveContext);
  const drivePage = await driveContext.newPage();
  await seed(drivePage, { drive: { folderId: 'drive-folder-1' } }, { folder: 1 });
  await drivePage.goto(url);
  await editable(drivePage);
  await drivePage.waitForFunction(() => !document.querySelector('#connectPrompt').hidden);
  assert.equal(await drivePage.locator('#connectFolderRow').isHidden(), true);
  assert.match(await drivePage.locator('#connectDriveText').textContent(), /paused/);
  assert.equal(await drivePage.locator('#connectDriveBtn').textContent(), 'Reconnect');

  const folderContext = await profile(t, { backupPrompt: true });
  await fakeFolder(folderContext);
  const folderPage = await folderContext.newPage();
  await seed(folderPage, { folder: 'Backups' }, { drive: 1 });
  await folderPage.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('arbor', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', 'readwrite');
      tx.objectStore('kv').put('fake-handle', 'backupDir');   // no permission: paused
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    };
  }));
  await folderPage.goto(url);
  await editable(folderPage);
  await folderPage.waitForFunction(() => !document.querySelector('#connectPrompt').hidden);
  assert.equal(await folderPage.locator('#connectDriveRow').isHidden(), true);
  assert.match(await folderPage.locator('#connectFolderText').textContent(), /paused/);
  assert.equal(await folderPage.locator('#connectFolderBtn').textContent(), 'Resume');
});

test('one Back up entry offers computer folder and Google Drive, running both', async t => {
  const context = await profile(t);
  // Serve backup.js with a test client ID in place of the real one.
  const backupSource = readFileSync(join(rootDir, 'js/backup.js'), 'utf8')
    .replace(/const GOOGLE_DRIVE_CLIENT_ID = '[^']*';/, "const GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';");
  assert.ok(backupSource.includes('test-client-id'));
  await context.route('**/js/backup.js', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: backupSource }));
  await context.route('https://accounts.google.com/gsi/client', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `
      window.google = { accounts: { oauth2: { initTokenClient: config => {
        window.__driveAuth.config = { client_id: config.client_id, scope: config.scope };
        return { requestAccessToken: options => {
          window.__driveAuth.calls.push(options);
          if (window.__driveAuth.error) config.error_callback(window.__driveAuth.error);
          else config.callback({ access_token: 'test-token', expires_in: 3600, scope: config.scope });
        } };
      } } } };` }));
  await context.addInitScript(() => {
    window.__driveAuth = { calls: [], config: null, error: null };
    window.__drive = { files: {}, calls: [], seq: 0, fail401: false };
    const reply = (status, data) => new Response(JSON.stringify(data),
      { status, headers: { 'Content-Type': 'application/json' } });
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      if (!String(url).startsWith('https://www.googleapis.com/')) return realFetch(url, options);
      const drive = window.__drive, method = options.method || 'GET';
      const bodyText = options.body ? await new Blob([options.body]).text() : '';
      drive.calls.push({ method, url: String(url), auth: options.headers?.Authorization });
      if (options.headers?.Authorization !== 'Bearer test-token') return reply(401, { error: { message: 'bad token' } });
      const parsed = new URL(url);
      if (method === 'GET' && parsed.pathname === '/drive/v3/files') {
        const q = parsed.searchParams.get('q') || '';
        const files = Object.values(drive.files).filter(f => !f.trashed &&
          (q.includes('application/vnd.google-apps.folder')
            ? f.mimeType === 'application/vnd.google-apps.folder' && f.appProperties?.arborBackupFolder === '1'
            : f.parents?.includes(q.match(/'([^']+)' in parents/)?.[1]) && (f.appProperties?.arborBackupFile === '1' || f.appProperties?.arborSyncManifest === '1')));
        return reply(200, { files });
      }
      if (method === 'POST' && parsed.pathname === '/drive/v3/files') {
        const meta = JSON.parse(bodyText), id = 'drive-folder-' + (++drive.seq);
        drive.files[id] = { id, ...meta, createdTime: '2026-12-18T00:00:0' + drive.seq + 'Z' };
        return reply(200, { id, name: meta.name });
      }
      const metaPatch = parsed.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (method === 'GET' && metaPatch && parsed.searchParams.get('alt') === 'media') {
        const f = drive.files[decodeURIComponent(metaPatch[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        return new Response(new Uint8Array(f.bodyBytes || []),
          { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      }
      if (method === 'PATCH' && metaPatch) {
        const f = drive.files[decodeURIComponent(metaPatch[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        const meta = JSON.parse(await new Blob([options.body]).text());
        f.appProperties = { ...f.appProperties, ...meta.appProperties };
        f.modifiedTime = '2026-12-18T04:00:' + String(++drive.seq % 60).padStart(2, '0') + 'Z';
        f.md5Checksum = 'md5-' + drive.seq;
        return reply(200, { id: f.id, name: f.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      if (parsed.pathname.startsWith('/upload/drive/v3/files')) {
        if (drive.fail401 && method === 'PATCH') { drive.fail401 = false; return reply(401, { error: { message: 'expired' } }); }
        const meta = JSON.parse(bodyText.split('\r\n\r\n')[1].split('\r\n--')[0]);
        const existingId = parsed.pathname.split('/').pop();
        if (method === 'PATCH' && !drive.files[existingId]) return reply(404, { error: { message: 'gone' } });
        const id = method === 'PATCH' ? existingId : 'drive-file-' + (++drive.seq);
        drive.files[id] = { ...drive.files[id], id, name: meta.name, body: bodyText,
          bodyBytes: meta.appProperties?.arborSyncManifest
            ? [...new TextEncoder().encode(bodyText.split('\r\n\r\n')[2].split('\r\n--')[0])]
            : drive.files[id]?.bodyBytes,
          parents: meta.parents || drive.files[id]?.parents,
          appProperties: meta.appProperties || drive.files[id]?.appProperties, trashed: false,
          modifiedTime: '2026-12-18T01:00:' + String(++drive.seq).padStart(2, '0') + 'Z',
          size: String(bodyText.length), md5Checksum: 'md5-' + drive.seq };
        const f = drive.files[id];
        return reply(200, { id, name: meta.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      return reply(404, { error: { message: 'unknown endpoint' } });
    };
    window.__files = {};
    window.__folderWrites = 0;
    const dir = {
      name: 'Backups',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFileHandle: async name => ({ createWritable: async () => ({
        write: async data => { window.__folderWrites++; window.__files[name] = data; }, close: async () => {},
      }), move: async to => { window.__files[to] = window.__files[name]; delete window.__files[name]; } }),
      removeEntry: async () => {},
    };
    window.showDirectoryPicker = async () => dir;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, k) {
      return put.call(this, k === 'backupDir' ? 'fake-handle' : value, k);
    };
  });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.click('#loadExample');
  const label = () => page.locator('#backupStatus .backup-label').textContent();
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Back up');

  await enableAdvanced(page);
  // Back up lives only in the top bar; the spaces menu has no duplicate
  // entry, and both destinations and the downloads live in its submenu.
  await page.click('#spacesBtn');
  assert.equal(await page.getByRole('menuitem', { name: /^Back up/ }).count(), 0);
  assert.equal(await page.getByRole('menuitem', { name: 'Download all spaces' }).count(), 0);
  await page.click('#spacesBtn');
  await page.click('#backupStatus');
  for (const name of [/Computer folder/, 'Google Drive', 'Download all spaces', 'Download protected backup'])
    assert.equal(await page.getByRole('menuitem', { name }).count(), 1, String(name));

  // A cancelled sign-in changes nothing.
  await page.evaluate(() => { window.__driveAuth.error = { type: 'popup_closed' }; });
  await page.getByRole('menuitem', { name: 'Google Drive' }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('cancelled'));
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).backup.drive, key), undefined);
  await page.evaluate(() => { window.__driveAuth.error = null; });

  // Computer folder first, then Google Drive alongside it.
  await page.click('#backupStatus');
  await page.getByRole('menuitem', { name: /Computer folder/ }).click();
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backed up' &&
    document.querySelector('#backupStatus').title.includes('Google Drive'));
  assert.match(await page.locator('#backupStatus').getAttribute('title'), /“Backups” and Google Drive/);
  const drive = await page.evaluate(k => ({
    auth: window.__driveAuth, files: Object.values(window.__drive.files).map(({ body, ...f }) => f),
    calls: window.__drive.calls, saved: JSON.parse(localStorage.getItem(k)).backup,
  }), key);
  assert.equal(drive.auth.config.client_id, 'test-client-id');
  assert.equal(drive.auth.config.scope, 'https://www.googleapis.com/auth/drive.file');
  const folder = drive.files.find(f => f.mimeType === 'application/vnd.google-apps.folder');
  assert.equal(folder.name, 'Arbor');
  assert.equal(folder.appProperties.arborBackupFolder, '1');
  const spaceFile = drive.files.find(f => f.appProperties?.arborBackupFile === '1');
  assert.deepEqual(spaceFile.parents, [folder.id]);
  assert.match(spaceFile.name, /\.arbor$/);
  assert.equal(drive.saved.drive.folderId, folder.id);
  assert.equal(Object.values(drive.saved.drive.files)[0].id, spaceFile.id);
  assert.equal(Object.values(drive.saved.drive.files)[0].name, spaceFile.name);
  assert.ok(Object.values(drive.saved.drive.files)[0].modifiedTime);
  assert.ok(drive.calls.every(c => c.auth === 'Bearer test-token'));
  // Sync manifest created last, space file tagged active.
  assert.equal(spaceFile.appProperties.arborRole, 'active');
  const manifestFile = drive.files.find(f => f.appProperties?.arborSyncManifest === '1');
  assert.equal(manifestFile.name, 'Arbor sync.json');
  assert.deepEqual(manifestFile.parents, [folder.id]);
  const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(manifestFile.bodyBytes)));
  assert.equal(manifest.format, 'arbor-drive-sync');
  assert.equal(manifest.active.length, 1);
  assert.deepEqual(manifest.backupOnly, []);
  assert.deepEqual(manifest.tombstones, {});
  assert.equal(drive.saved.drive.manifestId, manifestFile.id);
  assert.ok(drive.saved.drive.deviceId);
  assert.deepEqual(drive.saved.drive.manifest.active, manifest.active);

  // An edit updates the same Drive file.
  await page.click(root);
  await page.fill('#noteText', 'Drive update');
  await page.waitForFunction(id => window.__drive.calls.some(c =>
    c.method === 'PATCH' && c.url.includes('/upload/drive/v3/files/' + id)), spaceFile.id);

  // A 401 pauses Drive backup and offers reconnect; reconnecting resumes
  // updating the same file.
  await page.evaluate(() => { window.__drive.fail401 = true; });
  await page.fill('#noteText', 'Drive update after expiry');
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backup paused');
  assert.match(await page.locator('#backupStatus').getAttribute('title'), /Google Drive backup is paused/);
  const patches = await page.evaluate(() => window.__drive.calls.filter(c => c.method === 'PATCH').length);
  await backupMenu(page, 'Reconnect Google Drive');
  await page.waitForFunction(n => window.__drive.calls.filter(c => c.method === 'PATCH').length > n, patches);
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');

  // Stopping Drive leaves the computer backup working.
  await backupMenu(page, 'Stop Google Drive backup');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('stay there'));
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).backup.drive === undefined, key);
  const before = await page.evaluate(() => ({
    writes: window.__folderWrites, patches: window.__drive.calls.filter(c => c.method === 'PATCH').length,
  }));
  await page.fill('#noteText', 'Folder only');
  await page.waitForFunction(n => window.__folderWrites > n, before.writes);
  assert.equal(await page.evaluate(() => window.__drive.calls.filter(c => c.method === 'PATCH').length), before.patches);
  assert.equal(await label(), 'Backed up');
  assert.doesNotMatch(await page.locator('#backupStatus').getAttribute('title'), /Google Drive/);
});

test('Google Drive save conflict asks before overwriting either side', async t => {
  const mk = (id, name, title) => ({ id, name, created: 1, updated: 1, rootId: 'root',
    oppositions: [], nodes: { root: { id: 'root', title, text: '', parents: [], children: [],
      x: 0, y: 0, created: 1 } } });
  async function conflictPage() {
    const context = await profile(t);
    const backupSource = readFileSync(join(rootDir, 'js/backup.js'), 'utf8')
      .replace(/const GOOGLE_DRIVE_CLIENT_ID = '[^']*';/, "const GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';");
    await context.route('**/js/backup.js', route =>
      route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: backupSource }));
    await context.route('https://accounts.google.com/gsi/client', route =>
      route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `
        window.google = { accounts: { oauth2: { initTokenClient: config => ({
          requestAccessToken: () => config.callback({ access_token: 'test-token', expires_in: 3600 }),
        }) } } };` }));
    await context.addInitScript(() => {
      window.__drive = { files: {}, calls: [], seq: 100, fail401Download: false };
      const reply = (status, data) => new Response(JSON.stringify(data),
        { status, headers: { 'Content-Type': 'application/json' } });
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, options = {}) => {
        if (!String(url).startsWith('https://www.googleapis.com/')) return realFetch(url, options);
        const drive = window.__drive, method = options.method || 'GET';
        const parsed = new URL(url);
        drive.calls.push({ method, url: String(url) });
        if (options.headers?.Authorization !== 'Bearer test-token')
          return reply(401, { error: { message: 'bad token' } });
        if (method === 'GET' && parsed.pathname === '/drive/v3/files') {
          const q = parsed.searchParams.get('q') || '';
          const files = Object.values(drive.files).filter(f => !f.trashed &&
            (q.includes('application/vnd.google-apps.folder')
              ? f.mimeType === 'application/vnd.google-apps.folder' && f.appProperties?.arborBackupFolder === '1'
              : f.parents?.includes(q.match(/'([^']+)' in parents/)?.[1]) && (f.appProperties?.arborBackupFile === '1' || f.appProperties?.arborSyncManifest === '1')))
            .map(({ body, bodyBytes, ...f }) => f);
          return reply(200, { files });
        }
        const download = parsed.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
        if (method === 'GET' && download && parsed.searchParams.get('alt') === 'media') {
          if (drive.fail401Download) { drive.fail401Download = false; return reply(401, { error: { message: 'expired' } }); }
          const f = drive.files[decodeURIComponent(download[1])];
          if (!f) return reply(404, { error: { message: 'gone' } });
          return new Response(new Uint8Array(f.bodyBytes || []),
            { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
        }
        if (method === 'POST' && parsed.pathname === '/drive/v3/files') {
          const meta = JSON.parse(await new Blob([options.body]).text());
          const id = 'drive-folder-' + (++drive.seq);
          drive.files[id] = { id, ...meta, createdTime: '2026-12-18T00:00:00Z' };
          return reply(200, { id, name: meta.name });
        }
        const metaPatch = parsed.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
        if (method === 'GET' && metaPatch && parsed.searchParams.get('alt') === 'media') {
          const f = drive.files[decodeURIComponent(metaPatch[1])];
          if (!f) return reply(404, { error: { message: 'gone' } });
          return new Response(new Uint8Array(f.bodyBytes || []),
            { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
        }
        if (method === 'PATCH' && metaPatch) {
          const f = drive.files[decodeURIComponent(metaPatch[1])];
          if (!f) return reply(404, { error: { message: 'gone' } });
          const meta = JSON.parse(await new Blob([options.body]).text());
          f.appProperties = { ...f.appProperties, ...meta.appProperties };
          f.modifiedTime = '2026-12-18T04:00:' + String(++drive.seq % 60).padStart(2, '0') + 'Z';
          f.md5Checksum = 'md5-' + drive.seq;
          return reply(200, { id: f.id, name: f.name, modifiedTime: f.modifiedTime,
            size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
        }
        if (parsed.pathname.startsWith('/upload/drive/v3/files')) {
          const bodyText = await new Blob([options.body]).text();
          const meta = JSON.parse(bodyText.split('\r\n\r\n')[1].split('\r\n--')[0]);
          const existingId = parsed.pathname.split('/').pop();
          if (method === 'PATCH' && !drive.files[existingId]) return reply(404, { error: { message: 'gone' } });
          const id = method === 'PATCH' ? existingId : 'drive-file-' + (++drive.seq);
          drive.files[id] = { ...drive.files[id], id, name: meta.name, body: bodyText,
          bodyBytes: meta.appProperties?.arborSyncManifest
            ? [...new TextEncoder().encode(bodyText.split('\r\n\r\n')[2].split('\r\n--')[0])]
            : drive.files[id]?.bodyBytes,
            parents: meta.parents || drive.files[id]?.parents,
            appProperties: meta.appProperties || drive.files[id]?.appProperties, trashed: false,
            modifiedTime: '2026-12-18T02:00:' + String(++drive.seq % 60).padStart(2, '0') + 'Z',
            size: String(bodyText.length), md5Checksum: 'md5-' + drive.seq };
          const f = drive.files[id];
          return reply(200, { id, name: meta.name, modifiedTime: f.modifiedTime,
            size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
        }
        return reply(404, { error: { message: 'unknown endpoint' } });
      };
    });
    const page = await context.newPage();
    await page.goto(url + 'fixture');
    await page.evaluate(({ k, spaces }) => {
      localStorage.setItem(k, JSON.stringify({ spaces, order: Object.keys(spaces),
        currentId: 'match', views: {}, helpHidden: true, backup: {} }));
    }, { k: key, spaces: { match: mk('match', 'Local match', 'local'),
      localonly: mk('localonly', 'Local only', 'mine') } });
    await page.goto(url);
    await editable(page);
    await page.evaluate(async cloudSpaces => {
      const folder = { id: 'cloud-folder', name: 'Arbor',
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: { arborBackupFolder: '1' }, createdTime: '2026-12-18T00:00:00Z' };
      window.__drive.files[folder.id] = folder;
      for (const s of cloudSpaces) {
        const bytes = await Arbor.SpaceCodec.fileBytes(
          { ...s, settings: { theme: 'light', autoTidy: false } });
        const id = 'cloud-' + s.id;
        window.__drive.files[id] = { id, name: s.name + ' (hash).arbor', parents: [folder.id],
          appProperties: { arborBackupFile: '1', arborSpaceId: s.id },
          createdTime: '2026-12-18T00:00:00Z', modifiedTime: '2026-12-18T00:10:00Z',
          size: String(bytes.length), md5Checksum: 'md5-' + s.id, bodyBytes: [...bytes] };
      }
      window.__drive.files['cloud-broken'] = { id: 'cloud-broken', name: 'Broken.arbor',
        parents: [folder.id], appProperties: { arborBackupFile: '1', arborSpaceId: 'broken' },
        createdTime: '2026-12-18T00:00:00Z', modifiedTime: '2026-12-18T00:10:00Z',
        size: '3', md5Checksum: 'md5-broken', bodyBytes: [1, 2, 3] };
    }, [mk('match', 'Cloud match', 'cloud'), mk('cloudonly', 'Cloud only', 'theirs')]);
    return page;
  }
  const stored = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const uploads = page => page.evaluate(() =>
    window.__drive.calls.filter(c => c.url.includes('/upload/')).length);
  const dialogOpen = page => page.evaluate(() => document.querySelector('#driveConflictDialog').open);
  const waitDialog = async page => {
    for (let i = 0; i < 100 && !await dialogOpen(page); i++) await page.waitForTimeout(100);
    assert.equal(await dialogOpen(page), true, 'conflict dialog did not open');
  };

  // Cancel (and a 401 while downloading) changes nothing on either side.
  const page = await conflictPage();
  await page.evaluate(() => { window.__drive.fail401Download = true; });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('paused'));
  assert.equal(await dialogOpen(page), false);
  assert.equal((await stored(page)).backup.drive, undefined);
  assert.equal(await uploads(page), 0);
  await backupMenu(page, 'Reconnect Google Drive');
  await waitDialog(page);
  const text = await page.locator('#driveConflictText').textContent();
  assert.match(text, /1 space differs from this device/);
  assert.match(text, /1 new active space is only in Google Drive/);
  assert.match(text, /0 spaces were deleted there/);
  assert.match(text, /0 backup-only spaces stay in Google Drive/);
  assert.match(text, /1 space is only on this device/);
  assert.match(text, /0 folder or order changes/);
  assert.match(text, /1 cloud file is damaged or too large/);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('not connected'));
  assert.equal(await uploads(page), 0);
  assert.equal((await stored(page)).spaces.match.name, 'Local match');
  assert.equal((await stored(page)).backup.drive, undefined);

  // Reverse (keep local): matching cloud file overwritten, cloud-only and
  // damaged files become backup-only (tagged, contents untouched),
  // local-only uploaded, manifest written; reconnecting does not ask again.
  await backupMenu(page, 'Google Drive');
  await waitDialog(page);
  await page.getByRole('button', { name: 'Reverse it (keep local)' }).click();
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  let drive = await page.evaluate(() => window.__drive);
  assert.ok(drive.calls.some(c => c.method === 'PATCH' && c.url.includes('/cloud-match')));
  assert.equal(drive.files['cloud-cloudonly'].appProperties.arborRole, 'backup');
  assert.equal(drive.files['cloud-broken'].appProperties.arborRole, 'backup');
  assert.ok(drive.calls.some(c => c.method === 'PATCH' &&
    c.url.includes('/drive/v3/files/cloud-cloudonly')));   // metadata role tag
  const reversedManifest = JSON.parse(new TextDecoder().decode(new Uint8Array(
    Object.values(drive.files).find(f => f.appProperties?.arborSyncManifest === '1').bodyBytes)));
  assert.deepEqual(reversedManifest.active, ['match', 'localonly']);
  assert.deepEqual([...reversedManifest.backupOnly].sort(), ['broken', 'cloudonly']);
  assert.ok(Object.values(drive.files).some(f => f.appProperties?.arborSpaceId === 'localonly'));
  let saved = await stored(page);
  assert.ok(saved.backup.drive.declined['cloud-cloudonly']);
  assert.ok(saved.backup.drive.declined['cloud-broken']);
  const lists = drive.calls.filter(c => c.method === 'GET').length;
  await backupMenu(page, /Google Drive connected/);
  await page.waitForFunction(n => window.__drive.calls.filter(c => c.method === 'GET').length > n, lists);
  await page.waitForTimeout(300);
  assert.equal(await dialogOpen(page), false);

  // The cloud copy changes on another device: reconnecting asks again, and
  // Adopt replaces matching, keeps local-only, and leaves the backup-only
  // cloud space in Drive unimported.
  await page.evaluate(async () => {
    const s = { id: 'match', name: 'Cloud match v2', created: 1, updated: 2, rootId: 'root',
      oppositions: [], settings: { theme: 'light', autoTidy: false },
      nodes: { root: { id: 'root', title: 'cloud v2', text: '', parents: [], children: [],
        x: 0, y: 0, created: 1 } } };
    const bytes = await Arbor.SpaceCodec.fileBytes(s);
    Object.assign(window.__drive.files['cloud-match'], { bodyBytes: [...bytes],
      modifiedTime: '2026-12-18T03:00:00Z', size: String(bytes.length), md5Checksum: 'md5-v2' });
  });
  await backupMenu(page, /Google Drive connected/);
  await waitDialog(page);
  await page.getByRole('button', { name: 'Adopt cloud change' }).click();
  await page.waitForFunction(k =>
    JSON.parse(localStorage.getItem(k)).spaces.match.name === 'Cloud match v2', key);
  saved = await stored(page);
  assert.equal(saved.spaces.match.name, 'Cloud match v2');
  assert.equal(saved.spaces.match.nodes.root.title, 'cloud v2');
  assert.ok(saved.spaces.localonly);
  assert.equal(saved.spaces.cloudonly, undefined);
  assert.ok(saved.backup.drive.declined['cloud-cloudonly']);
  assert.ok(saved.backup.drive.declined['cloud-broken']);
  assert.deepEqual([...saved.backup.drive.backupOnly].sort(), ['broken', 'cloudonly']);
  const history = await page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('arbor', 1);
    open.onsuccess = () => {
      const req = open.result.transaction('kv').objectStore('kv').get('history:match');
      req.onsuccess = () => resolve(req.result);
    };
  }));
  assert.equal(history.recent[0].space.name, 'Local match');

  // Fresh device choosing cloud first: local-only spaces upload afterwards.
  const fresh = await conflictPage();
  await backupMenu(fresh, 'Google Drive');
  await waitDialog(fresh);
  await fresh.getByRole('button', { name: 'Adopt cloud change' }).click();
  await fresh.waitForFunction(() =>
    Object.values(window.__drive.files).some(f => f.appProperties?.arborSpaceId === 'localonly') &&
    Object.values(window.__drive.files).some(f => f.appProperties?.arborSyncManifest === '1'));
  const freshSaved = await stored(fresh);
  assert.equal(freshSaved.spaces.match.name, 'Cloud match');
  assert.ok(freshSaved.spaces.cloudonly && freshSaved.spaces.localonly);
  assert.deepEqual(freshSaved.backup.drive.manifest.active, ['match', 'cloudonly', 'localonly']);
  assert.deepEqual(freshSaved.backup.drive.backupOnly, ['broken']);
  const freshDrive = await fresh.evaluate(() => window.__drive);
  assert.equal(freshDrive.files['cloud-cloudonly'].appProperties.arborRole, 'active');
  assert.equal(freshDrive.files['cloud-broken'].appProperties.arborRole, 'backup');
});

// Shared mock for the two-device Drive sync tests: GIS + Drive API in the
// page, the 30-second poll callback captured instead of waited for, and
// helpers to act as the other device (replace a cloud space/manifest).
async function driveSyncPage(t, local) {
  const context = await profile(t);
  const backupSource = readFileSync(join(rootDir, 'js/backup.js'), 'utf8')
    .replace(/const GOOGLE_DRIVE_CLIENT_ID = '[^']*';/, "const GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';");
  await context.route('**/js/backup.js', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: backupSource }));
  await context.route('https://accounts.google.com/gsi/client', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: `
      window.google = { accounts: { oauth2: {
        hasGrantedAllScopes: response => !window.__authScopeMissing,
        initTokenClient: config => ({
          requestAccessToken: options => {
            (window.__authCalls = window.__authCalls || []).push(options);
            config.callback(window.__authResponse ||
              { access_token: 'test-token', expires_in: 3600 });
          },
        }) } } };` }));
  await context.addInitScript(() => {
    window.__drive = { files: {}, calls: [], seq: 200, sessions: {}, sessionsCreated: 0 };
    window.__pollCallback = null;
    window.__pollDelay = null;
    const realSetInterval = window.setInterval.bind(window);
    const realClearInterval = window.clearInterval.bind(window);
    window.setInterval = (fn, delay, ...args) => {
      if (delay === 30000) {
        window.__pollCallback = fn;
        window.__pollDelay = delay;
        return 424242;
      }
      return realSetInterval(fn, delay, ...args);
    };
    window.clearInterval = id => {
      if (id === 424242) { window.__pollCallback = null; return; }
      return realClearInterval(id);
    };
    const reply = (status, data) => new Response(JSON.stringify(data),
      { status, headers: { 'Content-Type': 'application/json' } });
    const stamp = drive => new Date(Date.UTC(2026, 11, 18, 5, 0, ++drive.seq)).toISOString();
    const realFetch = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      if (!String(url).startsWith('https://www.googleapis.com/')) return realFetch(url, options);
      const drive = window.__drive, method = options.method || 'GET';
      const parsed = new URL(url);
      drive.calls.push({ method, url: String(url), headers: options.headers || {} });
      if (options.headers?.Authorization !== 'Bearer test-token')
        return reply(401, { error: { message: 'bad token' } });
      if (method === 'GET' && parsed.pathname === '/drive/v3/files') {
        const q = parsed.searchParams.get('q') || '';
        const files = Object.values(drive.files).filter(f => !f.trashed &&
          (q.includes('application/vnd.google-apps.folder')
            ? f.mimeType === 'application/vnd.google-apps.folder' && f.appProperties?.arborBackupFolder === '1'
            : f.parents?.includes(q.match(/'([^']+)' in parents/)?.[1]) &&
              (f.appProperties?.arborBackupFile === '1' || f.appProperties?.arborSyncManifest === '1')))
          .map(({ body, bodyBytes, ...f }) => f);
        if (window.__pageSize && !q.includes('application/vnd.google-apps.folder')) {
          const start = Number(parsed.searchParams.get('pageToken') || 0);
          const pageFiles = files.slice(start, start + window.__pageSize);
          return reply(200, { files: pageFiles,
            ...(start + window.__pageSize < files.length
              ? { nextPageToken: String(start + window.__pageSize) } : {}) });
        }
        return reply(200, { files });
      }
      const filePath = parsed.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
      if (method === 'GET' && filePath && parsed.searchParams.get('alt') === 'media') {
        const f = drive.files[decodeURIComponent(filePath[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        return new Response(new Uint8Array(f.bodyBytes || []),
          { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      }
      if (method === 'PATCH' && filePath) {
        const f = drive.files[decodeURIComponent(filePath[1])];
        if (!f) return reply(404, { error: { message: 'gone' } });
        const meta = JSON.parse(await new Blob([options.body]).text());
        f.appProperties = { ...f.appProperties, ...meta.appProperties };
        f.modifiedTime = stamp(drive);
        f.md5Checksum = 'md5-' + drive.seq;
        return reply(200, { id: f.id, name: f.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      if (method === 'POST' && parsed.pathname === '/drive/v3/files') {
        const meta = JSON.parse(await new Blob([options.body]).text());
        const id = 'drive-folder-' + (++drive.seq);
        drive.files[id] = { id, ...meta, createdTime: stamp(drive) };
        return reply(200, { id, name: meta.name });
      }
      if (parsed.pathname.startsWith('/upload/drive/v3/files') &&
          parsed.searchParams.get('uploadType') === 'resumable') {
        // Resumable initiation: metadata JSON body, session URI in Location.
        const meta = JSON.parse(await new Blob([options.body]).text());
        const existingId = method === 'PATCH' ? parsed.pathname.split('/').pop() : null;
        if (existingId && !drive.files[existingId]) return reply(404, { error: { message: 'gone' } });
        const sessionId = 'session-' + (++drive.seq);
        drive.sessionsCreated++;
        drive.sessions[sessionId] = { meta, existingId, method,
          total: Number(options.headers['X-Upload-Content-Length']),
          contentType: options.headers['X-Upload-Content-Type'],
          received: 0, ranges: [], queries: 0,
          data: new Uint8Array(Number(options.headers['X-Upload-Content-Length'])) };
        return new Response('', { status: 200, headers: {
          Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=' + sessionId } });
      }
      if (parsed.pathname.startsWith('/upload/drive/v3/files') &&
          parsed.searchParams.get('upload_id')) {
        const session = drive.sessions[parsed.searchParams.get('upload_id')];
        if (!session) return reply(404, { error: { message: 'session gone' } });
        const range = options.headers['Content-Range'] || '';
        const finish = () => {
          const id = session.existingId || 'drive-file-' + (++drive.seq);
          drive.files[id] = { ...drive.files[id], id, name: session.meta.name,
            bodyBytes: session.data,
            parents: session.meta.parents || drive.files[id]?.parents,
            appProperties: session.meta.appProperties, trashed: false,
            createdTime: drive.files[id]?.createdTime || stamp(drive),
            modifiedTime: stamp(drive), size: String(session.total),
            md5Checksum: 'md5-' + drive.seq };
          const f = drive.files[id];
          return reply(200, { id, name: f.name, modifiedTime: f.modifiedTime,
            size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
        };
        const incomplete = () => new Response('', { status: 308, headers:
          session.received ? { Range: 'bytes=0-' + (session.received - 1) } : {} });
        if (range === 'bytes */' + session.total) {   // status query
          session.queries++;
          return session.received >= session.total ? finish() : incomplete();
        }
        const m = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!m || Number(m[3]) !== session.total || Number(m[1]) !== session.received)
          return reply(400, { error: { message: 'bad range ' + range } });
        session.ranges.push(range);
        if (window.__resumable500Once && session.received > 0) {
          window.__resumable500Once = false;
          return reply(500, { error: { message: 'boom' } });
        }
        if (window.__resumableExpireOnce) {   // session expired mid-upload
          window.__resumableExpireOnce = false;
          delete drive.sessions[parsed.searchParams.get('upload_id')];
          return reply(404, { error: { message: 'session gone' } });
        }
        const chunk = new Uint8Array(await new Blob([options.body]).arrayBuffer());
        let take = chunk.length;
        if (window.__resumableZeroOnce) {   // Drive keeps none of a chunk
          window.__resumableZeroOnce = false;
          take = 0;
        }
        if (window.__resumablePartialOnce) {   // Drive keeps only part of a chunk
          window.__resumablePartialOnce = false;
          take = Math.min(1024 * 1024, chunk.length);
        }
        session.data.set(chunk.subarray(0, take), session.received);
        session.received += take;
        return session.received >= session.total ? finish() : incomplete();
      }
      if (parsed.pathname.startsWith('/upload/drive/v3/files')) {
        const bodyText = await new Blob([options.body]).text();
        const meta = JSON.parse(bodyText.split('\r\n\r\n')[1].split('\r\n--')[0]);
        const existingId = parsed.pathname.split('/').pop();
        if (method === 'PATCH' && !drive.files[existingId]) return reply(404, { error: { message: 'gone' } });
        const id = method === 'PATCH' ? existingId : 'drive-file-' + (++drive.seq);
        drive.files[id] = { ...drive.files[id], id, name: meta.name, body: bodyText,
          bodyBytes: meta.appProperties?.arborSyncManifest
            ? [...new TextEncoder().encode(bodyText.split('\r\n\r\n')[2].split('\r\n--')[0])]
            : drive.files[id]?.bodyBytes,
          parents: meta.parents || drive.files[id]?.parents,
          appProperties: meta.appProperties || drive.files[id]?.appProperties, trashed: false,
          createdTime: drive.files[id]?.createdTime || stamp(drive),
          modifiedTime: stamp(drive),
          size: String(bodyText.length), md5Checksum: 'md5-' + drive.seq };
        const f = drive.files[id];
        return reply(200, { id, name: meta.name, modifiedTime: f.modifiedTime,
          size: f.size, md5Checksum: f.md5Checksum, appProperties: f.appProperties });
      }
      return reply(404, { error: { message: 'unknown endpoint' } });
    };
    window.__seedFolder = () => {
      window.__drive.files['cloud-folder'] = { id: 'cloud-folder', name: 'Arbor',
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: { arborBackupFolder: '1' }, createdTime: '2026-12-18T00:00:00Z' };
    };
    window.__cloudSpace = async (s, role = 'active') => {
      const bytes = await Arbor.SpaceCodec.fileBytes(
        { ...s, settings: { theme: 'light', autoTidy: false } });
      const id = 'cloud-' + s.id, drive = window.__drive;
      drive.files[id] = { id, name: s.name + ' (hash).arbor', parents: ['cloud-folder'],
        appProperties: { arborBackupFile: '1', arborSpaceId: s.id, arborRole: role },
        createdTime: drive.files[id]?.createdTime || '2026-12-18T00:00:00Z',
        modifiedTime: stamp(drive), size: String(bytes.length),
        md5Checksum: 'md5-' + drive.seq, bodyBytes: [...bytes] };
    };
    window.__setManifest = manifest => {
      const bytes = new TextEncoder().encode(JSON.stringify(manifest));
      const drive = window.__drive;
      drive.files['cloud-manifest'] = { id: 'cloud-manifest', name: 'Arbor sync.json',
        parents: ['cloud-folder'], appProperties: { arborSyncManifest: '1' },
        createdTime: drive.files['cloud-manifest']?.createdTime || '2026-12-18T00:00:00Z',
        modifiedTime: stamp(drive), size: String(bytes.length),
        md5Checksum: 'md5-' + drive.seq, bodyBytes: [...bytes] };
    };
    window.__getManifest = () => {
      const f = Object.values(window.__drive.files)
        .find(x => x.appProperties?.arborSyncManifest === '1');
      return f ? JSON.parse(new TextDecoder().decode(new Uint8Array(f.bodyBytes))) : null;
    };
  });
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(({ k, local }) => localStorage.setItem(k, JSON.stringify(local)),
    { k: key, local });
  await page.goto(url);
  await editable(page);
  await page.evaluate(() => window.__seedFolder());
  return page;
}
const driveSpace = (id, name, title = name) => ({ id, name, created: 1, updated: 1,
  rootId: 'root', oppositions: [],
  nodes: { root: { id: 'root', title, text: '', parents: [], children: [], x: 0, y: 0, created: 1 } } });
const driveManifest = (active, extra = {}) => ({ format: 'arbor-drive-sync', version: 1,
  updatedAt: 1000, deviceId: 'other-device', active, folders: [], spaceFolders: {},
  tombstones: {}, backupOnly: [], ...extra });
const storedStore = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
async function waitDriveDialog(page) {
  await page.waitForFunction(() => document.querySelector('#driveConflictDialog').open);
}

test('Drive sync adopts folders and order, prompts on a folder-only poll change, cancel snoozes', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta'), c: driveSpace('c', 'Gamma') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b', 'c'], currentId: 'a',
    views: {}, helpHidden: true, folders: [{ id: 'f1', name: 'Local' }],
    spaceFolders: { b: 'f1' }, backup: {} });
  await page.evaluate(async ({ cloud, manifest }) => {
    for (const s of cloud) await window.__cloudSpace(s);
    await window.__cloudSpace({ id: 'old', name: 'Old backup', created: 1, updated: 1,
      rootId: 'root', oppositions: [], nodes: { root: { id: 'root', title: 'old', text: '',
        parents: [], children: [], x: 0, y: 0, created: 1 } } }, 'backup');
    window.__setManifest(manifest);
  }, { cloud: [spaces.a, spaces.b, spaces.c, driveSpace('d', 'Delta')],
       manifest: driveManifest(['c', 'a', 'd', 'b'], {
         folders: [{ id: 'f2', name: 'Cloud' }, { id: 'f1', name: 'Renamed' }],
         spaceFolders: { c: 'f2', d: 'f2', b: 'f1' }, backupOnly: ['old'] }) });

  await backupMenu(page, 'Google Drive');
  await waitDriveDialog(page);
  const text = await page.locator('#driveConflictText').textContent();
  assert.match(text, /1 new active space/);
  assert.match(text, /1 backup-only space/);
  assert.match(text, /folder or order changes/);
  await page.getByRole('button', { name: 'Adopt cloud change' }).click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).order.join() === 'c,a,d,b', key);
  let saved = await storedStore(page);
  assert.deepEqual(saved.folders, [{ id: 'f2', name: 'Cloud' }, { id: 'f1', name: 'Renamed' }]);
  assert.deepEqual(saved.spaceFolders, { c: 'f2', d: 'f2', b: 'f1' });
  assert.equal(saved.spaces.old, undefined);
  assert.deepEqual(saved.backup.drive.manifest.active, ['c', 'a', 'd', 'b']);
  assert.deepEqual(saved.backup.drive.backupOnly, ['old']);
  await page.waitForFunction(() => window.__pollDelay === 30000);
  assert.ok(await page.evaluate(() => !!window.__pollCallback));

  // Folder-only remote change, detected by the captured 30-second poll.
  await page.evaluate(() => {
    const manifest = window.__getManifest();
    manifest.folders[0].name = 'Cloud renamed elsewhere';
    manifest.spaceFolders.a = 'f2';
    manifest.updatedAt = 2000;
    window.__setManifest(manifest);
  });
  await page.evaluate(() => window.__pollCallback());
  await waitDriveDialog(page);
  assert.match(await page.locator('#driveConflictText').textContent(), /0 spaces differ/);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backup paused');
  saved = await storedStore(page);
  assert.equal(saved.folders[0].name, 'Cloud');
  assert.ok(saved.backup.drive.snoozed);
  assert.equal(await page.evaluate(() => window.__pollCallback), null);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open), false);

  // Explicit reconnect re-asks; reversing restores the local folders in
  // Drive, and the next poll is silent.
  await backupMenu(page, 'Reconnect Google Drive');
  await waitDriveDialog(page);
  await page.getByRole('button', { name: 'Reverse it (keep local)' }).click();
  await page.waitForFunction(() => window.__getManifest().folders[0].name === 'Cloud');
  const manifest = await page.evaluate(() => window.__getManifest());
  assert.deepEqual(manifest.spaceFolders, { c: 'f2', d: 'f2', b: 'f1' });
  const lists = await page.evaluate(() =>
    window.__drive.calls.filter(c => c.method === 'GET').length);
  await page.evaluate(() => window.__pollCallback());
  await page.waitForFunction(n =>
    window.__drive.calls.filter(c => c.method === 'GET').length > n, lists);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open), false);
});

test('Drive tombstones adopt to Recently Deleted, reverse re-activates, delete tags backup', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(async ({ cloud, manifest }) => {
    for (const s of cloud) await window.__cloudSpace(s);
    window.__setManifest(manifest);
  }, { cloud: [spaces.a, spaces.b], manifest: driveManifest(['a', 'b']) });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open), false);

  // A local folder change uploads a new manifest without any prompt.
  page.once('dialog', d => d.accept('Ethics'));
  await menu(page, '＋ New folder');
  await page.waitForFunction(() => window.__getManifest().folders.length === 1);
  const folderId = (await storedStore(page)).folders[0].id;
  await page.click('#spacesBtn');
  await page.evaluate(() => {
    const items = [...document.querySelectorAll('#menu button, #menu .label')];
    const source = items.find(el => el.textContent.includes('Beta'));
    const target = items.find(el => el.textContent.includes('Ethics'));
    const dataTransfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  await page.waitForFunction(id => window.__getManifest().spaceFolders.b === id, folderId);

  // The other device deletes Beta: focus check prompts, adopt trashes it.
  await page.evaluate(() => {
    const manifest = window.__getManifest();
    manifest.active = ['a'];
    manifest.backupOnly = ['b'];
    manifest.tombstones = { b: Date.now() };
    delete manifest.spaceFolders.b;
    manifest.updatedAt = 3000;
    window.__setManifest(manifest);
    window.__drive.files['cloud-b'].appProperties.arborRole = 'backup';
    window.dispatchEvent(new Event('focus'));
  });
  await waitDriveDialog(page);
  assert.match(await page.locator('#driveConflictText').textContent(), /1 space was deleted/);
  await page.getByRole('button', { name: 'Adopt cloud change' }).click();
  await page.waitForFunction(k => !JSON.parse(localStorage.getItem(k)).spaces.b, key);
  let saved = await storedStore(page);
  assert.deepEqual(saved.order, ['a']);
  assert.deepEqual(saved.backup.drive.backupOnly, ['b']);
  assert.ok(saved.backup.drive.tombstones.b);
  await menu(page, 'Recently Deleted');
  await page.waitForFunction(() => document.querySelector('#trashList').textContent.includes('Beta'));
  assert.match(await page.locator('#trashList').textContent(), /Whole space/);

  // Restoring from Recently Deleted re-activates it in Drive.
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.waitForFunction(() => window.__getManifest().active.includes('b') &&
    !window.__getManifest().backupOnly.includes('b'));
  assert.equal(await page.evaluate(() =>
    window.__drive.files['cloud-b'].appProperties.arborRole), 'active');

  // Deleted there again, but reversed here: Beta stays and is re-activated.
  await page.evaluate(() => {
    const manifest = window.__getManifest();
    manifest.active = manifest.active.filter(id => id !== 'b');
    manifest.backupOnly = ['b'];
    manifest.tombstones = { b: Date.now() + 1000 };
    delete manifest.spaceFolders.b;
    manifest.updatedAt = 4000;
    window.__setManifest(manifest);
    window.__drive.files['cloud-b'].appProperties.arborRole = 'backup';
    window.__pollCallback();
  });
  await waitDriveDialog(page);
  await page.getByRole('button', { name: 'Reverse it (keep local)' }).click();
  await page.waitForFunction(() => window.__getManifest().active.includes('b') &&
    !window.__getManifest().tombstones.b);
  assert.ok((await storedStore(page)).spaces.b);
  assert.equal(await page.evaluate(() =>
    window.__drive.files['cloud-b'].appProperties.arborRole), 'active');

  // Deleting Beta here tags its Drive file backup and tombstones it;
  // the file itself stays in Drive.
  page.once('dialog', d => d.accept());
  await menu(page, 'Delete this space');
  await page.waitForFunction(() => window.__getManifest().tombstones.b &&
    window.__getManifest().backupOnly.includes('b'));
  const drive = await page.evaluate(() => window.__drive);
  assert.ok(drive.files['cloud-b']);
  assert.equal(drive.files['cloud-b'].appProperties.arborRole, 'backup');
  assert.equal((await storedStore(page)).spaces.b, undefined);
});

test('Drive manifest migration is silent when matching, damaged manifest aborts paused', async t => {
  const a = driveSpace('a', 'Alpha');
  const page = await driveSyncPage(t, { spaces: { a }, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true,
    backup: { drive: { folderId: 'cloud-folder', last: 1,
      files: { a: { id: 'cloud-a', name: 'Alpha (hash).arbor',
        modifiedTime: '2026-12-18T00:10:00Z', size: '10', md5Checksum: 'md5-a' } },
      declined: { 'cloud-old': { spaceId: 'old',
        modifiedTime: '2026-12-18T00:10:00Z', size: '10', md5Checksum: 'md5-old' } } } } });
  await page.evaluate(async s => {
    await window.__cloudSpace(s);
    Object.assign(window.__drive.files['cloud-a'], {
      modifiedTime: '2026-12-18T00:10:00Z', size: '10', md5Checksum: 'md5-a' });
    delete window.__drive.files['cloud-a'].appProperties.arborRole;
    await window.__cloudSpace({ id: 'old', name: 'Old', created: 1, updated: 1,
      rootId: 'root', oppositions: [], nodes: { root: { id: 'root', title: 'old', text: '',
        parents: [], children: [], x: 0, y: 0, created: 1 } } });
    Object.assign(window.__drive.files['cloud-old'], {
      modifiedTime: '2026-12-18T00:10:00Z', size: '10', md5Checksum: 'md5-old' });
    delete window.__drive.files['cloud-old'].appProperties.arborRole;
  }, a);
  await backupMenu(page, 'Reconnect Google Drive');
  await page.waitForFunction(() => window.__getManifest()?.active.join() === 'a');
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open), false);
  const manifest = await page.evaluate(() => window.__getManifest());
  assert.deepEqual(manifest.backupOnly, ['old']);
  const drive = await page.evaluate(() => window.__drive);
  assert.equal(drive.files['cloud-a'].appProperties.arborRole, 'active');
  assert.equal(drive.files['cloud-old'].appProperties.arborRole, 'backup');
  assert.equal((await storedStore(page)).spaces.old, undefined);

  const damaged = await driveSyncPage(t, { spaces: { a }, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await damaged.evaluate(async s => {
    await window.__cloudSpace(s);
    window.__drive.files['cloud-manifest'] = { id: 'cloud-manifest', name: 'Arbor sync.json',
      parents: ['cloud-folder'], appProperties: { arborSyncManifest: '1' },
      createdTime: '2026-12-18T00:00:00Z', modifiedTime: '2026-12-18T00:10:00Z',
      size: '4', md5Checksum: 'md5-bad', bodyBytes: [123, 110, 111, 125] };
  }, a);
  await backupMenu(damaged, 'Google Drive');
  await damaged.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('manifest in Drive is damaged'));
  assert.equal(await damaged.evaluate(() =>
    window.__drive.calls.filter(c => c.url.includes('/upload/')).length), 0);
  assert.equal((await storedStore(damaged)).backup.drive, undefined);
  assert.equal((await storedStore(damaged)).spaces.a.name, 'Alpha');
});

test('Drive sign-in failure names the error, folder switch asks, listing paginates', async t => {
  const a = driveSpace('a', 'Alpha');
  // access_denied (OAuth app in Testing, account not a test user) is named,
  // and the next attempt forces the consent prompt.
  const denied = await driveSyncPage(t, { spaces: { a }, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true,
    backup: { drive: { folderId: 'cloud-folder', last: 1, files: {} } } });
  await denied.evaluate(async s => {
    await window.__cloudSpace(s);
    window.__setManifest({ format: 'arbor-drive-sync', version: 1, updatedAt: 1000,
      deviceId: 'other', active: ['a'], folders: [], spaceFolders: {},
      tombstones: {}, backupOnly: [] });
    window.__authResponse = { error: 'access_denied' };
  }, a);
  await backupMenu(denied, 'Reconnect Google Drive');
  await denied.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('access_denied') &&
    document.querySelector('#toast').textContent.includes('test user'));
  await denied.evaluate(() => { window.__authResponse = null; window.__pageSize = 1; });
  await backupMenu(denied, 'Reconnect Google Drive');
  // Paginated listing (one file per page) still finds space + manifest.
  await denied.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  assert.deepEqual(await denied.evaluate(() => window.__authCalls.map(c => c.prompt)),
    ['', 'consent']);
  assert.ok(await denied.evaluate(() => window.__drive.calls
    .some(c => c.method === 'GET' && c.url.includes('pageToken=1'))));
  assert.equal(await denied.evaluate(() =>
    document.querySelector('#driveConflictDialog').open), false);

  // A configured folder missing from this account (wrong account or deleted
  // folder) asks before switching; cancelling changes nothing.
  const switched = await driveSyncPage(t, { spaces: { a }, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true,
    backup: { drive: { folderId: 'old-folder', last: 1, files: {} } } });
  await switched.evaluate(async s => { await window.__cloudSpace(s); }, a);
  switched.once('dialog', dialog => dialog.dismiss());
  await backupMenu(switched, 'Reconnect Google Drive');
  await switched.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('not found in this Google account'));
  assert.equal((await storedStore(switched)).backup.drive.folderId, 'old-folder');
  assert.equal(await switched.evaluate(() => window.__drive.calls
    .filter(c => c.url.includes('/upload/')).length), 0);
  switched.once('dialog', dialog => dialog.accept());
  await backupMenu(switched, 'Reconnect Google Drive');
  await switched.waitForFunction(k =>
    JSON.parse(localStorage.getItem(k)).backup.drive.folderId === 'cloud-folder', key);
});

test('Drive space files over 5 MiB upload resumable and resume after failures', async t => {
  const a = driveSpace('a', 'Alpha');
  const page = await driveSyncPage(t, { spaces: { a }, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  // A >5 MiB space file (direct uploadDriveFile call: a real space that
  // large would not fit localStorage to seed) with Drive keeping only
  // part of the first chunk, then a 500 on a later chunk.
  const result = await page.evaluate(async () => {
    const total = 5 * 1024 * 1024 + 12345;
    const bytes = new Uint8Array(total);
    for (let i = 0; i < total; i++) bytes[i] = i % 251;
    const checksum = data => {
      let h = 0;
      for (const b of data) h = (Math.imul(h, 31) + b) >>> 0;
      return h;
    };
    const multipartBefore = window.__drive.calls
      .filter(c => c.url.includes('uploadType=multipart')).length;
    window.__resumablePartialOnce = true;
    window.__resumable500Once = true;
    const created = await uploadDriveFile('a', 'Alpha (hash).arbor', bytes, null, 'active');
    const session = Object.values(window.__drive.sessions).at(-1);
    const summary = { created, total, expected: checksum(bytes),
      got: checksum(session.data), received: session.received,
      ranges: session.ranges, queries: session.queries, method: session.method,
      contentType: session.contentType, meta: session.meta,
      multipart: window.__drive.calls
        .filter(c => c.url.includes('uploadType=multipart')).length - multipartBefore };
    // Updating the same file resumably: PATCH initiation, trashed:false.
    const bytes2 = new Uint8Array(5 * 1024 * 1024 + 999).fill(7);
    summary.updated = await uploadDriveFile('a', 'Alpha (hash).arbor', bytes2, created.id, 'active');
    const session2 = Object.values(window.__drive.sessions).at(-1);
    summary.updateMethod = session2.method;
    summary.updateMeta = session2.meta;
    summary.updateChecksum = checksum(session2.data);
    summary.updateExpected = checksum(bytes2);
    // First chunk kept 0 bytes: 308 with no Range must resume from 0,
    // not skip to the chunk end.
    window.__resumableZeroOnce = true;
    summary.zeroCreated = await uploadDriveFile('a', 'Alpha (hash).arbor', bytes, null, 'active');
    const session3 = Object.values(window.__drive.sessions).at(-1);
    summary.zeroRanges = session3.ranges;
    summary.zeroChecksum = checksum(session3.data);
    // Expired session (404 on a chunk) restarts once in a fresh session.
    const sessionsBefore = window.__drive.sessionsCreated;
    window.__resumableExpireOnce = true;
    summary.expireCreated = await uploadDriveFile('a', 'Alpha (hash).arbor', bytes, null, 'active');
    const session4 = Object.values(window.__drive.sessions).at(-1);
    summary.expireSessions = window.__drive.sessionsCreated - sessionsBefore;
    summary.expireChecksum = checksum(session4.data);
    return summary;
  });
  assert.equal(result.multipart, 0, 'large file does not use multipart');
  assert.equal(result.method, 'POST');
  assert.equal(result.contentType, 'application/octet-stream');
  assert.deepEqual(result.meta.parents, ['cloud-folder']);
  assert.equal(result.meta.appProperties.arborSpaceId, 'a');
  assert.equal(result.received, result.total);
  assert.equal(result.got, result.expected, 'assembled bytes match');
  assert.equal(result.created.size, String(result.total));
  // First chunk partially kept (1 MiB), resume continues from there; the
  // 500 forces a status query and a retry of the same range.
  assert.match(result.ranges[0], /^bytes 0-2097151\//);
  assert.match(result.ranges[1], /^bytes 1048576-/);
  assert.ok(result.queries >= 1, 'status queried after the 500');
  assert.ok(result.ranges.some((r, i) => i > 0 && r === result.ranges[i - 1]),
    'failed range retried');
  assert.equal(result.updateMethod, 'PATCH');
  assert.equal(result.updated.id, result.created.id);
  assert.equal(result.updateMeta.trashed, false);
  assert.equal(result.updateMeta.parents, undefined);
  assert.equal(result.updateChecksum, result.updateExpected);
  assert.match(result.zeroRanges[0], /^bytes 0-2097151\//);
  assert.match(result.zeroRanges[1], /^bytes 0-2097151\//,
    '308 without Range resumes from 0');
  assert.equal(result.zeroChecksum, result.expected, 'zero-kept upload byte-identical');
  assert.equal(result.expireSessions, 2, 'expired session restarted once');
  assert.equal(result.expireChecksum, result.expected, 'restarted upload byte-identical');
});

test('Google Drive backup without a client ID says it is not set up', async t => {
  const context = await profile(t);
  // Serve backup.js with the client ID blanked out.
  const backupSource = readFileSync(join(rootDir, 'js/backup.js'), 'utf8')
    .replace(/const GOOGLE_DRIVE_CLIENT_ID = '[^']*';/, "const GOOGLE_DRIVE_CLIENT_ID = '';");
  assert.ok(backupSource.includes("const GOOGLE_DRIVE_CLIENT_ID = '';"));
  await context.route('**/js/backup.js', route =>
    route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: backupSource }));
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.waitForFunction(() => document.querySelector('#backupStatus .backup-label').textContent === 'Back up');
  await page.click('#backupStatus');
  await page.getByRole('menuitem', { name: 'Google Drive' }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('isn’t set up yet'));
  assert.equal(await page.evaluate(() => document.querySelector('script[src*="accounts.google.com"]')), null);
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).backup.drive, key), undefined);
});

test('folders organize spaces in the menu, persist, and ride along in backups', async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(k => {
    const mk = (id, name) => ({ id, name, rootId: null, oppositions: [], nodes: {} });
    localStorage.setItem(k, JSON.stringify({
      spaces: { s1: mk('s1', 'Loose space'), s2: mk('s2', 'Filed space') },
      order: ['s1', 's2'], currentId: 's1', views: {}, helpHidden: true,
      folders: [{ id: 'f1', name: 'Philosophy' }], spaceFolders: { s2: 'f1' },
    }));
  }, key);
  await page.goto(url);
  await editable(page);
  await page.click('#spacesBtn');
  const menuText = await page.locator('#menu').textContent();
  assert.ok(menuText.indexOf('Loose space') < menuText.indexOf('Philosophy'));
  assert.ok(menuText.indexOf('Philosophy') < menuText.indexOf('Filed space'));
  assert.ok(!menuText.includes('📁') && !menuText.includes('…') && !menuText.includes('Folder “'));
  assert.equal(await page.locator('#menu button.folder-head svg').count(), 1);   // tree icon, not a folder emoji
  assert.equal(await page.getByRole('menuitem', { name: /Filed space/ }).evaluate(b => b.style.paddingLeft), '26px');
  await page.keyboard.press('Escape');
  await page.click('#canvas', { position: { x: 600, y: 500 } });

  // Creating a folder stands alone: it does not file the current space.
  page.once('dialog', d => d.accept('Ethics'));
  await menu(page, '＋ New folder');
  await page.waitForFunction(k => {
    const s = JSON.parse(localStorage.getItem(k));
    return s.folders.length === 2 && !s.spaceFolders.s1;
  }, key);
  assert.ok(!(await page.locator('#menu').textContent()).includes('(empty)'));

  // Drag a space onto a folder to file it, then onto Spaces to unfile it.
  const dragSpace = (from, to) => page.evaluate(([from, to]) => {
    const items = [...document.querySelectorAll('#menu button, #menu .label')];
    const source = items.find(el => el.textContent.includes(from));
    const target = items.find(el => el.textContent.trim() === to || el.textContent.includes(to));
    const dataTransfer = new DataTransfer();
    source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, [from, to]);
  await dragSpace('Loose space', 'Ethics');
  await page.waitForFunction(k => {
    const s = JSON.parse(localStorage.getItem(k));
    return s.spaceFolders.s1 === s.folders[1].id;
  }, key);
  assert.ok(!(await page.locator('#menu').textContent()).includes('Remove this space'));
  await dragSpace('Loose space', 'Spaces');
  await page.waitForFunction(k => !JSON.parse(localStorage.getItem(k)).spaceFolders.s1, key);
  await dragSpace('Loose space', 'Ethics');
  await page.waitForFunction(k => {
    const s = JSON.parse(localStorage.getItem(k));
    return s.spaceFolders.s1 === s.folders[1].id;
  }, key);
  await page.click('#canvas', { position: { x: 600, y: 500 } });

  // Backups carry folders (version 5) and restoring does not duplicate them.
  const download = page.waitForEvent('download');
  await backupMenu(page, 'Download all spaces');
  const backup = await readDownloaded(page, readFileSync(await (await download).path()));
  assert.equal(backup.version, 5);
  assert.deepEqual(backup.folders.map(f => f.name), ['Philosophy', 'Ethics']);
  page.once('dialog', d => d.accept());
  await page.setInputFiles('#fileInput', { name: 'backup.arbor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('already here'));
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).folders.length, key), 2);

  // Clicking a folder header collapses it; the state persists across reload.
  await page.click('#spacesBtn');
  await page.locator('#menu button.folder-head', { hasText: 'Philosophy' }).click();
  assert.ok(!(await page.locator('#menu').textContent()).includes('Filed space'));
  assert.equal(await page.locator('#menu button.folder-head', { hasText: 'Philosophy' })
    .getAttribute('aria-expanded'), 'false');
  await page.reload();
  await editable(page);
  await page.click('#spacesBtn');
  assert.ok(!(await page.locator('#menu').textContent()).includes('Filed space'));
  await page.locator('#menu button.folder-head', { hasText: 'Philosophy' }).click();
  assert.ok((await page.locator('#menu').textContent()).includes('Filed space'));

  // Deleting a folder (right-click menu) unfiles its spaces without deleting them.
  page.once('dialog', d => d.accept());
  await page.locator('#menu button.folder-head', { hasText: 'Ethics' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete folder' }).click();
  await page.waitForFunction(k => {
    const s = JSON.parse(localStorage.getItem(k));
    return s.folders.length === 1 && !s.spaceFolders.s1 && s.spaces.s1;
  }, key);
  await page.reload();
  await editable(page);
  await page.click('#spacesBtn');
  assert.ok((await page.locator('#menu button.folder-head').textContent()).startsWith('Philosophy'));

  // In a read-only share preview, folder headers neither toggle nor
  // offer rename/delete.
  await page.keyboard.press('Escape');
  await page.click('#shareBtn');
  await page.waitForFunction(() => document.querySelector('#shareLink').value.includes('#s='));
  const link = await page.inputValue('#shareLink');
  await page.goto(link);
  await page.waitForSelector('body.previewing');
  await page.click('#spacesBtn');
  await page.locator('#menu button.folder-head', { hasText: 'Philosophy' }).click();
  assert.ok((await page.locator('#menu').textContent()).includes('Filed space'));
  await page.locator('#menu button.folder-head', { hasText: 'Philosophy' })
    .evaluate(b => b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  assert.ok(!(await page.locator('#menu').textContent()).includes('Rename folder'));
  assert.ok(!await page.evaluate(k => JSON.parse(localStorage.getItem(k)).collapsedFolders?.f1, key));
});

test('tidiness score and space statistics describe the layout', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  const stats = await page.evaluate(() => Arbor.spaceStats());
  assert.equal(stats.notes, 13);
  assert.equal(stats.oppositions, 1);
  assert.ok(stats.depth >= 3 && stats.words > 50);
  assert.ok(stats.score > 0 && stats.score <= 100);
  await menu(page, 'Space statistics');
  await page.waitForSelector('#statsDialog[open]');
  assert.match(await page.locator('#statsList').textContent(), /Tidiness score/);
  assert.match(await page.locator('#statsList').textContent(), /Browser storage/);
  assert.match(await page.locator('#storageNote').textContent(), /Browser storage: .* of the browser quota/);
  assert.doesNotMatch(await page.locator('#storageNote').textContent(), /5\.00 MiB/);
  await page.click('#statsClose');
  // Past 70% of the browser quota the meter warns (boards #569, #612:
  // the quota comes from navigator.storage.estimate, not localStorage).
  await page.evaluate(() => Object.defineProperty(navigator, 'storage', {
    configurable: true, value: { estimate: async () => ({ usage: 80, quota: 100 }) },
  }));
  await menu(page, 'Space statistics');
  await page.waitForSelector('#statsDialog[open]');
  assert.match(await page.locator('#storageNote').textContent(), /over 70% full/);
  assert.equal(await page.locator('#storageMeterFill.warn').count(), 1);
  await page.click('#statsClose');
  // A pre-import estimate asks first, and cancelling imports nothing.
  const beforeImport = await page.evaluate(() => Arbor.space.name);
  let estimateMessage = '';
  page.once('dialog', d => { estimateMessage = d.message(); d.dismiss(); });
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['Small body.'], 'Estimate.txt', { type: 'text/plain' }));
    dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  await page.waitForTimeout(500);
  assert.match(estimateMessage, /estimated .* more, bringing browser storage to about .* of the browser quota/);
  assert.equal(await page.evaluate(() => Arbor.space.name), beforeImport);
  // A crossed, overlapping layout scores below the same space after Tidy.
  const scores = await page.evaluate(() => {
    const nodes = Object.values(Arbor.space.nodes);
    nodes.forEach((n, i) => { n.x = (i % 2) * 40; n.y = Math.floor(i / 2) * 10; });
    return Arbor.layoutScore().score;
  });
  assert.ok(scores < stats.score, `${scores} !< ${stats.score}`);
});

test('pins, colors and tie descriptions round-trip and Tidy respects pins', async t => {
  const page = await example(t);
  const before = await page.evaluate(async () => {
    const nodes = Object.values(Arbor.space.nodes);
    const root = Arbor.space.nodes[Arbor.space.rootId];
    const child = Arbor.space.nodes[root.children[0]];
    child.pinned = true;
    child.color = 2;
    Arbor.space.tieNotes = { [root.id + '|' + child.id]: 'supports the root' };
    const link = await Arbor.SpaceCodec.toLink(Arbor.space, 'https://example.test/');
    const fromLink = await Arbor.SpaceCodec.fromLink(link);
    const file = await Arbor.SpaceCodec.readFile(new File([await Arbor.SpaceCodec.fileBytes(Arbor.space)], 'x.arbor'));
    return {
      pinnedAt: [child.x, child.y], childTitle: child.title,
      linkPinned: Object.values(fromLink.nodes).filter(n => n.pinned).length,
      linkColor: Object.values(fromLink.nodes).find(n => n.title === child.title)?.color,
      linkNote: Object.values(fromLink.tieNotes || {}),
      fileVersion: file.version,
      fileNote: Object.values(file.space.tieNotes || {}),
    };
  });
  assert.equal(before.linkPinned, 1);
  assert.equal(before.linkColor, 2);
  assert.deepEqual(before.linkNote, ['supports the root']);
  assert.equal(before.fileVersion, 7);
  assert.deepEqual(before.fileNote, ['supports the root']);
  await page.click(root);
  await page.click('#tidyBtn');
  const after = await page.evaluate(title => {
    const n = Object.values(Arbor.space.nodes).find(n => n.title === title);
    return [n.x, n.y];
  }, before.childTitle);
  assert.deepEqual(after, before.pinnedAt);
});

test('branch and opposition descriptions stay distinct and stale ones never serialize', async t => {
  const page = await example(t);
  const out = await page.evaluate(async () => {
    const root = Arbor.space.nodes[Arbor.space.rootId];
    const child = Arbor.space.nodes[root.children[0]];
    if (!Arbor.space.oppositions.some(pair => pair.includes(root.id) && pair.includes(child.id)))
      Arbor.space.oppositions.push([root.id, child.id]);
    Arbor.space.tieNotes = {
      ['b:' + root.id + '|' + child.id]: 'branch words',
      ['o:' + [root.id, child.id].sort().join('|')]: 'opposition words',
      'b:ghost|gone': 'stale marker',
    };
    const link = await Arbor.SpaceCodec.toLink(Arbor.space, 'https://example.test/');
    const fromLink = await Arbor.SpaceCodec.fromLink(link);
    const file = await Arbor.SpaceCodec.readFile(new File([await Arbor.SpaceCodec.fileBytes(Arbor.space)], 'x.arbor'));
    const titles = Object.fromEntries(Object.values(fromLink.nodes).map(n => [n.title, n.id]));
    const r2 = titles[root.title], c2 = titles[child.title];
    return {
      branch: fromLink.tieNotes['b:' + r2 + '|' + c2],
      opposition: fromLink.tieNotes['o:' + [r2, c2].sort().join('|')],
      linkText: JSON.stringify(fromLink.tieNotes),
      fileText: JSON.stringify(file.space.tieNotes),
      fileVersion: file.version,
    };
  });
  assert.equal(out.branch, 'branch words');
  assert.equal(out.opposition, 'opposition words');
  assert.ok(!out.linkText.includes('stale marker') && !out.fileText.includes('stale marker'));
  assert.equal(out.fileVersion, 7);
});

test('imported hostile IDs and timestamps normalize safely', async t => {
  const page = await example(t);
  const out = await page.evaluate(() => {
    const obj = { format: 'arbor-space', version: 4, space: { id: '__proto__', name: 'Hostile', rootId: '__proto__',
      nodes: JSON.parse('{"__proto__":{"id":"__proto__","title":"Root","text":"","parents":["toString"],"children":["a|b"],"x":1e999,"y":0,"created":1.5},'
        + '"a|b":{"id":"a|b","title":"Kid","text":"","parents":["__proto__"],"children":[],"x":10,"y":10,"created":"2020"}}'),
      oppositions: [] } };
    const space = Arbor.SpaceCodec.decode(obj);
    return { count: Object.keys(space.nodes).length, titles: Object.values(space.nodes).map(n => n.title).sort(),
             parents: Object.values(space.nodes).map(n => n.parents.length).sort() };
  });
  assert.equal(out.count, 2);
  assert.deepEqual(out.titles, ['Kid', 'Root']);
  assert.deepEqual(out.parents, [0, 1]);
});

test('importing a folder of documents makes an unconnected-notes space', async t => {
  // Minimal zip writer for .docx/.odt fixtures (deflated, like real ones).
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = buffer => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const zip = entries => {
    const locals = [], centrals = [];
    let offset = 0;
    for (const [name, text] of Object.entries(entries)) {
      const nameBytes = Buffer.from(name), raw = Buffer.from(text), packed = deflateRawSync(raw);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
      local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
      central.writeUInt32LE(crc32(raw), 16); central.writeUInt32LE(packed.length, 20);
      central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBytes.length, 28);
      central.writeUInt32LE(offset, 42);
      locals.push(local, nameBytes, packed);
      centrals.push(central, nameBytes);
      offset += local.length + nameBytes.length + packed.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(entries).length, 8);
    end.writeUInt16LE(Object.keys(entries).length, 10);
    end.writeUInt32LE(centrals.reduce((sum, part) => sum + part.length, 0), 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...centrals, end]);
  };
  const docx = zip({ 'word/document.xml':
    '<w:document xmlns:w="urn:w"><w:body>'
    + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>On virtue</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Virtue is a habit.</w:t></w:r></w:p>'
    + '<w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Practice daily</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Claim</w:t></w:r></w:p></w:tc>'
    + '<w:tc><w:p><w:r><w:t>Reply</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '</w:body></w:document>' });
  const odt = zip({ 'content.xml':
    '<office:document-content xmlns:office="urn:o" xmlns:text="urn:t"><office:body><office:text>'
    + '<text:h>On habit</text:h><text:p>Habit shapes character.</text:p>'
    + '<text:list><text:list-item><text:p>Repeat</text:p></text:list-item></text:list>'
    + '</office:text></office:body></office:document-content>' });

  const root = mkdtempSync(join(tmpdir(), 'arbor-import-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'Philosophy docs');
  mkdirSync(join(folder, 'Early'), { recursive: true });
  writeFileSync(join(folder, 'Alpha.docx'), docx);
  writeFileSync(join(folder, 'Beta.gdoc'), JSON.stringify({ url: 'https://docs.google.com/document/d/abc/edit' }));
  writeFileSync(join(folder, 'Delta.odt'), odt);
  writeFileSync(join(folder, 'Early', 'Gamma.md'), '# Gamma\n\nEarly thought.');
  writeFileSync(join(folder, 'Page.html'), '<h1>Page title</h1><p>Page body.</p><script>ignored()</script>');
  writeFileSync(join(folder, 'Zeta.rtf'), String.raw`{\rtf1\ansi{\fonttbl{\f0 Times;}}\f0 Zeta body.\par Second line.}`);
  writeFileSync(join(folder, 'Skip.pdf'), '%PDF-not-supported');

  const page = await example(t);
  await menu(page, 'Import documents');
  await page.getByRole('menuitem', { name: /Folder/ }).waitFor();
  await page.getByRole('menuitem', { name: /Files/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.setInputFiles('#docFolderInput', folder);
  await page.waitForFunction(() => Arbor.space.name === 'Philosophy docs'
    && Object.keys(Arbor.space.nodes).length === 6);
  const imported = await page.evaluate(() => ({
    notes: Object.values(Arbor.space.nodes).map(n => ({
      title: n.title, text: n.text, parents: n.parents, children: n.children, x: n.x, y: n.y,
    })).sort((a, b) => a.title.localeCompare(b.title)),
    oppositions: Arbor.space.oppositions,
    toast: document.querySelector('#toast').textContent,
  }));
  assert.deepEqual(imported.notes.map(n => n.title),
    ['Alpha', 'Beta', 'Delta', 'Early / Gamma', 'Page', 'Zeta']);
  assert.ok(imported.notes.every(n => !n.parents.length && !n.children.length), 'no connections');
  assert.deepEqual(imported.oppositions, []);
  assert.equal(new Set(imported.notes.map(n => n.x + ',' + n.y)).size, 6, 'grid positions are distinct');
  const byTitle = Object.fromEntries(imported.notes.map(n => [n.title, n.text]));
  assert.match(byTitle.Alpha, /On virtue\n\nVirtue is a habit\.\n• Practice daily\nClaim \| Reply/);
  assert.match(byTitle.Beta, /Google Doc shortcut[\s\S]*https:\/\/docs\.google\.com\/document\/d\/abc\/edit/);
  assert.match(byTitle.Delta, /On habit\n\nHabit shapes character\.\n• Repeat/);
  assert.match(byTitle['Early / Gamma'], /Early thought\./);
  assert.match(byTitle.Page, /Page title\n\nPage body\./);
  assert.doesNotMatch(byTitle.Page, /ignored/);
  assert.match(byTitle.Zeta, /Zeta body\.\nSecond line\./);
  assert.match(imported.toast, /Imported 6 notes into “Philosophy docs”, with no connections\./);
  assert.match(imported.toast, /1 \.gdoc shortcut imported as link; 1 unsupported file skipped\./);
  await page.waitForFunction(k => {
    const s = JSON.parse(localStorage.getItem(k));
    return s.spaces[s.currentId]?.name === 'Philosophy docs'
      && Object.keys(s.spaces[s.currentId].nodes).length === 6;
  }, key);

  // Dropping documents imports them too; a single one names the space.
  await editable(page);
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['Dropped body.'], 'Dropped.txt', { type: 'text/plain' }));
    dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  await page.waitForFunction(() => Arbor.space.name === 'Dropped'
    && Object.values(Arbor.space.nodes)[0]?.text === 'Dropped body.');
});

test('importing documents offers connections from their text', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arbor-connect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'Virtue ethics.md'),
    'Virtue ethics says character and habit matter. Aristotle argues flourishing '
    + 'comes from practicing virtues like courage and temperance daily.');
  writeFileSync(join(root, 'Habit.md'),
    'Habit shapes character through repetition. Virtue ethics treats habit as '
    + 'the mechanism of moral education.');
  writeFileSync(join(root, 'Cooking rice.md'),
    'Rinse rice, add water, simmer covered, rest before serving with salt.');
  const page = await example(t);
  page.on('dialog', dialog => dialog.accept());
  await page.setInputFiles('#docFilesInput',
    [join(root, 'Virtue ethics.md'), join(root, 'Habit.md'), join(root, 'Cooking rice.md')]);
  await page.waitForFunction(() => Object.keys(Arbor.space.nodes).length === 3
    && Object.values(Arbor.space.nodes).some(n => n.parents.length));
  const graph = await page.evaluate(() => Object.fromEntries(
    Object.values(Arbor.space.nodes).map(n => [n.title,
      n.parents.map(id => Arbor.space.nodes[id].title)])));
  assert.deepEqual(graph['Habit'], ['Virtue ethics']);
  assert.deepEqual(graph['Virtue ethics'], []);
  assert.deepEqual(graph['Cooking rice'], []);
  assert.match(await page.textContent('#toast'), /with 1 connection from their text/);
});

test('import auto-connect matches subfolder titles by basename', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arbor-connect-sub-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'Docs');
  mkdirSync(join(folder, 'Ethics'), { recursive: true });
  writeFileSync(join(folder, 'Ethics', 'Virtue ethics.md'),
    'Virtue ethics says character and habit matter for flourishing.');
  writeFileSync(join(folder, 'Habit.md'),
    'Habit shapes character. Virtue ethics treats habit as moral education.');
  const page = await example(t);
  page.on('dialog', dialog => dialog.accept());
  await page.setInputFiles('#docFolderInput', folder);
  await page.waitForFunction(() => Object.keys(Arbor.space.nodes).length === 2
    && Object.values(Arbor.space.nodes).some(n => n.parents.length));
  const graph = await page.evaluate(() => Object.fromEntries(
    Object.values(Arbor.space.nodes).map(n => [n.title,
      n.parents.map(id => Arbor.space.nodes[id].title)])));
  assert.deepEqual(graph['Habit'], ['Ethics / Virtue ethics']);
});

test('import auto-connect survives a long mention chain in a very large import', async t => {
  // Over 3,000 notes takes the union-find path; its find must not recurse,
  // or a chain this long overflows the stack.
  const page = await example(t);
  const links = await page.evaluate(() => suggestImportLinks(
    Array.from({ length: 20001 }, (_, i) => ({
      title: 'Note' + i,
      // The extra last note mentions only Note0, forcing a find across
      // the whole chain after it is built.
      text: i === 20000 ? 'Back to Note0.'
        : i ? 'See Note' + (i - 1) + ' for the previous step.' : 'The first step.',
    }))));
  assert.equal(links.length, 20000);
});

test('exports as Markdown, SVG and PNG', async t => {
  const page = await example(t);
  let download = page.waitForEvent('download');
  await menu(page, 'Export as');
  await page.getByRole('menuitem', { name: /Markdown/ }).click();
  let file = await download;
  assert.match(file.suggestedFilename(), /\.md$/);
  const md = readFileSync(await file.path(), 'utf8');
  assert.match(md, /^# /);
  assert.match(md, /Reliabilism.*opposes.*Virtue epistemology/);
  download = page.waitForEvent('download');
  await menu(page, 'Export as');
  await page.getByRole('menuitem', { name: /SVG/ }).click();
  file = await download;
  assert.match(file.suggestedFilename(), /\.svg$/);
  assert.match(readFileSync(await file.path(), 'utf8'), /<svg[\s\S]*<rect/);
  download = page.waitForEvent('download');
  await menu(page, 'Export as');
  await page.getByRole('menuitem', { name: /PNG/ }).click();
  file = await download;
  assert.match(file.suggestedFilename(), /\.png$/);
  assert.deepEqual([...readFileSync(await file.path()).subarray(1, 4)], [0x50, 0x4e, 0x47]);
});

test('presentation mode', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  await menu(page, 'Present');
  await page.waitForSelector('#presentBar:not([hidden])');
  assert.match(await page.locator('#presentCount').textContent(), /1 \/ 13/);
  await page.click('#presentNext');
  assert.match(await page.locator('#presentCount').textContent(), /2 \/ 13/);
  await page.keyboard.press('ArrowRight');
  assert.match(await page.locator('#presentCount').textContent(), /3 \/ 13/);
  await page.click('#presentClose');
  await page.waitForSelector('#presentBar[hidden]', { state: 'attached' });
});

test('stats separate overlaps from crowded pairs', async t => {
  const page = await example(t);
  const stats = await page.evaluate(() => {
    const nodes = Object.values(Arbor.space.nodes);
    nodes.forEach((n, i) => { n.x = i * 500; n.y = 0; });
    const radii = [...document.querySelectorAll('.node .body')].slice(0, 2).map(c => Number(c.getAttribute('r')));
    nodes[1].x = nodes[0].x + radii[0] + radii[1] + 8;   // visible gap, under clearance
    const st = Arbor.spaceStats();
    return { overlaps: st.overlaps, crowded: st.crowded };
  });
  assert.equal(stats.overlaps, 0);
  assert.ok(stats.crowded >= 1);
});

test('deep trees pack and normalize without recursion; backup restore asks first', async t => {
  const page = await example(t);
  const depth = await page.evaluate(async () => {
    const nodes = {};
    for (let i = 0; i < 3000; i++) {
      nodes['n' + i] = { id: 'n' + i, title: 'N' + i, text: '', parents: i ? ['n' + (i - 1)] : [],
                         children: i < 2999 ? ['n' + (i + 1)] : [], x: i * 10, y: 0, created: 1 };
    }
    const deep = { id: 'deep', name: 'Deep', rootId: 'n0', nodes, oppositions: [] };
    const link = await Arbor.SpaceCodec.toLink(deep, 'https://example.test/');
    const back = await Arbor.SpaceCodec.fromLink(link);
    return Object.keys(back.nodes).length;
  });
  assert.equal(depth, 3000);
  // Cancelling the restore confirmation changes nothing.
  const before = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).order.length, key);
  page.once('dialog', d => d.dismiss());
  await page.setInputFiles('#fileInput', {
    name: 'backup.arbor.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'arbor-backup', version: 3, created: 1,
      spaces: [{ id: 'x1', name: 'Other', rootId: null, nodes: {}, oppositions: [] }] })),
  });
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Restore cancelled'));
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).order.length, key), before);
});

test('protected backup downloads encrypted and restores after unlock', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  const download = page.waitForEvent('download');
  await backupMenu(page, 'Download protected backup');
  await page.waitForSelector('#protectBackupDialog[open]');
  assert.equal(await page.getAttribute('#backupPassword', 'type'), 'password');
  await page.fill('#backupPassword', 'correct horse battery');
  await page.fill('#backupPassword2', 'correct horse battery');
  await page.click('#confirmProtectBackup');
  const file = await download;
  assert.equal(file.suggestedFilename(), 'Protected backup.arbor');
  const buffer = readFileSync(await file.path());
  assert.equal(String.fromCharCode(buffer[5]), 'P');
  assert.ok(!buffer.includes('knowledge'));
  const recipient = await profile(t);
  const copy = await recipient.newPage();
  await copy.goto(url);
  await editable(copy);
  copy.on('dialog', d => d.accept());
  await copy.setInputFiles('#fileInput', { name: 'Protected backup.arbor', mimeType: 'application/octet-stream', buffer });
  await copy.waitForSelector('#unlockDialog[open]');
  await copy.fill('#unlockPassword', 'correct horse battery');
  await copy.click('#unlockBtn');
  await copy.waitForFunction(() => document.querySelector('#toast').textContent.includes('Restored'));
});

test('files save as compact binary, keep full fidelity, and old JSON files still open', async t => {
  const page = await example(t);
  const before = await page.evaluate(() => Arbor.SpaceCodec.encode(Arbor.space));
  const jsonSize = JSON.stringify(before, null, 1).length;
  await page.click('#shareBtn');
  await page.waitForFunction(() => document.querySelector('#shareLink').value.includes('#s='));
  const download = page.waitForEvent('download');
  await page.click('#downloadBtn');
  const file = await download;
  assert.match(file.suggestedFilename(), /\.arbor$/);
  const buffer = readFileSync(await file.path());
  assert.equal(buffer.subarray(0, 5).toString(), 'ARBOR');
  assert.equal(String.fromCharCode(buffer[5]), 'S');
  assert.ok(buffer.length < jsonSize / 2, `binary ${buffer.length} vs JSON ${jsonSize}`);
  const roundTripped = await readDownloaded(page, buffer);
  assert.deepEqual(roundTripped, before);   // IDs, timestamps, exact positions, opposition

  // A legacy pretty-printed JSON space file still opens as a preview.
  const recipient = await profile(t);
  const copy = await recipient.newPage();
  await copy.goto(url);
  await editable(copy);
  await copy.setInputFiles('#fileInput', {
    name: 'legacy.arbor.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(before, null, 1)),
  });
  await copy.waitForSelector('body.previewing');
  assert.equal(await copy.evaluate(() => Arbor.space.oppositions.length), 1);

  // Backup downloads are binary too.
  const backupDownload = page.waitForEvent('download');
  await page.click('#shareClose');
  await backupMenu(page, 'Download all spaces');
  const backupBuffer = readFileSync(await (await backupDownload).path());
  assert.equal(String.fromCharCode(backupBuffer[5]), 'B');
  assert.equal((await readDownloaded(page, backupBuffer)).spaces[0].id, before.space.id);
});

test('Tidy keeps the starting root in place through an indirect opposition', async t => {
  const pairs = [['a', 'c'], ['b', 'c']];
  const page = await layoutExample(t, [
    ['a', [], 250, 300], ['b', [], 294, 300], ['c', [], 450, 300],
  ], pairs, dragView);
  const initial = await readGraph(page);
  await page.click('.node[data-id="b"] .body');
  await page.click('#tidyBtn');
  const after = await readGraph(page);
  assert.deepEqual(after.a, initial.a);
  assert.ok(Math.hypot(after.a.x - after.b.x, after.a.y - after.b.y) >= 80);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), pairs);
  await page.click('#tidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

// Check the actual rendered lines, with endpoints trimmed at the bubbles.
async function crossingCount(page) {
  return page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const segments = [...document.querySelectorAll('.edge line.vis')].map(line => [
      { x: line.x1.baseVal.value, y: line.y1.baseVal.value },
      { x: line.x2.baseVal.value, y: line.y2.baseVal.value },
    ]);
    const side = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    let count = 0;
    for (const [i, [a, b]] of segments.entries()) for (const [c, d] of segments.slice(0, i)) {
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) count++;
    }
    return count;
  });
}

function assertLayoutOnly(before, after) {
  for (const a of Object.values(after)) {
    assert.deepEqual(a, { ...before[a.id], x: a.x, y: a.y });
    for (const b of Object.values(after)) {
      if (a.id < b.id) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 79.99, a.id + ' / ' + b.id);
    }
  }
}

test('Auto tidy uncrosses shared branches, moving notes freely, without changing links', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', [], 340, 0], ['c', ['b'], 340, -108],
    ['d', ['b', 'c'], 436, -54], ['e', ['a', 'd'], 218, -27],
  ]);
  const before = await readGraph(page);
  assert.equal(await crossingCount(page), 1);
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  assert.equal(await crossingCount(page), 0);
  assertLayoutOnly(before, after);
  assert.deepEqual(after.a, before.a);   // only the starting root stays put
  await page.click('#undoBtn');
  assert.deepEqual(await readGraph(page), before);
  await page.click('#redoBtn');
  assert.deepEqual(await readGraph(page), after);
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Auto tidy lays siblings out in stored order, ignoring current positions', async t => {
  // Stored order b, c, d, but they currently sit in the reverse angular order.
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', ['a'], -94, 54], ['c', ['a'], 94, 54], ['d', ['a'], 0, -108],
  ]);
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  const angle = id => Math.atan2(after[id].y - after.a.y, after[id].x - after.a.x);
  // Canonical fan from the top: b, then c, then d, evenly spaced.
  assert.ok(Math.abs(angle('b') + Math.PI / 2) < 1e-6);
  assert.ok(Math.abs(angle('c') - Math.PI / 6) < 1e-6);
  assert.ok(Math.abs(angle('d') - 5 * Math.PI / 6) < 1e-6);
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Auto tidy returns a dragged branch to its canonical slot', async t => {
  const page = await layoutExample(t, [
    ['a', [], 400, 400], ['b', ['a'], 400, 292], ['c', ['a'], 494, 454], ['d', ['a'], 306, 454],
  ], [], dragView);
  await page.click('#autoTidyBtn');
  const initial = await readGraph(page);
  await dragNote(page, 'b', 220, 160);
  assert.deepEqual(await readGraph(page), initial);
  // Scrambling with Auto tidy off, then toggling it on, settles identically.
  await page.click('#autoTidyBtn');
  await dragNote(page, 'c', -180, -220);
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), initial);
});

test('Auto tidy counts crossing oppositions on a dark phone and stays stable after reload', async t => {
  const pairs = [['c', 'd'], ['a', 'e']];
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', [], 340, 0], ['c', ['b'], 170, -54],
    ['d', ['a'], 0, -108], ['e', ['d', 'c'], 167, -164],
  ], pairs, { x: 65, y: 400, k: 0.75 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#themeBtn');
  const before = await readGraph(page);
  assert.equal(await crossingCount(page), 1);
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  assert.equal(await crossingCount(page), 0);
  assertLayoutOnly(before, after);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), pairs);
  await page.click('#autoTidyBtn');
  await page.reload();
  await editable(page);
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('manual Tidy can clear a crossing with a fixed tree without moving that tree', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', ['a'], 0, -108], ['c', [], -205, -75], ['d', ['c'], 205, -75],
  ]);
  const before = await readGraph(page);
  assert.equal(await crossingCount(page), 1);
  await page.click(root);
  await page.click('#tidyBtn');
  const after = await readGraph(page);
  assert.equal(await crossingCount(page), 0);
  assertLayoutOnly(before, after);
  for (const id of ['a', 'c', 'd']) assert.deepEqual(after[id], before[id]);
  await page.click('#tidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Tidy keeps a fully linked pentagon regular when crossings remain', async t => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const page = await layoutExample(t, ids.map((id, i) => [id, ids.slice(0, i), 120 * i, 0]));
  await page.click('#autoTidyBtn');
  const after = await readGraph(page);
  assert.equal(await crossingCount(page), 5);
  for (const [i, id] of ids.entries()) {
    const a = after[id], b = after[ids[(i + 1) % ids.length]];
    assert.ok(Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - 108) < 1e-5);
  }
  await page.click('#autoTidyBtn');
  await page.click('#autoTidyBtn');
  assert.deepEqual(await readGraph(page), after);
});

test('Tidy preserves a triangle and divides the remaining arc evenly', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', ['a'], 0, -120], ['c', ['a'], 90, -80],
    ['d', ['a'], 120, 0], ['e', ['a'], 0, 120], ['f', ['a'], -120, 0],
  ], [['b', 'c']]);
  const read = () => page.evaluate(() => Arbor.space.nodes);
  const initial = await read();
  await page.click(root);
  await page.click('#tidyBtn');
  const nodes = await read();
  assert.deepEqual(nodes.a, initial.a);
  const angles = nodes.a.children.map(k => Math.atan2(nodes[k].y, nodes[k].x) * 180 / Math.PI)
    .sort((a, b) => a - b);
  const gaps = angles.map((v, i) => Math.round((angles[i + 1] ?? angles[0] + 360) - v));
  assert.deepEqual(gaps.sort((a, b) => a - b), [60, 75, 75, 75, 75]);
  await page.click('#undoBtn');
  assert.deepEqual(await read(), initial);
  await page.click('#redoBtn');
  await page.click('#tidyBtn');
  assert.deepEqual(await read(), nodes);
  assert.deepEqual(await page.evaluate(() => Arbor.space.oppositions), [['b', 'c']]);
});

test('Auto tidy clears a crowded shared branch once across two roots', async t => {
  const page = await layoutExample(t, [
    ['a', [], -150, 0], ['b', [], 150, 0], ['c', ['a', 'b'], 0, 30],
    ['d', ['c'], 0, 160], ['e', ['c'], 80, 110], ['f', ['c'], -80, 110],
    ['g', ['d'], 0, 290], ['h', ['a'], -80, -100], ['i', ['b'], 80, -100],
    ['j', [], 0, 115],
  ]);
  const read = () => page.evaluate(() => Arbor.space.nodes);
  const initial = await read();
  const cycle = async () => {
    await page.click('#autoTidyBtn');
    await page.click('#autoTidyBtn');
  };
  await cycle();
  const nodes = await read();
  assert.deepEqual(nodes.a, initial.a);   // starting root anchors; other roots line up beside it
  assert.deepEqual(nodes.j, initial.j);   // unconnected notes are not Auto tidy's to move
  const radii = await page.locator('.node').evaluateAll(all => Object.fromEntries(
    all.map(el => [el.dataset.id, Number(el.querySelector('.body').getAttribute('r'))])));
  for (const a of Object.values(nodes)) {
    assert.deepEqual(a.parents, initial[a.id].parents);
    assert.deepEqual(a.children, initial[a.id].children);
    for (const b of Object.values(nodes)) {
      if (a.id >= b.id || a.id === 'j' || b.id === 'j') continue;
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - radii[a.id] - radii[b.id];
      assert.ok(gap >= 15.99, a.id + ' too close to ' + b.id);
    }
  }
  await cycle();
  assert.deepEqual(await read(), nodes);
  await page.reload();
  await editable(page);
  await cycle();
  assert.deepEqual(await read(), nodes);
});

test('manual Tidy steers a whole branch around an unrelated note', async t => {
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', ['a'], 120, 0], ['c', ['b'], 240, 0], ['d', [], 0, -216],
  ]);
  await page.click(root);
  await page.click('#tidyBtn');
  const nodes = await page.evaluate(() => Arbor.space.nodes);
  const { a, b, c, d } = nodes;
  assert.deepEqual([a.x, a.y, d.x, d.y], [0, 0, 0, -216]);
  assert.ok(Math.hypot(c.x - d.x, c.y - d.y) >= 79.99);
  assert.ok(Math.abs(b.x * c.y - b.y * c.x) < 1e-6, 'branch stays straight');
  await page.click('#tidyBtn');
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes), nodes);
});

async function searchExample(t) {
  const context = await profile(t);
  const page = await context.newPage();
  await page.goto(url + 'fixture');
  await page.evaluate(k => {
    const note = (id, title, text, x) => ({ id, title, text, parents: [], children: [], created: 1, x, y: 0 });
    const a = { id: 'a', name: 'Ideas', rootId: 'one', nodes: {
      one: note('one', 'What is evidence?', 'first draft', 0),
      two: note('two', 'Doubt', 'One [A+B] <em>evidence</em> 🌿', 180),
      three: note('three', 'Inquiry', 'Another thought', -180),
    } };
    const b = { id: 'b', name: 'Logic', rootId: 'one', nodes: {
      one: note('one', 'Proof', 'Private evidence', 0),
    } };
    localStorage.setItem(k, JSON.stringify({ spaces: { a, b }, order: ['b', 'a'], currentId: 'a', helpHidden: true }));
  }, key);
  await page.goto(url);
  await editable(page);
  return page;
}

test('tapping a phone space name expands it in place, saves once and restores the toolbar', async t => {
  const context = await profile(t, { hasTouch: true, isMobile: true, viewport: { width: 320, height: 700 } });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.tap('#loadExample');
  await page.waitForSelector(root);
  const name = page.locator('#spaceName');
  const original = await name.inputValue();
  const view = await page.getAttribute('#world', 'transform');
  const nodes = await readGraph(page);
  const compact = await name.boundingBox();
  await name.tap();
  const wide = await name.boundingBox();
  const done = await page.locator('#renameDone').boundingBox();
  assert.ok(wide.width > compact.width + 90 && wide.y === compact.y);
  assert.ok(wide.x >= 0 && wide.x + wide.width <= done.x && done.x + done.width <= 320);
  const title = 'Questions about knowledge, truth and belief 🌿';
  await name.fill(title);
  await page.keyboard.press('End');
  await page.keyboard.type(' II');
  await page.tap('#renameDone');
  assert.ok(await page.isHidden('#renameDone'));
  assert.ok(await page.isVisible('#spacesBtn'));
  assert.deepEqual(await name.boundingBox(), compact);
  assert.equal(await page.getAttribute('#world', 'transform'), view);
  assert.deepEqual(await readGraph(page), nodes);
  await page.tap('#undoBtn');
  assert.equal(await name.inputValue(), original);
  await page.tap('#redoBtn');
  assert.equal(await name.inputValue(), title + ' II');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id].name === Arbor.space.name, key);
  await page.reload();
  await editable(page);
  assert.equal(await name.inputValue(), title + ' II');
});

test('phone rename dismisses without planting a note and keeps an open sheet in place', async t => {
  const context = await profile(t, { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.tap('#spaceName');
  await page.fill('#spaceName', '   ');
  await page.touchscreen.tap(35, 185);
  assert.ok(await page.isHidden('#renameDone'));
  assert.equal(await page.inputValue('#spaceName'), 'Untitled space');
  assert.deepEqual(await readGraph(page), {});
  await page.touchscreen.tap(35, 185);
  await page.fill('#noteTitle', 'First note');
  await page.tap('#spaceName');
  await page.fill('#spaceName', 'Another name');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#renameDone'));
  assert.ok(await page.isVisible('body.panel-open #noteTitle'));
  assert.equal(await page.inputValue('#spaceName'), 'Another name');
  await page.tap('#spaceName');
  await page.keyboard.press('Tab');
  assert.ok(await page.isVisible('#renameDone:focus'));
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#renameDone'));
  await page.tap('#spaceName');
  await page.keyboard.press('Enter');
  assert.ok(await page.isVisible('#shareBtn'));
  assert.ok(await page.isVisible('body.panel-open #noteTitle'));
});

test('rename follows the phone breakpoint and stays compact in a read-only preview', async t => {
  const page = await searchExample(t);
  await page.setViewportSize({ width: 761, height: 720 });
  await page.focus('#spaceName');
  assert.ok(await page.isHidden('#renameDone'));
  assert.ok(await page.isVisible('#shareBtn'));
  await page.setViewportSize({ width: 760, height: 720 });
  assert.ok(await page.isVisible('#renameDone'));
  await page.fill('#spaceName', 'New title');
  await page.click('#renameDone');
  await menu(page, /Logic/);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'Logic');
  await menu(page, /New title/);
  await editable(page);
  assert.equal(await page.inputValue('#spaceName'), 'New title');
  await menu(page, /New space/);
  await editable(page);
  assert.ok(await page.isVisible('#renameDone'));
  await page.fill('#spaceName', 'Fresh start');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => Arbor.space.name), 'Fresh start');
  const link = await page.evaluate(() => Arbor.SpaceCodec.toLink(Arbor.space, location.origin + '/'));
  await page.goto(link);
  await page.waitForSelector('body.previewing');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.focus('#spaceName');
  assert.ok(await page.locator('#spaceName').evaluate(el => el.readOnly));
  assert.ok(await page.isHidden('#renameDone'));
  assert.ok(await page.isVisible('#spacesBtn'));
});

test('search highlights titles and text, handles literal queries and opens results by keyboard', async t => {
  const page = await searchExample(t);
  const view = await page.getAttribute('#world', 'transform');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('EVIDENCE');
  assert.equal(await page.textContent('#searchStatus'), '3 matches');
  assert.equal(await page.locator('.node.match').count(), 2);
  assert.equal(await page.locator('#searchResults em').count(), 0);
  assert.equal(await page.locator('#searchResults mark').count(), 3);
  assert.equal(await page.locator('.current-match').getAttribute('data-id'), 'one');
  assert.ok(await page.locator('.node:not(.match)').evaluate(el => Number(getComputedStyle(el).opacity) < 1));
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('.current-match').getAttribute('data-id'), 'two');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#noteTitle'), 'Doubt');
  assert.equal(await page.getAttribute('#world', 'transform'), view);
  assert.equal(await page.locator('.node.match').count(), 0);
  await page.click('#searchBtn');
  await page.fill('#searchInput', '[A+B]');
  assert.equal(await page.textContent('#searchStatus'), '1 match');
  await page.fill('#searchInput', 'no such thought');
  assert.equal(await page.textContent('#searchStatus'), 'No matches');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('#searchPanel'));
  assert.ok(await page.isVisible('#noteText'));
  await page.fill('#noteText', 'Latest evidence');
  await page.keyboard.press('Control+k');
  await page.fill('#searchInput', 'evidence');
  await page.selectOption('#searchScope', 'current');
  assert.equal(await page.textContent('#searchStatus'), '2 matches');
  await page.selectOption('#searchScope', 'all');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => Arbor.space.id === 'b');
  await editable(page);
  assert.equal(await page.inputValue('#noteTitle'), 'Proof');
  const data = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  assert.equal(data.spaces.a.nodes.two.text, 'Latest evidence');
});

test('search excludes private notes in a preview and fits on a narrow phone', async t => {
  const page = await searchExample(t);
  await page.click('#themeBtn');
  const link = await page.evaluate(() => Arbor.SpaceCodec.toLink(Arbor.space, location.origin + '/'));
  await page.goto(link);
  await page.waitForSelector('body.previewing');
  await page.setViewportSize({ width: 320, height: 690 });
  await page.click('#searchBtn');
  await page.fill('#searchInput', 'private');
  assert.ok(await page.isHidden('#searchScope'));
  assert.equal(await page.textContent('#searchStatus'), 'No matches');
  await page.fill('#searchInput', '🌿');
  for (const selector of ['#topbar', '#searchPanel', '#shareBtn']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320, selector);
  }
  await page.locator('#searchResults [role="option"]').click();
  assert.equal(await page.inputValue('#noteTitle'), 'Doubt');
  assert.ok(await page.locator('#noteText').evaluate(el => el.readOnly));
});

test('search respects editing locks and refreshes results after another tab edits', async t => {
  const first = await searchExample(t);
  const second = await first.context().newPage();
  await second.goto(url);
  await second.waitForSelector('body.watching #takeOver:enabled');
  await second.click('#searchBtn');
  await second.fill('#searchInput', 'pending phrase');
  assert.equal(await second.textContent('#searchStatus'), 'No matches');
  await first.click(root);
  await first.fill('#noteText', 'Pending phrase');
  await second.waitForSelector('#searchResults [role="option"]');
  await second.fill('#searchInput', 'evidence');
  await second.keyboard.press('ArrowDown');
  await first.fill('#noteText', 'Pending phrase with evidence');
  await second.waitForFunction(() => document.querySelector('#searchStatus').textContent === '3 matches' &&
    document.querySelector('#result-0 .result-text')?.textContent.includes('with evidence'));
  assert.equal(await second.locator('.current-match').getAttribute('data-id'), 'two');
  await second.fill('#searchInput', 'pending phrase');
  await second.locator('#searchResults [role="option"]').click();
  assert.equal(await second.inputValue('#noteText'), 'Pending phrase with evidence');
  assert.ok(await second.locator('#noteText').evaluate(el => el.readOnly));
  await second.click('#searchBtn');
  await second.fill('#searchInput', 'Proof');
  await second.keyboard.press('Enter');
  await second.waitForFunction(() => Arbor.space.id === 'b');
  await editable(second);
  await first.click('#searchBtn');
  await first.fill('#searchInput', 'Private evidence');
  await first.keyboard.press('Enter');
  await first.waitForSelector('body.watching #takeOver:enabled');
  assert.equal(await first.inputValue('#noteTitle'), 'Proof');
  assert.ok(await first.locator('#noteText').evaluate(el => el.readOnly));
});

test('a failed outgoing save keeps the draft open during cross-space search', async t => {
  const page = await searchExample(t);
  await page.click(root);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, k) {
      if (k === 'store') throw new DOMException('Test quota', 'QuotaExceededError');
      return put.call(this, value, k);
    };
  });
  await page.fill('#noteText', 'Unsaved idea');
  await page.keyboard.press('Control+k');
  await page.fill('#searchInput', 'Proof');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#saveWarning:visible');
  assert.equal(await page.inputValue('#spaceName'), 'Ideas');
  assert.equal(await page.inputValue('#noteText'), 'Unsaved idea');
  assert.ok(await page.isVisible('#noteText'));
});

function focusExample(t) {
  return layoutExample(t, [
    ['a', [], 0, -120], ['b', ['a'], 0, 0], ['c', ['a'], -160, -120],
    ['d', ['b', 'c'], -40, 140], ['e', ['d'], -40, 270], ['f', [], 140, 0],
    ['g', [], 260, 140], ['h', [], 180, -130], ['i', ['a'], -300, -100],
    ['island', [], -400, 190],
  ], [['b', 'f'], ['f', 'g'], ['h', 'b'], ['h', 'f']]);
}

test('Focus follows shortest links or a whole branch without changing the graph', async t => {
  const page = await focusExample(t);
  const original = await page.evaluate(() => Arbor.space);
  const camera = await page.getAttribute('#world', 'transform');
  const focused = () => page.locator('.node:not(.outside-focus)').evaluateAll(all => all.map(n => n.dataset.id).sort());
  await page.click('.node[data-id="b"] .body');
  await page.click('#focusBtn');
  assert.deepEqual(await focused(), ['a', 'b', 'd', 'f', 'h']);
  assert.equal(await page.textContent('#focusCount'), '5 of 10');
  assert.ok(await page.locator('.node[data-id="c"]').evaluate(n => Number(getComputedStyle(n).opacity) < 1));
  assert.equal(await page.locator('.edge.opposition:not(.outside-focus)').count(), 3);
  await page.selectOption('#focusRange', '2');
  assert.deepEqual(await focused(), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  await page.selectOption('#focusRange', 'branch');
  assert.deepEqual(await focused(), ['a', 'b', 'd', 'e', 'f', 'h']);
  await page.check('#focusHide');
  assert.equal(await page.locator('.node:visible').count(), 6);
  assert.equal(await page.locator('.edge.outside-focus:visible').count(), 0);
  await page.click('#branches ul:not(.opposed) li');
  assert.equal(await page.inputValue('#noteTitle'), 'd');
  assert.deepEqual(await focused(), ['a', 'b', 'c', 'd', 'e']);
  await page.click('#focusBtn');
  assert.equal(await page.locator('.node:visible').count(), 10);
  assert.equal(await page.getAttribute('#world', 'transform'), camera);
  assert.deepEqual(await page.evaluate(() => Arbor.space), original);
  assert.ok(await page.isDisabled('#undoBtn'));
});

test('Focus protects hidden ties, yields to search and clears when closing the note', async t => {
  const page = await focusExample(t);
  await page.click('.node[data-id="b"] .body');
  const edge = page.locator('.edge[data-p="a"][data-c="c"] .vis');
  const box = await edge.boundingBox();
  await page.click('#focusBtn');
  await page.check('#focusHide');
  assert.ok(await edge.isHidden());
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y - 30);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x, box.y + 30);
  await page.mouse.up({ button: 'middle' });
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.c.parents), ['a']);
  await page.keyboard.press('Control+k');
  await page.fill('#searchInput', 'island');
  assert.equal(await page.locator('.node.match:visible').count(), 1);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.node[data-id="island"]').isHidden());
  await page.keyboard.press('Control+k');
  await page.fill('#searchInput', 'island');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#noteTitle'), 'island');
  assert.equal(await page.locator('.node:visible').count(), 1);
  await page.click('#fitBtn');
  assert.equal(await page.textContent('#zoomLabel'), '140%');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.node.outside-focus').count(), 0);
  await page.click('#fitBtn');
  assert.equal(await page.locator('.node:visible').count(), 10);
  await page.click('.node[data-id="island"] .body');
  assert.equal(await page.getAttribute('#focusBtn', 'aria-pressed'), 'false');
});

test('Focus works in a read-only preview at phone width', async t => {
  const page = await focusExample(t);
  await page.click('#themeBtn');
  const link = await page.evaluate(() => Arbor.SpaceCodec.toLink(Arbor.space, location.origin + '/'));
  await page.goto(link);
  await page.waitForSelector('body.previewing');
  await page.click(root);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.click('#focusBtn');
  await page.selectOption('#focusRange', 'branch');
  await page.check('#focusHide');
  assert.equal(await page.locator('.node:not(.outside-focus)').count(), 6);
  assert.ok(await page.locator('#noteText').evaluate(el => el.readOnly));
  for (const id of ['focusBtn', 'focusRange', 'focusHide', 'focusCount']) {
    const box = await page.locator('#' + id).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320, id);
  }
  assert.ok((await page.locator('#noteTitle').boundingBox()).height >= 30);
  await page.click('#fitBtn');
  assert.equal(await page.locator('.node:visible').count(), 6);
  const banner = await page.locator('#previewBar').boundingBox();
  const controls = await page.locator('#viewbar').boundingBox();
  for (const bubble of await page.locator('.node:visible .body').all()) {
    const box = await bubble.boundingBox();
    assert.ok(box.y >= banner.y + banner.height && box.y + box.height <= controls.y);
  }
  await page.click('#closePreviewBtn');
  await editable(page);
  assert.equal(await page.locator('.node.outside-focus').count(), 0);
  await page.click('#fitBtn');
  assert.equal(await page.locator('.node:visible').count(), 10);
});

function branchExample(t) {
  return layoutExample(t, [
    ['a', [], 0, -180], ['b', ['a'], -100, -50], ['c', ['a'], 90, -50],
    ['d', ['b', 'c'], 0, 80], ['e', ['d'], 0, 200],
    ['f', ['b'], -190, 80], ['g', ['f'], -190, 200], ['h', [], 180, 150],
  ], [['f', 'h']]);
}

test('collapse counts shared descendants once and respects other expanded paths', async t => {
  const page = await branchExample(t);
  const bubble = id => page.locator('.node[data-id="' + id + '"] .body');
  const badge = id => page.locator('.node[data-id="' + id + '"] .branch-count text');
  const visible = () => page.locator('.node:visible').evaluateAll(all => all.map(n => n.dataset.id).sort().join(''));
  const camera = await page.getAttribute('#world', 'transform');
  await bubble('b').click();
  await page.click('#collapseBtn');
  assert.equal(await badge('b').textContent(), '+2');
  assert.equal(await visible(), 'abcdeh');
  assert.ok(await page.isHidden('.edge[data-p="b"][data-c="d"]'));
  assert.ok(await page.isVisible('.edge[data-p="c"][data-c="d"]'));
  assert.ok(await page.isHidden('.edge.opposition'));
  await page.click('#panelClose');
  await bubble('c').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Collapse branches' }).click();
  assert.equal(await visible(), 'abch');
  assert.equal(await badge('b').textContent(), '+4');
  assert.equal(await badge('c').textContent(), '+2');
  await page.click('#undoBtn');
  assert.equal(await visible(), 'abcdeh');
  await page.click('#redoBtn');
  assert.equal(await visible(), 'abch');
  await bubble('a').click();
  await page.click('#collapseBtn');
  assert.equal(await badge('a').textContent(), '+6');
  assert.equal(await visible(), 'ah');
  assert.equal(await page.getAttribute('#world', 'transform'), camera);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces.s.nodes.a.collapsed, key);
  await page.reload();
  await editable(page);
  assert.equal(await visible(), 'ah');
  await page.click('.node.root .branch-count');
  assert.equal(await visible(), 'abch');
  await page.click('.node[data-id="b"] .branch-count');
  assert.equal(await visible(), 'abcdefgh');
  assert.equal(await badge('c').textContent(), '+0');
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.d.parents), ['b', 'c']);
});

test('right-click and long-press note menus delete, copy, focus and keep right-drag connecting', async t => {
  const page = await layoutExample(t, [
    ['a', [], 240, 240], ['b', ['a'], 480, 240], ['d', ['b'], 720, 240], ['c', [], 480, 480],
  ], [], dragView);
  const bubble = id => page.locator('.node[data-id="' + id + '"] .body');
  const centre = async id => {
    const box = await bubble(id).boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const menuTexts = () => page.locator('#menu button').allTextContents();

  // The menu carries Delete and the other existing note actions.
  await bubble('b').click({ button: 'right' });
  await page.waitForSelector('#menu.open');
  const texts = (await menuTexts()).join('\n');
  for (const action of ['Open', 'Focus', 'Collapse branches', 'New branch from here',
    'Oppose another note', 'Copy', 'Duplicate', 'Tidy', 'Pin note in place',
    'Note color', 'Detach from parent', 'Delete note'])
    assert.ok(texts.includes(action), 'note menu is missing ' + action + ':\n' + texts);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#menu').classList.contains('open'));

  // A right-click that drifts a little on the same bubble still opens it.
  const [dx, dy] = await centre('d');
  await page.mouse.move(dx, dy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(dx + 12, dy + 6, { steps: 3 });
  await page.mouse.up({ button: 'right' });
  await page.waitForSelector('#menu.open');
  await page.mouse.click(20, 20);   // outside click dismisses
  await page.waitForFunction(() => !document.querySelector('#menu').classList.contains('open'));

  // Copy from the menu, then paste at the pointer.
  await bubble('c').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Copy/ }).click();
  await page.waitForFunction(() => !document.querySelector('#menu').classList.contains('open'));
  await page.mouse.move(900, 480);
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => Object.keys(Arbor.space.nodes).length === 5);
  await page.click('#undoBtn');
  await page.waitForFunction(() => Object.keys(Arbor.space.nodes).length === 4);

  // Focus from the menu opens the note with focus tools on.
  await bubble('a').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Focus', exact: true }).click();
  await page.waitForSelector('#focusTools:visible');
  assert.equal(await page.textContent('#focusCount'), '2 of 4');   // a + its direct branch b
  await page.click('#panelClose');

  // Right-drag still connects: the dragged note becomes the child.
  const [cx, cy] = await centre('c'), [ax, ay] = await centre('a');
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(ax, ay, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(() => Arbor.space.nodes.c.parents.join() === 'a');
  assert.ok(await page.locator('#menu:not(.open)').count());

  // Touch long-press opens the same menu without opening the note.
  const [bx, by] = await centre('b');
  await page.evaluate(([x, y]) => {
    const target = document.querySelector('.node[data-id="b"] .body');
    const init = { bubbles: true, cancelable: true, pointerId: 41, pointerType: 'touch',
      isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent('pointerdown', init));
    window.__longPressUp = () => target.dispatchEvent(new PointerEvent('pointerup',
      { ...init, buttons: 0 }));
  }, [bx, by]);
  await page.waitForSelector('#menu.open', { timeout: 3000 });
  await page.evaluate(() => window.__longPressUp());
  assert.ok(await page.locator('#menu.open').count(), 'menu stays after long-press release');
  assert.ok(!(await page.evaluate(() => document.body.classList.contains('panel-open'))));

  // Delete from that menu: branches move up, undo restores.
  await page.getByRole('menuitem', { name: /Delete note/ }).click();
  await page.waitForFunction(() => !Arbor.space.nodes.b && Arbor.space.nodes.d.parents.join() === 'a');
  await page.click('#undoBtn');
  await page.waitForFunction(() => Arbor.space.nodes.b && Arbor.space.nodes.d.parents.join() === 'b');
});

test('hidden notes remain searchable and hidden connections cannot be cut', async t => {
  const page = await branchExample(t);
  const line = page.locator('.edge[data-p="f"][data-c="g"] .vis');
  const box = await line.boundingBox();
  await page.click(root);
  await page.click('#collapseBtn');
  await page.mouse.move(box.x - 35, box.y + box.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(box.x + 35, box.y + box.height / 2);
  await page.mouse.up({ button: 'middle' });
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.g.parents), ['f']);
  await page.click('#focusBtn');
  assert.equal(await page.textContent('#focusCount'), '1 of 8');
  await page.keyboard.press('Control+k');
  await page.fill('#searchInput', 'g');
  assert.equal(await page.locator('.node.match:visible').count(), 1);
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#noteTitle'), 'g');
  assert.ok(await page.isVisible('.node[data-id="g"]'));
  await page.click('#panelClose');
  assert.ok(await page.isHidden('.node[data-id="g"]'));
  assert.ok(await page.evaluate(() => Arbor.space.nodes.a.collapsed));
  await page.click(root);
  await page.click('#addBranch');
  await page.fill('#noteTitle', 'New child');
  assert.ok(await page.isVisible('.node.selected'));
  assert.equal(await page.evaluate(() => Arbor.space.nodes.a.collapsed), undefined);
});

test('files and links preserve folds across previews, saved copies and reloads', async t => {
  const sender = await branchExample(t);
  const pack = page => page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space));
  assert.equal((await pack(sender)).v, 5);
  await sender.click(root);
  await sender.click('#collapseBtn');
  const source = await pack(sender);
  assert.equal(source.v, 6);
  await sender.click('#shareBtn');
  await sender.waitForFunction(() => document.querySelector('#shareLink').value.includes('#s='));
  assert.match(await sender.textContent('#shareSettings'), /hidden notes/);
  const link = await sender.inputValue('#shareLink');
  const download = sender.waitForEvent('download');
  await sender.click('#downloadBtn');
  const file = readFileSync(await (await download).path());
  assert.equal((await readDownloaded(sender, file)).space.nodes.a.collapsed, true);
  for (const type of ['file', 'link']) {
    const context = await profile(t);
    const page = await context.newPage();
    if (type === 'file') {
      await page.goto(url);
      await editable(page);
      await page.setInputFiles('#fileInput', { name: 'fold.arbor.json', mimeType: 'application/json', buffer: file });
    } else await page.goto(link);
    await page.waitForSelector('body.previewing');
    await enableAdvanced(page);   // fresh recipient: folds render expanded while Advanced is off
    assert.equal(await page.locator('.node:visible').count(), 2);
    assert.deepEqual(await pack(page), source);
    await page.click('.node.root .branch-count');
    assert.equal(await page.locator('.node:visible').count(), 8);
    assert.deepEqual(await pack(page), source);
    await page.click('#saveCopyBtn');
    await editable(page);
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces[Arbor.space.id]?.name === 'Layout', key);
    await page.reload();
    await editable(page);
    assert.equal(await page.locator('.node:visible').count(), 2);
    assert.deepEqual(await pack(page), source);
  }
});

test('nested collapses survive uncompressed links and restoring a backup', async t => {
  const page = await branchExample(t);
  await page.click('.node[data-id="b"] .body');
  await page.click('#collapseBtn');
  await page.click(root);
  await page.click('#collapseBtn');
  const packed = await page.evaluate(async () => {
    window.CompressionStream = undefined;
    const codec = Arbor.SpaceCodec;
    const link = await codec.toLink(Arbor.space, '');
    return [link.startsWith('#s=b'), codec.pack(await codec.fromLink(link)), codec.pack(Arbor.space)];
  });
  assert.ok(packed[0]);
  assert.deepEqual(packed[1], packed[2]);
  const download = page.waitForEvent('download');
  await backupMenu(page, 'Download all spaces');
  const backup = readFileSync(await (await download).path());
  assert.equal((await readDownloaded(page, backup)).version, 4);
  const recipient = await profile(t);
  const copy = await recipient.newPage();
  await copy.goto(url);
  await editable(copy);
  copy.once('dialog', d => d.accept());
  await copy.setInputFiles('#fileInput', { name: 'backup.arbor.json', mimeType: 'application/json', buffer: backup });
  await copy.waitForFunction(k => JSON.parse(localStorage.getItem(k)).spaces.s, key);
  await menu(copy, 'Layout');
  await editable(copy);
  await enableAdvanced(copy);
  assert.equal(await copy.locator('.node:visible').count(), 2);
  await copy.click('.node.root .branch-count');
  assert.equal(await copy.locator('.node:visible').count(), 6);
  assert.ok(await copy.isVisible('.node[data-id="b"] .branch-count'));
});

const passphrase = '  oak 🌿 maple willow  ';
async function protect(page) {
  await page.click('#shareBtn');
  await page.check('#protectShare');
  assert.equal(await page.inputValue('#shareLink'), '');
  assert.ok(await page.isDisabled('#downloadBtn'));
  await page.fill('#sharePassword', passphrase);
  await page.fill('#confirmPassword', passphrase);
  await page.press('#confirmPassword', 'Enter');
  await page.waitForSelector('#downloadBtn:enabled');
  return page.inputValue('#shareLink');
}

test('password protection round-trips links and files with settings and hidden branches', async t => {
  const sender = await branchExample(t);
  await sender.click('#themeBtn');
  await sender.click('#autoTidyBtn');
  await sender.fill('#spaceName', 'Private inquiry 🌿');
  await sender.click(root);
  await sender.click('#collapseBtn');
  const pack = page => page.evaluate(() => Arbor.SpaceCodec.pack(Arbor.space));
  const source = await pack(sender);
  const link = await protect(sender);
  assert.ok(link.startsWith(url + '#s=e'));
  assert.equal(await sender.inputValue('#sharePassword'), '');
  assert.equal(await sender.inputValue('#confirmPassword'), '');
  const download = sender.waitForEvent('download');
  await sender.click('#downloadBtn');
  const file = await download;
  assert.equal(file.suggestedFilename(), 'Protected.arbor');
  const buffer = readFileSync(await file.path());
  assert.equal(buffer.subarray(0, 5).toString(), 'ARBOR');
  assert.equal(String.fromCharCode(buffer[5]), 'P');   // protected binary file
  assert.notEqual(buffer.subarray(8, 40).toString('base64url'), link.split('#s=e')[1].slice(0, 32));
  for (const value of [link, buffer.toString(), await sender.evaluate(() => JSON.stringify(localStorage))]) {
    assert.ok(!value.includes(passphrase));
  }
  assert.ok(!buffer.includes('Private inquiry'));
  await sender.click('#shareClose');
  assert.notEqual(await protect(sender), link);
  for (const type of ['link', 'file']) {
    const recipient = await profile(t);
    const page = await recipient.newPage();
    if (type === 'link') await page.goto(link);
    else {
      await page.goto(url);
      await editable(page);
      await page.setInputFiles('#fileInput', { name: 'test.arbor.json', mimeType: 'application/json', buffer });
    }
    await page.waitForSelector('#unlockDialog[open]');
    assert.equal(await page.getAttribute('#unlockPassword', 'type'), 'password');
    await page.fill('#unlockPassword', passphrase.trim());
    await page.click('#unlockBtn');
    await page.getByText('Incorrect password', { exact: false }).waitFor();
    assert.equal(await page.inputValue('#unlockPassword'), '');
    assert.ok(!await page.isVisible('body.previewing'));
    assert.ok(!await page.evaluate(() => JSON.stringify(localStorage).includes('Private inquiry')));
    await page.fill('#unlockPassword', passphrase);
    await page.press('#unlockPassword', 'Enter');
    await page.waitForSelector('body.previewing');
    assert.deepEqual(await pack(page), source);
    assert.ok(!await page.evaluate(() => JSON.stringify(localStorage).includes('Private inquiry')));
    await enableAdvanced(page);   // fresh recipient: protected re-share is Advanced-gated
    await page.click('#shareBtn');
    assert.ok(await page.isChecked('#protectShare'));
    assert.equal(await page.inputValue('#shareLink'), '');
    await page.click('#shareClose');
    await page.click('#saveCopyBtn');
    await editable(page);
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.spaces[Arbor.space.id]?.name === 'Private inquiry 🌿', key);
    assert.deepEqual(await pack(page), source);
    assert.ok(!await page.evaluate(p => JSON.stringify(localStorage).includes(p), passphrase));
  }
});

test('tampered encrypted links and cancelled unlocks leave local notes editable', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  const original = await page.evaluate(() => Arbor.space.id);
  const link = await protect(page);
  const bytes = Buffer.from(link.split('#s=e')[1], 'base64url');
  bytes[bytes.length - 1] ^= 1;
  await page.goto(url + '#s=e' + bytes.toString('base64url'));
  await page.fill('#unlockPassword', passphrase);
  await page.click('#unlockBtn');
  await page.getByText('Incorrect password', { exact: false }).waitFor();
  await page.click('#cancelUnlock');
  await page.waitForURL(url);
  await page.goto(link);
  await page.reload();
  await page.waitForSelector('#unlockDialog[open]');
  await page.keyboard.press('Escape');
  await page.waitForURL(url);
  await editable(page);
  assert.equal(await page.evaluate(() => Arbor.space.id), original);
  await page.click(root);
  await page.fill('#noteTitle', 'Still editable');
  await page.waitForFunction(() => Arbor.space.nodes[Arbor.space.rootId].title === 'Still editable');
});

test('password validation and missing Web Crypto never fall back to plain sharing', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  await page.click('#themeBtn');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.click('#shareBtn');
  await page.waitForSelector('#copyLinkBtn:enabled');
  const ordinary = await page.inputValue('#shareLink');
  assert.ok(ordinary.startsWith(url + '#s='));
  await page.check('#protectShare');
  await page.fill('#sharePassword', 'short');
  await page.fill('#confirmPassword', 'other');
  await page.click('#encryptBtn');
  assert.match(await page.textContent('#protectStatus'), /match/);
  await page.evaluate(() => Object.defineProperty(crypto, 'subtle', { value: undefined }));
  await page.fill('#confirmPassword', 'short');
  await page.click('#encryptBtn');
  await page.getByText('Could not encrypt', { exact: false }).waitFor();
  assert.equal(await page.inputValue('#shareLink'), '');
  assert.ok(await page.isDisabled('#copyLinkBtn'));
  assert.ok(await page.isDisabled('#downloadBtn'));
  assert.ok(await page.locator('#shareDialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.uncheck('#protectShare');
  await page.waitForSelector('#copyLinkBtn:enabled');
  assert.equal(await page.inputValue('#shareLink'), ordinary);
});

test('protected files remain available when the space exceeds link limits', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  await page.evaluate(() => {
    const nodes = Arbor.space.nodes;
    for (let i = 0; i < 5001; i++) {
      const id = 'extra' + i;
      nodes[id] = { id, title: id, text: '', x: 0, y: 0, parents: [], children: [] };
    }
  });
  assert.equal(await protect(page), '');
  assert.match(await page.textContent('#shareMeta'), /too large/);
  assert.ok(await page.isDisabled('#copyLinkBtn'));
  const download = page.waitForEvent('download');
  await page.click('#downloadBtn');
  const file = readFileSync(await (await download).path());
  assert.equal(String.fromCharCode(file[5]), 'P');
});

test('closing Share cancels pending encryption and uncompressed protected links still open', async t => {
  const page = await example(t);
  await enableAdvanced(page);
  await page.evaluate(() => {
    window.CompressionStream = undefined;
    const original = crypto.subtle.encrypt.bind(crypto.subtle);
    crypto.subtle.encrypt = async (...args) => {
      const result = await original(...args);
      await new Promise(resolve => { window.finishEncryption = resolve; });
      delete crypto.subtle.encrypt;
      return result;
    };
  });
  await page.click('#shareBtn');
  await page.check('#protectShare');
  await page.fill('#sharePassword', passphrase);
  await page.fill('#confirmPassword', passphrase);
  await page.click('#encryptBtn');
  await page.waitForFunction(() => window.finishEncryption);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#shareBackdrop', { state: 'hidden' });
  await page.evaluate(() => window.finishEncryption());
  assert.equal(await page.inputValue('#sharePassword'), '');
  assert.equal(await page.inputValue('#shareLink'), '');
  const link = await protect(page);
  await page.click('#shareClose');
  await page.goto(link);
  await page.fill('#unlockPassword', passphrase);
  await page.click('#unlockBtn');
  await page.waitForSelector('body.previewing');
  assert.equal(await page.inputValue('#spaceName'), 'First space');
});

test('Drive sync replaces unwritable files and keeps syncing writable spaces', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(async ({ cloud, manifest }) => {
    for (const s of cloud) await window.__cloudSpace(s);
    window.__setManifest(manifest);
  }, { cloud: [spaces.a, spaces.b], manifest: driveManifest(['a', 'b']) });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  const before = await page.evaluate(() => ({
    aMd5: window.__drive.files['cloud-a'].md5Checksum,
    bMd5: window.__drive.files['cloud-b'].md5Checksum,
  }));

  // Alpha's file and the manifest become unwritable (read-only share /
  // another owner); Beta's file stays writable.
  await page.evaluate(() => {
    window.__unwritable = new Set(['cloud-a', 'cloud-manifest']);
    window.__quota = false;
    const inner = window.fetch.bind(window);
    const denied = reason => new Response(JSON.stringify(
      { error: { message: 'denied', errors: [{ reason }] } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname, id = path.split('/').pop();
      if (window.__quota && path.startsWith('/upload/'))
        return denied('storageQuotaExceeded');
      if ((options.method || 'GET') === 'PATCH' && window.__unwritable.has(id))
        return denied('insufficientFilePermissions');
      return inner(url, options);
    };
  });

  // Editing Alpha replaces its unwritable file instead of failing sync;
  // the old file is untouched and remembered as declined.
  await page.click(root);
  await page.fill('#noteText', 'Alpha edited');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up' &&
    Object.values(window.__drive.files).some(f =>
      f.appProperties?.arborSpaceId === 'a' && f.id !== 'cloud-a'));
  let saved = await storedStore(page);
  const replacement = await page.evaluate(() => Object.values(window.__drive.files)
    .find(f => f.appProperties?.arborSpaceId === 'a' && f.id !== 'cloud-a').id);
  assert.equal(saved.backup.drive.files.a.id, replacement);
  assert.ok(saved.backup.drive.declined['cloud-a']);
  assert.equal(await page.evaluate(() => window.__drive.files['cloud-a'].md5Checksum),
    before.aMd5);
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open),
    false);

  // The writable space still syncs to its existing file, no prompt.
  await menu(page, /Beta/);
  await page.click(root);
  await page.fill('#noteText', 'Beta edited');
  await page.waitForFunction(md5 => window.__drive.files['cloud-b'].md5Checksum !== md5 &&
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up',
    before.bMd5);
  assert.equal(await page.evaluate(() => document.querySelector('#driveConflictDialog').open),
    false);

  // A folder change needs a manifest write: the unwritable manifest is
  // replaced by a fresh one, which becomes the recorded authority.
  page.once('dialog', d => d.accept('Ethics'));
  await menu(page, '＋ New folder');
  await page.waitForFunction(k =>
    JSON.parse(localStorage.getItem(k)).backup.drive.manifestId !== 'cloud-manifest', key);
  saved = await storedStore(page);
  const manifest = await page.evaluate(id => JSON.parse(new TextDecoder().decode(
    new Uint8Array(window.__drive.files[id].bodyBytes))), saved.backup.drive.manifestId);
  assert.deepEqual(manifest.folders.map(f => f.name), ['Ethics']);
  assert.deepEqual(manifest.active, ['a', 'b']);

  // Quota exhaustion fails the backup visibly, commits no manifest, and
  // loses no local notes; clearing it resumes sync.
  const manifestId = saved.backup.drive.manifestId;
  await page.evaluate(() => { window.__quota = true; });
  await page.fill('#noteText', 'Beta edited under quota');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backup failed');
  saved = await storedStore(page);
  assert.equal(saved.backup.drive.manifestId, manifestId);
  assert.equal(saved.spaces.b.nodes.root.text, 'Beta edited under quota');
  await page.evaluate(() => { window.__quota = false; });
  await page.fill('#noteText', 'Beta edited after quota');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
});

test('Drive download-403 file is replaced, unwritable tag reported once, read-only folder named', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(async ({ cloud, manifest }) => {
    for (const s of cloud) await window.__cloudSpace(s);
    window.__setManifest(manifest);
    // Older duplicate of Beta, read-only: its backup role tag must be
    // skipped and reported once, never blocking sync.
    // Older duplicate of Alpha: replacement must target the unreadable
    // primary, not reuse (and overwrite) this declined duplicate.
    window.__drive.files['cloud-a-dup'] = { ...window.__drive.files['cloud-a'],
      id: 'cloud-a-dup', modifiedTime: '2026-12-18T00:04:00Z' };
    window.__drive.files['cloud-b-dup'] = { ...window.__drive.files['cloud-b'],
      id: 'cloud-b-dup', modifiedTime: '2026-12-18T00:05:00Z',
      capabilities: { canEdit: false } };
    window.__download403 = true;
    window.__folderReadOnly = false;
    const inner = window.fetch.bind(window);
    const denied = () => new Response(JSON.stringify({ error: {
      message: 'denied', errors: [{ reason: 'insufficientFilePermissions' }] } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url), method = options.method || 'GET';
      // Alpha's cloud file cannot be downloaded (403) but reports
      // canEdit: Arbor must replace it, not PATCH over unread content.
      if (window.__download403 && method === 'GET' &&
          parsed.pathname === '/drive/v3/files/cloud-a') return denied();
      if (window.__folderReadOnly && parsed.pathname.startsWith('/upload/') &&
          (method === 'POST' || parsed.pathname.endsWith('/' + window.__alphaFile)))
        return denied();
      return inner(url, options);
    };
  }, { cloud: [spaces.a, spaces.b], manifest: driveManifest(['a', 'b']) });
  const alphaMd5 = await page.evaluate(() => window.__drive.files['cloud-a'].md5Checksum);

  await backupMenu(page, 'Google Drive');
  await waitDriveDialog(page);
  await page.click('#driveConflictCloud');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  let saved = await storedStore(page);
  assert.notEqual(saved.backup.drive.files.a.id, 'cloud-a');
  assert.ok(saved.backup.drive.declined['cloud-a']);
  assert.deepEqual(saved.backup.drive.unwritable, ['cloud-b-dup']);
  assert.equal(await page.evaluate(() => window.__drive.files['cloud-a'].md5Checksum),
    alphaMd5);
  assert.equal(await page.evaluate(() => window.__drive.calls.some(c =>
    c.method === 'PATCH' && c.url.includes('/upload/') &&
    (c.url.includes('cloud-a?') || c.url.includes('cloud-a-dup')))),
    false);
  assert.match(await page.textContent('#toast'), /1 unwritable file .* left unchanged/);
  const manifestId = saved.backup.drive.manifestId;

  // Next sync stays quiet about the same unwritable duplicate.
  await page.evaluate(async id => {
    window.__download403 = false;
    document.querySelector('#toast').textContent = '';
    const local = JSON.parse(localStorage.getItem('arbor.store.v1')).spaces.a;
    window.__drive.files[id].bodyBytes = [...await Arbor.SpaceCodec.fileBytes(
      { ...local, settings: { theme: 'light', autoTidy: false } })];
  }, saved.backup.drive.files.a.id);
  await menu(page, /Beta/);
  await page.click(root);
  await page.fill('#noteText', 'Beta edited');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up' &&
    window.__drive.files['cloud-b'].md5Checksum !== undefined &&
    JSON.parse(localStorage.getItem('arbor.store.v1')).spaces.b.nodes.root.text ===
      'Beta edited');
  assert.doesNotMatch(await page.textContent('#toast'), /unwritable/);

  // Alpha's file turns unwritable and the folder rejects new files too:
  // the error names the read-only folder, local notes and the manifest
  // commit point are preserved.
  saved = await storedStore(page);
  await page.evaluate(id => {
    window.__alphaFile = id;
    window.__folderReadOnly = true;
  }, saved.backup.drive.files.a.id);
  await menu(page, /Alpha/);
  await page.click(root);
  await page.fill('#noteText', 'Alpha edited in read-only folder');
  await page.waitForFunction(() =>
    document.querySelector('#toast').textContent
      .includes('Arbor folder in Google Drive is read-only for this account'));
  saved = await storedStore(page);
  assert.equal(saved.spaces.a.nodes.root.text, 'Alpha edited in read-only folder');
  assert.equal(saved.backup.drive.manifestId, manifestId);
});

test('Drive connect skips a read-only tagged folder and a writable-folder 403 is not called read-only', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  // The only tagged Arbor folder is a read-only share this account
  // cannot add files to. Connecting with no configured folder must not
  // loop back onto it (the old selection ignored capabilities): Arbor
  // creates a fresh folder and backs up there, leaving it untouched.
  await page.evaluate(() => {
    Object.assign(window.__drive.files['cloud-folder'], {
      ownedByMe: false, isAppAuthorized: true,
      capabilities: { canAddChildren: false, canEdit: false } });
  });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  let saved = await storedStore(page);
  assert.notEqual(saved.backup.drive.folderId, 'cloud-folder');
  const folderId = saved.backup.drive.folderId;
  assert.equal(await page.evaluate(id => Object.values(window.__drive.files)
    .filter(f => f.parents?.includes(id)).length, folderId), 3);
  assert.equal(await page.evaluate(() => Object.values(window.__drive.files)
    .filter(f => f.parents?.includes('cloud-folder')).length), 0);
  const manifestId = saved.backup.drive.manifestId;

  // Now the fresh, writable folder's creates 403 with
  // appNotAuthorizedToFile while the folder itself reports
  // canAddChildren: the error must surface Drive's actual reason and
  // must not falsely call the folder read-only. Alpha's existing file
  // also 403s so the write goes through the create path.
  await page.evaluate(id => {
    window.__folderId = id;
    const inner = window.fetch.bind(window);
    const denied = reason => new Response(JSON.stringify({ error: {
      message: 'The user has not granted the app access to the file.',
      errors: [{ reason }] } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url), method = options.method || 'GET';
      if (method === 'GET' && parsed.pathname === '/drive/v3/files/' + window.__folderId)
        return new Response(JSON.stringify({ id: window.__folderId, ownedByMe: true,
          isAppAuthorized: true,
          capabilities: { canAddChildren: true, canEdit: true } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (parsed.pathname.startsWith('/upload/') && method === 'POST')
        return denied('appNotAuthorizedToFile');
      if (parsed.pathname.startsWith('/upload/') && method === 'PATCH')
        return denied('insufficientFilePermissions');
      return inner(url, options);
    };
  }, folderId);
  await page.click(root);
  await page.fill('#noteText', 'Alpha edited under app-not-authorized');
  await page.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('appNotAuthorizedToFile'));
  const toast = await page.textContent('#toast');
  assert.match(toast, /can accept new files/);
  assert.doesNotMatch(toast, /read-only for this account/);
  saved = await storedStore(page);
  assert.equal(saved.spaces.a.nodes.root.text, 'Alpha edited under app-not-authorized');
  assert.equal(saved.backup.drive.folderId, folderId);
  assert.equal(saved.backup.drive.manifestId, manifestId);
});

test('Drive 403 creating a file in a fresh app-created folder surfaces the real reason', async t => {
  const spaces = { a: driveSpace('a', 'Alpha') };
  const page = await driveSyncPage(t, { spaces, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(() => {
    // No pre-existing Arbor folder: Arbor creates a fresh one (the owner
    // retest scenario). The created folder reports full capabilities, yet
    // the first file creation 403s; the toast must carry Drive's actual
    // reason/message instead of only a generic read-only claim, so the
    // false positive is diagnosable. Local notes must stay unchanged.
    delete window.__drive.files['cloud-folder'];
    const inner = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url), method = options.method || 'GET';
      if (method === 'POST' && parsed.pathname.startsWith('/upload/'))
        return new Response(JSON.stringify({ error: {
          message: 'The user does not have sufficient permissions for this file.',
          errors: [{ reason: 'insufficientFilePermissions' }] } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } });
      const response = await inner(url, options);
      if (method === 'POST' && parsed.pathname === '/drive/v3/files') {
        const folder = Object.values(window.__drive.files)
          .find(f => f.mimeType === 'application/vnd.google-apps.folder');
        if (folder) Object.assign(folder, { ownedByMe: true, isAppAuthorized: true,
          capabilities: { canEdit: true, canAddChildren: true } });
      }
      return response;
    };
  });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('insufficientFilePermissions'));
  const toast = await page.textContent('#toast');
  assert.match(toast, /Drive said 403 insufficientFilePermissions: The user does not have sufficient permissions/);
  const saved = await storedStore(page);
  assert.equal(saved.spaces.a.nodes.root.title, 'Alpha');
  const folder = await page.evaluate(() => Object.values(window.__drive.files)
    .find(f => f.mimeType === 'application/vnd.google-apps.folder'));
  assert.equal(folder.capabilities.canAddChildren, true);
  assert.equal(folder.isAppAuthorized, true);
});

test('Drive create/update payloads use only writable fields (no trashed on create)', async t => {
  const spaces = { a: driveSpace('a', 'Alpha') };
  const page = await driveSyncPage(t, { spaces, order: ['a'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(() => {
    // Fresh folder + strict Drive field validation: real Drive 403s
    // fieldNotWritable when a create body carries `trashed` (writable
    // only on update/untrash) or any other non-writable field. The
    // permissive mock below accepted it, hiding the owner failure.
    delete window.__drive.files['cloud-folder'];
    window.__payloads = [];
    const inner = window.fetch.bind(window);
    const allow = {
      'POST /drive/v3/files': ['name', 'mimeType', 'appProperties'],
      'POST /upload': ['name', 'parents', 'mimeType', 'appProperties'],
      'PATCH /upload': ['name', 'trashed', 'appProperties'],
      'PATCH /drive/v3/files': ['appProperties'],
    };
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url), method = options.method || 'GET';
      const kind = parsed.pathname.startsWith('/upload/') ? method + ' /upload'
        : method + ' /drive/v3/files';
      if (allow[kind] && options.body) {
        const text = await new Blob([options.body]).text();
        const meta = kind.endsWith('/upload')
          ? JSON.parse(text.split('\r\n\r\n')[1].split('\r\n--')[0])
          : JSON.parse(text);
        window.__payloads.push({ kind, keys: Object.keys(meta).sort(), meta });
        if (Object.keys(meta).some(k => !allow[kind].includes(k)))
          return new Response(JSON.stringify({ error: {
            message: 'The resource body includes fields which are not directly writable.',
            errors: [{ reason: 'fieldNotWritable' }] } }),
            { status: 403, headers: { 'Content-Type': 'application/json' } });
      }
      return inner(url, options);
    };
  });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  // An edit exercises the update (PATCH) payloads too.
  await page.click(root);
  await page.fill('#noteText', 'Alpha edited');
  await page.waitForFunction(() =>
    window.__payloads.some(p => p.kind === 'PATCH /upload') &&
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up');
  const payloads = await page.evaluate(() => window.__payloads);
  const byKind = kind => payloads.filter(p => p.kind === kind);
  assert.deepEqual(byKind('POST /drive/v3/files').map(p => p.keys),
    [['appProperties', 'mimeType', 'name']]);
  // Space file + manifest creates: exact writable allowlist, no trashed.
  assert.equal(byKind('POST /upload').length, 2);
  for (const p of byKind('POST /upload')) {
    assert.deepEqual(p.keys, ['appProperties', 'mimeType', 'name', 'parents']);
    assert.equal(p.meta.parents.length, 1);
  }
  assert.ok(byKind('PATCH /upload').length >= 1);
  for (const p of byKind('PATCH /upload')) {
    assert.deepEqual(p.keys, ['appProperties', 'name', 'trashed']);
    assert.equal(p.meta.trashed, false);
  }
  const saved = await storedStore(page);
  assert.equal(saved.spaces.a.nodes.root.text, 'Alpha edited');
  assert.ok(saved.backup.drive.folderId);
  assert.ok(saved.backup.drive.manifestId);
});

test('Drive role-tag and manifest-update payloads are exact; fieldNotWritable is not unwritable', async t => {
  const spaces = { a: driveSpace('a', 'Alpha'), b: driveSpace('b', 'Beta') };
  const page = await driveSyncPage(t, { spaces, order: ['a', 'b'], currentId: 'a',
    views: {}, helpHidden: true, backup: {} });
  await page.evaluate(async ({ cloud, manifest }) => {
    for (const s of cloud) await window.__cloudSpace(s);
    window.__setManifest(manifest);
    // Beta's tag disagrees with the manifest, so connecting must PATCH
    // only its appProperties, preserving unrelated existing keys.
    Object.assign(window.__drive.files['cloud-b'].appProperties,
      { arborRole: 'backup', custom: 'keep-me' });
    window.__payloads = [];
    window.__failFieldNotWritable = false;
    const inner = window.fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url), method = options.method || 'GET';
      if (window.__failFieldNotWritable && method === 'PATCH' &&
          parsed.pathname === '/upload/drive/v3/files/cloud-a')
        return new Response(JSON.stringify({ error: {
          message: 'The resource body includes fields not directly writable (test).',
          errors: [{ reason: 'fieldNotWritable' }] } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } });
      if ((method === 'POST' || method === 'PATCH') && options.body) {
        const text = await new Blob([options.body]).text();
        const meta = parsed.pathname.startsWith('/upload/')
          ? JSON.parse(text.split('\r\n\r\n')[1].split('\r\n--')[0])
          : JSON.parse(text);
        window.__payloads.push({ method, path: parsed.pathname, meta });
      }
      return inner(url, options);
    };
  }, { cloud: [spaces.a, spaces.b], manifest: driveManifest(['a', 'b']) });
  await backupMenu(page, 'Google Drive');
  await page.waitForFunction(() =>
    document.querySelector('#backupStatus .backup-label').textContent === 'Backed up' &&
    window.__payloads.some(p => p.path === '/drive/v3/files/cloud-b'));
  let payloads = await page.evaluate(() => window.__payloads);
  assert.deepEqual(payloads.filter(p => p.path === '/drive/v3/files/cloud-b')
    .map(p => [p.method, p.meta]),
    [['PATCH', { appProperties: { arborBackupFile: '1', arborSpaceId: 'b',
      arborRole: 'active', custom: 'keep-me' } }]]);

  // A folder change rewrites the manifest in place: exact update payload.
  page.once('dialog', d => d.accept('Ethics'));
  await menu(page, '＋ New folder');
  await page.waitForFunction(() => window.__getManifest().folders.length === 1 &&
    window.__payloads.some(p => p.path === '/upload/drive/v3/files/cloud-manifest'));
  payloads = await page.evaluate(() => window.__payloads);
  assert.deepEqual(payloads.filter(p => p.path === '/upload/drive/v3/files/cloud-manifest')
    .map(p => [p.method, p.meta]),
    [['PATCH', { name: 'Arbor sync.json', trashed: false,
      appProperties: { arborSyncManifest: '1' } }]]);

  // fieldNotWritable is a payload bug, not an unwritable file: the failed
  // update must surface as-is, never spawn a replacement file or mark the
  // old one declined/unwritable.
  const createsBefore = payloads.filter(p => p.method === 'POST').length;
  await page.evaluate(() => { window.__failFieldNotWritable = true; });
  await page.click(root);
  await page.fill('#noteText', 'Alpha edited');
  await page.waitForFunction(() =>
    document.querySelector('#toast').textContent.includes('not directly writable (test)'));
  payloads = await page.evaluate(() => window.__payloads);
  assert.equal(payloads.filter(p => p.method === 'POST').length, createsBefore);
  const saved = await storedStore(page);
  assert.equal(saved.spaces.a.nodes.root.text, 'Alpha edited');
  assert.equal(saved.backup.drive.files.a.id, 'cloud-a');
  assert.equal(saved.backup.drive.declined, undefined);
  assert.equal(saved.backup.drive.unwritable, undefined);
});

test('left-clicking a connection opens the same menu as right-clicking it', async t => {
  const page = await layoutExample(t, [
    ['a', [], 240, 240], ['b', ['a'], 480, 240],
  ], [], dragView);
  const menuTexts = () => page.locator('#menu button').allTextContents();
  // Midpoint of the a-b line, clear of both bubbles.
  await page.mouse.click(360, 240);
  await page.waitForSelector('#menu.open');
  const left = await menuTexts();
  assert.ok(left.some(x => x.includes('Describe this connection')), left.join('\\n'));
  assert.ok(left.some(x => x.includes('Remove connection')), left.join('\\n'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#menu').classList.contains('open'));

  // Right-click still opens the identical menu.
  await page.mouse.click(360, 240, { button: 'right' });
  await page.waitForSelector('#menu.open');
  assert.deepEqual(await menuTexts(), left);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#menu').classList.contains('open'));

  // Dragging from the line still pans instead of opening the menu.
  const before = await page.getAttribute('#world', 'transform');
  await page.mouse.move(360, 240);
  await page.mouse.down();
  await page.mouse.move(420, 240, { steps: 4 });
  await page.mouse.up();
  assert.ok(await page.locator('#menu:not(.open)').count());
  assert.notEqual(await page.getAttribute('#world', 'transform'), before);

  // Left-clicking a bubble still opens its note.
  await page.click('.node[data-id="b"] .body');
  await page.waitForSelector('body.panel-open');
  assert.equal(await page.inputValue('#noteTitle'), 'b');
});

test('first visit shows the feature showcase once; dismiss persists, controls replay, returning users are not interrupted', async t => {
  const context = await profile(t, { tutorial: true });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.waitForSelector('#tutorialDialog[open]');
  assert.match(await page.textContent('#tutorialCount'), /1 of 9/);
  assert.match(await page.textContent('#tutorialTitle'), /Notes are bubbles/);
  // Back is disabled on the first step; Next walks, Back returns.
  assert.equal(await page.isDisabled('#tutorialBack'), true);
  await page.click('#tutorialNext');
  assert.match(await page.textContent('#tutorialTitle'), /Branch and connect/);
  await page.click('#tutorialBack');
  assert.match(await page.textContent('#tutorialTitle'), /Notes are bubbles/);
  // Showcase, not text walls: every step has an animated demo scene,
  // a cue chip, a progress dot, one feature exactly once, a caption
  // of at most 140 characters, and no philosophy wording. Walking it
  // (buttons, arrow keys, dots) writes no notes/store data.
  const storeBefore = await page.evaluate(k => localStorage.getItem(k), key);
  const seen = [];
  for (let i = 0; i < 9; i++) {
    seen.push(await page.evaluate(() => ({
      feature: document.querySelector('#tutorialStage').dataset.feature,
      demo: !!document.querySelector('#tutorialStage svg'),
      cue: document.querySelector('#tutorialCue').textContent,
      text: document.querySelector('#tutorialText').textContent,
      dots: document.querySelectorAll('#tutorialDots .tutorial-dot').length,
      current: document.querySelectorAll('#tutorialDots .tutorial-dot.current').length,
    })));
    if (i < 8) await page.keyboard.press('ArrowRight');
  }
  assert.deepEqual(seen.map(x => x.feature),
    ['create', 'branch-connect', 'oppose', 'tidy',
     'spaces-import', 'search', 'export', 'share', 'backup']);
  for (const step of seen) {
    assert.equal(step.demo, true);
    assert.ok(step.cue.length > 0 && step.cue.length <= 40, step.cue);
    assert.ok(step.text.length <= 140, step.feature + ': ' + step.text.length);
    assert.doesNotMatch(step.text, /philosoph/i);
    // Non-advanced features only: no collapse/focus/present/password/
    // Recently Deleted showcase (board #345).
    assert.doesNotMatch(step.text + ' ' + step.cue, /collapse|focus|present|password|recently deleted|advanced/i);
    assert.equal(step.dots, 9);
    assert.equal(step.current, 1);
  }
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), storeBefore);
  // ArrowLeft and a progress dot navigate too; return to the end.
  await page.keyboard.press('ArrowLeft');
  assert.match(await page.textContent('#tutorialCount'), /8 of 9/);
  await page.click('#tutorialDots .tutorial-dot[data-step="8"]');
  assert.match(await page.textContent('#tutorialCount'), /9 of 9/);
  assert.equal(await page.textContent('#tutorialNext'), 'Done');
  assert.equal(await page.isVisible('#tutorialSkip'), false);
  await page.click('#tutorialNext');
  assert.equal(await page.evaluate(() => document.querySelector('#tutorialDialog').open), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('arbor.tutorial.v1')), '1');
  // Dismissal persists across reloads, and local notes were untouched.
  await page.reload();
  await editable(page);
  assert.equal(await page.evaluate(() => document.querySelector('#tutorialDialog').open), false);
  // Controls start closed on load; Tutorial replay lives inside them,
  // not in the spaces menu. Skip dismisses it again.
  assert.equal(await page.isVisible('#help'), false);
  assert.equal(await page.isVisible('#helpToggle'), true);
  await page.click('#spacesBtn');
  assert.equal(await page.getByRole('menuitem', { name: 'Tutorial' }).count(), 0);
  await page.click('#spacesBtn');
  await page.click('#helpToggle');
  assert.equal(await page.isVisible('#help'), true);
  await page.click('#tutorialBtn');
  await page.waitForSelector('#tutorialDialog[open]');
  await page.click('#tutorialSkip');
  assert.equal(await page.evaluate(() => document.querySelector('#tutorialDialog').open), false);

  // A returning browser (saved store, no tutorial record) is never
  // interrupted; it is marked seen instead.
  const returning = await profile(t, { tutorial: true });
  const old = await returning.newPage();
  await old.goto(url + 'fixture');
  await old.evaluate(k => {
    const s = { id: 's', name: 'Old space', rootId: null, nodes: {}, oppositions: [], tieNotes: {} };
    localStorage.setItem(k, JSON.stringify({ spaces: { s }, currentId: 's', order: ['s'], views: {}, helpHidden: true }));
  }, key);
  await old.goto(url);
  await editable(old);
  assert.equal(await old.evaluate(() => document.querySelector('#tutorialDialog').open), false);
  assert.equal(await old.evaluate(() => localStorage.getItem('arbor.tutorial.v1')), '1');
});

test('startup connect prompt yields to the oppose prompt while opposing', async t => {
  const context = await profile(t, { backupPrompt: true });
  const page = await context.newPage();
  await page.goto(url);
  await editable(page);
  await page.waitForFunction(() => !document.querySelector('#connectPrompt').hidden);
  assert.equal(await page.locator('#connectPrompt').isVisible(), true);
  await page.click('#loadExample');
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.spaces[Arbor.space.id]?.rootId, key);
  await page.click(root);
  await page.click('#opposeBtn');
  await page.waitForFunction(() => document.body.classList.contains('opposing'));
  assert.equal(await page.locator('#opposePrompt').isVisible(), true);
  assert.equal(await page.locator('#connectPrompt').isVisible(), false);
  await page.click('#cancelOppose');
  assert.equal(await page.locator('#connectPrompt').isVisible(), true);
});

test('advanced mode gates eight features without deleting their data', async t => {
  // Fresh profile: off by default, gated menu entries absent.
  const fresh = await example(t);
  await fresh.click('#spacesBtn');
  for (const name of ['Recently Deleted', 'Space statistics', 'Present'])
    assert.equal(await fresh.getByRole('menuitem', { name }).count(), 0, name);
  assert.match(await fresh.getByRole('menuitem', { name: /Advanced mode/ }).textContent(), /off/);
  await fresh.keyboard.press('Escape');
  await fresh.click(root);
  assert.equal(await fresh.isVisible('#focusBtn'), false);

  // A saved store predating the setting defaults on (current behavior).
  const page = await layoutExample(t, [
    ['a', [], 0, 0], ['b', ['a'], -200, 150], ['c', ['a'], 200, 150], ['d', ['b'], -200, 300],
  ], [], { x: 400, y: 200, k: 1 });
  const bubble = id => page.locator('.node[data-id="' + id + '"] .body');
  await bubble('b').click();
  await page.click('#collapseBtn');
  assert.equal(await page.isVisible('.node[data-id="d"]'), false);
  assert.equal(await page.isVisible('#focusBtn'), true);

  // Off: branches render expanded, entry points hide, data stays.
  await menu(page, /Advanced mode/);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).advanced === false, key);
  assert.equal(await page.isVisible('.node[data-id="d"]'), true);
  assert.equal(await page.locator('.branch-count').count(), 0);
  assert.equal(await page.locator('#collapseBtn').count(), 0);
  assert.equal(await page.isVisible('#focusBtn'), false);
  assert.equal(await page.evaluate(() => Arbor.space.nodes.b.collapsed), true);
  await page.click('#spacesBtn');
  for (const name of ['Recently Deleted', 'Space statistics', 'Present'])
    assert.equal(await page.getByRole('menuitem', { name }).count(), 0, name);
  await page.keyboard.press('Escape');
  await page.click('#backupStatus');
  assert.equal(await page.getByRole('menuitem', { name: 'Download protected backup' }).count(), 0);
  await page.keyboard.press('Escape');
  await page.click('#shareBtn');
  await page.waitForSelector('#shareBackdrop[open]');
  assert.equal(await page.isVisible('.protect-option'), false);
  await page.click('#shareClose');
  // Middle-drag pans instead of cutting while off.
  const midAC = async () => {
    const a = await bubble('a').boundingBox(), c = await bubble('c').boundingBox();
    return [(a.x + a.width / 2 + c.x + c.width / 2) / 2, (a.y + a.height / 2 + c.y + c.height / 2) / 2];
  };
  let [mx, my] = await midAC();
  await page.mouse.move(mx, my - 35);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(mx, my + 35);
  await page.mouse.up({ button: 'middle' });
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.c.parents), ['a']);

  // On again: folds and entry points return; the choice persists.
  await menu(page, /Advanced mode/);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).advanced === true, key);
  assert.equal(await page.isVisible('.node[data-id="d"]'), false);
  assert.equal(await page.isVisible('#focusBtn'), true);
  await page.click('#spacesBtn');
  for (const name of ['Recently Deleted', 'Space statistics', 'Present'])
    assert.equal(await page.getByRole('menuitem', { name }).count(), 1, name);
  await page.keyboard.press('Escape');
  await page.click('#backupStatus');
  assert.equal(await page.getByRole('menuitem', { name: 'Download protected backup' }).count(), 1);
  await page.keyboard.press('Escape');
  await page.click('#shareBtn');
  await page.waitForSelector('#shareBackdrop[open]');
  assert.equal(await page.isVisible('.protect-option'), true);
  await page.click('#shareClose');
  await page.reload();
  await editable(page);
  assert.equal(await page.isVisible('.node[data-id="d"]'), false);
  // Middle-drag cuts again while on.
  [mx, my] = await midAC();
  await page.mouse.move(mx, my - 35);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(mx, my + 35);
  await page.mouse.up({ button: 'middle' });
  assert.deepEqual(await page.evaluate(() => Arbor.space.nodes.c.parents), []);
});

test('GitHub repo link sits top-right, clear of the topbar and docked panel', async t => {
  const context = await profile(t);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await editable(page);
  const link = page.locator('#repoLink');
  assert.equal(await link.getAttribute('href'), 'https://github.com/ivankaijuntse/arbor');
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.match(await link.getAttribute('rel'), /noopener/);
  const boxes = () => page.evaluate(() => {
    const r = s => { const b = document.querySelector(s).getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
    return { link: r('#repoLink'), topbar: r('#topbar'), panel: r('#panel'), innerWidth };
  });
  let b = await boxes();
  assert.ok(b.link.top <= 20 && b.innerWidth - b.link.right <= 20, 'top-right corner');
  assert.ok(b.link.left >= b.topbar.right, 'clear of topbar');
  // Opening a note docks the panel over the corner; the link shifts
  // left of it instead of hiding underneath.
  await page.mouse.click(400, 400);
  await page.waitForSelector('body.panel-open');
  await page.waitForTimeout(350);   // right transition
  b = await boxes();
  assert.ok(b.link.right <= b.panel.left, 'clear of docked panel');
  // Phone width: still top-right, still clear of the (shrunk) topbar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);   // right transition back to the corner
  b = await boxes();
  assert.ok(b.innerWidth - b.link.right <= 20, 'mobile top-right');
  assert.ok(b.link.top >= b.topbar.bottom, 'mobile below topbar');
  // Narrowest phones: Share stays clickable, not under the link.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(350);
  b = await boxes();
  assert.ok(b.link.top >= b.topbar.bottom, '320px below topbar');
  assert.equal(await page.evaluate(() => {
    const r = document.querySelector('#shareBtn').getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('#shareBtn')?.id;
  }), 'shareBtn');
});
