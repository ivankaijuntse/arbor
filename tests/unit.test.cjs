// Node-only unit tests for Arbor's pure logic: the share/file codec,
// normalizeSpace, and the tidy layout math. No browser, no dependencies.
//
// The app scripts share one top-level scope in the browser, so this harness
// concatenates the pure files into one vm script with the few browser/app
// globals they reference stubbed (store, systemDark, space, N, radius).
// store.js as a whole touches localStorage/DOM at load, so only its pure
// layout section (layoutGraph, GAP/MIN_EDGE, layoutSubtree) is sliced out
// between its section markers; if those markers move, this file fails
// loudly instead of silently testing nothing.
//
// Run alone:  npm --prefix tests run test:unit
// It also runs as part of `npm --prefix tests test` (the CI check), before
// the Chrome suite in arbor.test.cjs, which stays the integration suite.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// TEMP diagnostic (board #572): surface failures as CI annotations, since
// the job log needs sign-in. Remove once the suite is green.
const unitTest = (name, fn) => test(name, async () => {
  try { await fn(); } catch (e) {
    const msg = String(e && e.stack || e).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::error title=unit ${name}::${msg}`);
    throw e;
  }
});

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const storeJs = read('js/store.js');
const sliceStart = storeJs.indexOf('// Tidy uses T for its working graph.');
const sliceEnd = storeJs.indexOf('/** Every note sits');
assert.ok(sliceStart >= 0 && sliceEnd > sliceStart, 'store.js layout section markers moved; update unit.test.cjs');

const prelude = `
let space = null;
const N = id => space.nodes[id];
const radius = () => 40;   // fixed bubble size: layout math, not text metrics
const opposedTo = id => space.oppositions.flatMap(([a, b]) => a === id ? [b] : b === id ? [a] : []);
const mainRootId = () => space.rootId;
const store = { spaceThemes: {}, theme: 'light', autoTidy: {} };
const systemDark = { matches: false };
`;
const exports_ = `
;globalThis.__api = {
  SpaceCodec, normalizeSpace, cleanTieNotes, tieKey, parseTieKey,
  encodeLink, decodeLink, encodeSpacePayload, decodeSpacePayload,
  encodeBackupPayload, decodeBackupPayload, checkLinkGraph,
  layoutSubtree, layoutGraph, tiesCross, lineCovers, branchSlots,
  branchDistance, directionInto, orderAround, layoutScore, spaceStats,
  seedFreshLayout, freshTidy,
  setSpace: s => { space = s; },
};`;
const sandbox = {
  console, crypto, TextEncoder, TextDecoder, Blob, Response,
  CompressionStream, DecompressionStream, btoa, atob,
  location: { protocol: 'https:', origin: 'https://example.test', pathname: '/arbor/' },
  confirm: () => true,
};
vm.createContext(sandbox);
try {
  vm.runInContext(
    prelude + read('js/codec.js') + storeJs.slice(sliceStart, sliceEnd) + read('js/layout.js') + exports_,
    sandbox, { filename: 'arbor-pure-logic.js' });
} catch (e) {
  const msg = String(e && e.stack || e).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::error title=unit harness load::${msg}`);
  throw e;
}
const api = sandbox.__api;
const { SpaceCodec } = api;

// Objects built inside the vm have that realm's prototypes; compare plain data.
const plain = x => JSON.parse(JSON.stringify(x));

function node(id, title, parents, x, y, extra = {}) {
  return { id, title, text: 'text ' + id, parents, children: [], x, y, created: 1700000000000, ...extra };
}
// Root a, children b/c (opposed), shared child d of b and c.
function sample() {
  const nodes = {
    a: node('a', 'Root', [], 0, 0),
    b: node('b', 'Bee', ['a'], -200, 200),
    c: node('c', 'Cee', ['a'], 200, 200),
    d: node('d', 'Dee', ['b', 'c'], 0, 420),
  };
  nodes.a.children = ['b', 'c'];
  nodes.b.children = ['d'];
  nodes.c.children = ['d'];
  return { id: 'space1', name: 'Sample', created: 1700000000000, updated: 1700000001000,
           rootId: 'a', nodes, oppositions: [['b', 'c']] };
}
const byTitle = s => Object.fromEntries(Object.values(s.nodes).map(n => [n.title, n]));
const parentTitles = (s, title) => {
  const titles = Object.fromEntries(Object.values(s.nodes).map(n => [n.id, n.title]));
  return plain(byTitle(s)[title].parents.map(p => titles[p]).sort());
};

/* ---------- share-link codec ---------- */

unitTest('pack/unpack round-trips a plain space at link v5', () => {
  const packed = SpaceCodec.pack(sample());
  assert.equal(packed.v, 5);
  assert.equal(packed.n, 'Sample');
  const out = SpaceCodec.unpack(plain(packed));
  assert.equal(out.name, 'Sample');
  assert.equal(byTitle(out).Root.id, out.rootId);
  assert.deepEqual(parentTitles(out, 'Dee'), ['Bee', 'Cee']);
  assert.deepEqual(parentTitles(out, 'Bee'), ['Root']);
  const titles = Object.fromEntries(Object.values(out.nodes).map(n => [n.id, n.title]));
  assert.deepEqual(plain(out.oppositions).map(([x, y]) => [titles[x], titles[y]].sort()), [['Bee', 'Cee']]);
  assert.deepEqual(plain(out.settings), { theme: 'light', autoTidy: false });
});

unitTest('pack emits the oldest link version that fits: collapsed v6, pin/color v7, tie notes v8', () => {
  const folded = sample();
  folded.nodes.b.collapsed = true;
  assert.equal(SpaceCodec.pack(folded).v, 6);
  assert.equal(byTitle(SpaceCodec.unpack(plain(SpaceCodec.pack(folded)))).Bee.collapsed, true);

  const pinned = sample();
  pinned.nodes.d.pinned = true;
  pinned.nodes.b.color = 2;
  assert.equal(SpaceCodec.pack(pinned).v, 7);
  const pinnedOut = byTitle(SpaceCodec.unpack(plain(SpaceCodec.pack(pinned))));
  assert.equal(pinnedOut.Dee.pinned, true);
  assert.equal(pinnedOut.Bee.color, 2);

  const noted = sample();
  noted.tieNotes = { 'b:b|d': 'branch why', 'o:b|c': 'opposed why' };
  assert.equal(SpaceCodec.pack(noted).v, 8);
  const notedOut = SpaceCodec.unpack(plain(SpaceCodec.pack(noted)));
  assert.deepEqual(Object.values(notedOut.tieNotes).sort(), ['branch why', 'opposed why']);
});

unitTest('binary link encoding round-trips and rejects trailing or newer data', () => {
  const noted = sample();
  noted.tieNotes = { 'b:b|d': 'branch why' };
  const packed = SpaceCodec.pack(noted);
  const decoded = api.decodeLink(api.encodeLink(packed));
  assert.equal(decoded.v, 8);
  // decodeLink normalizes each row's parents to an array (pack emits -1/index/array).
  const rows = d => plain(d).map(([title, text, parents, x, y, extra]) =>
    [title, text, Array.isArray(parents) ? parents : parents < 0 ? [] : [parents], x, y, extra]);
  assert.deepEqual(rows(decoded.d), rows(packed.d));
  assert.deepEqual(plain(decoded.o), plain(packed.o));
  assert.deepEqual(plain(decoded.t), plain(packed.t));

  const bytes = api.encodeLink(packed);
  const longer = new Uint8Array(bytes.length + 1);
  longer.set(bytes);
  assert.throws(() => api.decodeLink(longer), /Invalid link data/);
  assert.throws(() => api.decodeLink(api.encodeLink({ ...packed, v: 9 })), /newer version/);
});

unitTest('unpack reads legacy link rows and flags pre-v2 links for tidy', () => {
  const legacy = { f: 'arbor', v: 1, n: 'Old', r: 0, o: [],
                   d: [['Root', '', -1, 0, 0], ['Kid', 'hi', 0, 10, 20]] };
  const out = SpaceCodec.unpack(plain(legacy));
  assert.equal(out.needsTidy, true);
  assert.deepEqual(parentTitles(out, 'Kid'), ['Root']);
  assert.equal(SpaceCodec.unpack(plain({ ...legacy, v: 2 })).needsTidy, undefined);
  assert.throws(() => SpaceCodec.unpack({ f: 'nope', v: 5, d: [] }), /does not contain/);
  assert.throws(() => SpaceCodec.unpack(plain({ ...legacy, v: 9 })), /newer version/);
});

unitTest('link size limits are enforced on notes and ties', () => {
  assert.throws(() => api.checkLinkGraph(Array.from({ length: 5001 }, () => ['', '', -1]), []), /too large/);
  assert.throws(() => api.checkLinkGraph([['', '', Array(20001).fill(0)]], []), /too large/);
  api.checkLinkGraph([['', '', -1]], []);   // within limits: no throw
});

unitTest('share link round-trips through toLink/fromLink', async () => {
  const link = await SpaceCodec.toLink(sample(), 'https://example.test/arbor/');
  assert.ok(link.startsWith('https://example.test/arbor/#s='));
  const out = await SpaceCodec.fromLink(link);
  assert.deepEqual(parentTitles(out, 'Dee'), ['Bee', 'Cee']);
  await assert.rejects(() => SpaceCodec.fromLink('https://example.test/'), /not an Arbor share link/);
  await assert.rejects(() => SpaceCodec.fromLink('#s=bAAAA'), /damaged or incomplete/);
});

/* ---------- space-file codec ---------- */

unitTest('encode emits the oldest file version that fits and decode validates', () => {
  assert.equal(SpaceCodec.encode(sample()).version, 4);
  const folded = sample(); folded.nodes.b.collapsed = true;
  assert.equal(SpaceCodec.encode(folded).version, 5);
  const pinned = sample(); pinned.nodes.d.pinned = true;
  assert.equal(SpaceCodec.encode(pinned).version, 6);
  const noted = sample(); noted.tieNotes = { 'b:b|d': 'why' };
  assert.equal(SpaceCodec.encode(noted).version, 7);

  const out = SpaceCodec.decode(plain(SpaceCodec.encode(noted)));
  assert.deepEqual(plain(out.tieNotes), { 'b:b|d': 'why' });
  assert.deepEqual(plain(out.settings), { theme: 'light', autoTidy: false });
  assert.throws(() => SpaceCodec.decode({ format: 'nope', version: 4, space: sample() }), /not an Arbor space/);
  assert.throws(() => SpaceCodec.decode({ format: 'arbor-space', version: 8, space: sample() }), /newer version/);
});

unitTest('binary space payload preserves ids, positions, flags and tie notes', () => {
  const s = sample();
  s.nodes.b.collapsed = true;
  s.nodes.d.pinned = true;
  s.nodes.c.color = 3;
  s.tieNotes = { 'b:b|d': 'branch why', 'o:b|c': 'opposed why' };
  const obj = api.decodeSpacePayload(api.encodeSpacePayload(SpaceCodec.encode(s)));
  assert.equal(obj.format, 'arbor-space');
  assert.equal(obj.version, 7);
  assert.equal(obj.space.id, 'space1');
  assert.deepEqual(plain(obj.space.nodes.d.parents), ['b', 'c']);
  assert.equal(obj.space.nodes.d.x, 0);
  assert.equal(obj.space.nodes.d.y, 420);
  assert.equal(obj.space.nodes.b.collapsed, true);
  assert.equal(obj.space.nodes.d.pinned, true);
  assert.equal(obj.space.nodes.c.color, 3);
  assert.deepEqual(plain(obj.space.tieNotes), { 'b:b|d': 'branch why', 'o:b|c': 'opposed why' });
  assert.deepEqual(plain(obj.space.settings), { theme: 'light', autoTidy: false });
});

unitTest('binary backup payload round-trips spaces, folders and assignments', () => {
  const obj = api.decodeBackupPayload(api.encodeBackupPayload({
    version: 1, created: 1700000002000, spaces: [sample()],
    folders: [{ id: 'f1', name: 'Folder' }], spaceFolders: { space1: 'f1' },
  }));
  assert.equal(obj.format, 'arbor-backup');
  assert.equal(obj.spaces.length, 1);
  assert.equal(obj.spaces[0].name, 'Sample');
  assert.deepEqual(plain(obj.folders), [{ id: 'f1', name: 'Folder' }]);
  assert.deepEqual(plain(obj.spaceFolders), { space1: 'f1' });
});

/* ---------- normalization ---------- */

unitTest('normalizeSpace migrates legacy parents, mirrors children and drops dangling ties', () => {
  const out = api.normalizeSpace({
    id: 's', name: 'Legacy', rootId: 'ghost',
    nodes: {
      a: { id: 'a', title: 'Root', text: '', children: [], x: 0, y: 0, created: 1 },
      b: { id: 'b', title: 'Bee', text: '', parent: 'a', children: ['ghost'], x: 1, y: 1, created: 1 },
      c: { id: 'c', title: 'Cee', text: '', parents: ['a', 'a', 'ghost', 'c'], children: [], x: 2, y: 2, created: 1 },
    },
    oppositions: [['b', 'c'], ['c', 'b'], ['b', 'b'], ['b', 'ghost'], 'junk'],
  });
  assert.equal(out.rootId, 'a');   // dangling root falls back to the first note
  assert.deepEqual(plain(out.nodes.b.parents), ['a']);
  assert.deepEqual(plain(out.nodes.c.parents), ['a']);
  assert.deepEqual(plain(out.nodes.a.children).sort(), ['b', 'c']);
  assert.deepEqual(plain(out.nodes.b.children), []);
  assert.deepEqual(plain(out.oppositions), [['b', 'c']]);
});

unitTest('normalizeSpace breaks parent loops', () => {
  const out = api.normalizeSpace({
    id: 's', name: 'Loop', rootId: 'a',
    nodes: {
      a: { id: 'a', title: 'A', text: '', parents: ['b'], children: ['b'], x: 0, y: 0, created: 1 },
      b: { id: 'b', title: 'B', text: '', parents: ['a'], children: ['a'], x: 1, y: 1, created: 1 },
    },
    oppositions: [],
  });
  assert.deepEqual(plain(out.nodes.a.parents), []);
  assert.deepEqual(plain(out.nodes.b.parents), ['a']);
});

unitTest('normalizeSpace remaps ids that collide with object internals or tie keys', () => {
  const nodes = JSON.parse(`{
    "__proto__": { "id": "__proto__", "title": "Root", "text": "", "parents": [], "children": [], "x": 0, "y": 0, "created": 1 },
    "x|y": { "id": "x|y", "title": "Kid", "text": "", "parents": ["__proto__"], "children": [], "x": 1, "y": 1, "created": 1 }
  }`);
  const out = api.normalizeSpace({ id: '__proto__', name: 'Hostile', rootId: '__proto__', nodes, oppositions: [] });
  const ids = Object.keys(out.nodes);
  assert.equal(ids.length, 2);
  assert.ok(!ids.includes('__proto__') && !ids.includes('x|y'));
  assert.notEqual(out.id, '__proto__');
  assert.equal(out.rootId, byTitle(out).Root.id);
  assert.deepEqual(parentTitles(out, 'Kid'), ['Root']);
  assert.equal({}.polluted, undefined);
});

unitTest('normalizeSpace coerces fields and keeps only valid flags', () => {
  const out = api.normalizeSpace({
    id: 's', name: '', rootId: 'a',
    nodes: {
      a: { id: 'a', title: 'Root', text: '', parents: [], children: ['b'], x: '12.5', y: NaN, created: -5, collapsed: true },
      b: { id: 'b', title: 42, text: '', parents: ['a'], children: [], x: 0, y: 0, created: 1,
           collapsed: true, pinned: true, color: 99 },
      c: { id: 'c', title: 'Cee', text: '', parents: ['a'], children: [], x: 0, y: 0, created: 1, color: 3 },
    },
    oppositions: [],
  });
  assert.equal(out.name, 'Untitled space');
  assert.equal(out.nodes.a.x, 12.5);
  assert.equal(out.nodes.a.y, 0);
  assert.ok(out.nodes.a.created > 0);
  assert.equal(out.nodes.a.collapsed, true);        // has children: fold kept
  assert.equal(out.nodes.b.collapsed, undefined);   // leaf: fold dropped
  assert.equal(out.nodes.b.pinned, true);
  assert.equal(out.nodes.b.color, undefined);       // out of range
  assert.equal(out.nodes.c.color, 3);
  assert.equal(out.nodes.b.title, '42');
});

unitTest('tie descriptions migrate legacy keys and drop stale entries', () => {
  const s = sample();
  s.tieNotes = {
    'o:b|c': '   ',            // blank: dropped
    'a|b': 'branch',           // legacy unkinded branch key
    'b|d': 'legacy branch',
    'b|c': 'legacy opposed',   // legacy key for the opposition pair
    'ghost|b': 'stale',
    'b:b': 'not a key',
  };
  const out = api.normalizeSpace(s);
  assert.deepEqual(plain(out.tieNotes),
    { 'b:a|b': 'branch', 'b:b|d': 'legacy branch', 'o:b|c': 'legacy opposed' });
  assert.equal(api.cleanTieNotes({ ...sample(), tieNotes: { 'b:a|b': 'x'.repeat(1001) } })['b:a|b'].length, 1000);
  assert.equal(api.tieKey('b', 'a', true), 'o:a|b');
  assert.deepEqual(plain(api.parseTieKey('b:a|b')), { opposition: false, a: 'a', b: 'b' });
  assert.deepEqual(plain(api.parseTieKey('a|b')), { opposition: null, a: 'a', b: 'b' });
  assert.equal(api.parseTieKey('nope'), null);
});

/* ---------- layout math ---------- */

unitTest('layoutSubtree fans a root branch out without overlaps', () => {
  const tree = sample();
  tree.nodes.d.parents = ['b'];
  tree.nodes.c.children = [];
  api.setSpace(tree);
  const { pts, ext } = api.layoutSubtree('a', true);
  assert.deepEqual([...pts].map(p => p.id).sort(), ['a', 'b', 'c', 'd']);
  const at = Object.fromEntries(pts.map(p => [p.id, p]));
  assert.deepEqual([at.a.x, at.a.y], [0, 0]);
  for (const p of pts) for (const q of pts) {
    if (p.id < q.id) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= p.r + q.r + 16 - 1e-6,
      `${p.id}/${q.id} too close`);
  }
  assert.ok(ext >= Math.hypot(at.d.x, at.d.y) + at.d.r - 1e-6);
  assert.deepEqual(plain(api.layoutSubtree('d', false)),
    { pts: [{ id: 'd', x: 0, y: 0, r: 40 }], ext: 40 });
});

unitTest('directionInto and orderAround follow stored positions', () => {
  const s = sample();
  s.nodes.b.x = 100; s.nodes.b.y = 0;
  s.nodes.c.x = 0; s.nodes.c.y = 100;
  api.setSpace(s);
  assert.equal(api.directionInto(s.nodes.a), 0);
  assert.ok(Math.abs(api.directionInto(s.nodes.b)) < 1e-9);
  assert.ok(Math.abs(api.directionInto(s.nodes.c) - Math.PI / 2) < 1e-9);
  const kids = ['c', 'b'];
  api.orderAround(kids, { x: 0, y: 0 }, 0);
  assert.deepEqual(kids, ['b', 'c']);
});

unitTest('branchSlots spreads root children and caps non-root fans', () => {
  api.setSpace(sample());
  const root = api.branchSlots({ parents: [] }, [], 4);
  assert.deepEqual([...root.slots].map(s => Math.round(s.angle * 1000)),
    [-Math.PI / 2, 0, Math.PI / 2, Math.PI].map(a => Math.round(a * 1000)));
  const s = sample();
  s.nodes.a.x = -100; s.nodes.a.y = 0;   // parent due west of the note at the origin
  api.setSpace(s);
  const fan = api.branchSlots({ id: 'b', parents: ['a'], x: 0, y: 0 }, ['a'], 2);
  assert.equal(fan.slots.length, 2);
  assert.ok(Math.abs((fan.slots[1].angle - fan.slots[0].angle) - 50 * Math.PI / 180) < 1e-9);
  assert.ok(fan.slots.every(slot => Math.cos(slot.angle) > 0), 'fan points away from the parent');
});

unitTest('branchDistance finds the first clear distance along a ray', () => {
  const pts = [{ x: 0, y: 0, r: 40 }];
  assert.equal(api.branchDistance({ x: 0, y: 0 }, pts, [], 1, 0, 124), 124);
  assert.equal(api.branchDistance({ x: 0, y: 0 }, pts, [{ x: 200, y: 500, r: 40 }], 1, 0, 124), 124);
  const blocked = api.branchDistance({ x: 0, y: 0 }, pts, [{ x: 200, y: 0, r: 40 }], 1, 0, 124);
  assert.ok(Math.abs(blocked - 296.01) < 1e-9);
});

unitTest('tiesCross and lineCovers only count real crossings and coverage', () => {
  const p = (id, x, y, r = 10) => ({ id, x, y, r });
  assert.equal(api.tiesCross({ a: p('a', 0, 0), b: p('b', 100, 100) },
                             { a: p('c', 0, 100), b: p('d', 100, 0) }), true);
  const shared = p('a', 0, 0);   // tiesCross compares point identity, as layoutScore passes one object per note
  assert.equal(api.tiesCross({ a: shared, b: p('b', 100, 100) },
                             { a: shared, b: p('d', 100, 0) }), false);   // shared endpoint
  assert.equal(api.tiesCross({ a: p('a', 0, 0), b: p('b', 100, 0) },
                             { a: p('c', 0, 50), b: p('d', 100, 50) }), false);    // parallel
  assert.equal(api.tiesCross({ a: p('a', 0, 0, 80), b: p('b', 100, 100, 80) },
                             { a: p('c', 0, 100, 80), b: p('d', 100, 0, 80) }), false); // inside bubbles
  const line = { a: p('a', 0, 0, 40), b: p('b', 200, 0, 40) };
  assert.equal(api.lineCovers(line, p('x', 100, 10, 40)), true);
  assert.equal(api.lineCovers(line, p('x', 100, 100, 40)), false);
  assert.equal(api.lineCovers(line, p('x', 300, 0, 40)), false);
  assert.equal(api.lineCovers(line, line.a), false);   // endpoint itself
});

unitTest('layoutScore and spaceStats describe the sample space', () => {
  api.setSpace(sample());
  const score = api.layoutScore();
  assert.equal(score.crossings, 0);
  assert.equal(score.overlaps, 0);
  assert.equal(score.covered, 0);
  assert.ok(score.score > 50);
  const stats = api.spaceStats();
  assert.deepEqual(
    plain({ notes: stats.notes, branches: stats.branches, oppositions: stats.oppositions,
            roots: stats.roots, leaves: stats.leaves, shared: stats.shared,
            depth: stats.depth, words: stats.words }),
    { notes: 4, branches: 4, oppositions: 1, roots: 1, leaves: 1, shared: 1, depth: 3, words: 12 });

  const crowded = sample();
  crowded.nodes.c.x = crowded.nodes.b.x;
  crowded.nodes.c.y = crowded.nodes.b.y;
  api.setSpace(crowded);
  assert.ok(api.layoutScore().overlaps >= 1);
  assert.ok(api.layoutScore().score < score.score);
});

unitTest('layoutGraph directs oppositions for layout without touching the space', () => {
  const s = sample();
  api.setSpace(s);
  const graph = api.layoutGraph('a', null);
  assert.ok(graph.c.parents.includes('b'));   // opposition b-c, b ranked first
  assert.ok(graph.b.children.includes('c'));
  assert.deepEqual(plain(s.nodes.c.parents), ['a']);
  assert.deepEqual(plain(s.nodes.b.children), ['d']);
});

unitTest('seedFreshLayout anchors the root and leaves unconnected notes alone', () => {
  const s = sample();
  s.nodes.a.x = 10; s.nodes.a.y = 20;
  s.nodes.e = node('e', 'Loose', [], 999, 999);
  api.setSpace(s);
  api.seedFreshLayout();
  assert.deepEqual([s.nodes.a.x, s.nodes.a.y], [10, 20]);
  assert.deepEqual([s.nodes.e.x, s.nodes.e.y], [999, 999]);
  assert.notDeepEqual([s.nodes.b.x, s.nodes.b.y], [-200, 200]);
});

unitTest('freshTidy is canonical: scrambled starts settle identically, loose notes stay', () => {
  const tidyOnce = scramble => {
    const s = sample();
    s.nodes.e = node('e', 'Loose', [], 999, 999);
    if (scramble) {
      s.nodes.b.x = 500; s.nodes.b.y = -300;
      s.nodes.c.x = -700; s.nodes.c.y = 50;
      s.nodes.d.x = 123; s.nodes.d.y = 456;
      s.nodes.e.x = -999; s.nodes.e.y = -999;
    }
    api.setSpace(s);
    api.freshTidy();
    return s;
  };
  const first = tidyOnce(false);
  const second = tidyOnce(true);
  for (const id of ['a', 'b', 'c', 'd']) {
    assert.deepEqual([second.nodes[id].x, second.nodes[id].y],
                     [first.nodes[id].x, first.nodes[id].y], id);
  }
  assert.deepEqual([first.nodes.a.x, first.nodes.a.y], [0, 0]);       // root anchored
  assert.deepEqual([second.nodes.e.x, second.nodes.e.y], [-999, -999]); // loose untouched
  const placed = ['a', 'b', 'c', 'd'].map(id => first.nodes[id]);
  for (const p of placed) for (const q of placed) {
    if (p.id < q.id) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 79, `${p.id}/${q.id} overlap`);
  }
});

unitTest('freshTidy never moves a pinned note', () => {
  const s = sample();
  s.nodes.b.pinned = true;
  s.nodes.b.x = -321; s.nodes.b.y = 123;
  api.setSpace(s);
  api.freshTidy();
  assert.deepEqual([s.nodes.b.x, s.nodes.b.y], [-321, 123]);
});
