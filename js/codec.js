// Data model, share/file codec, normalization.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* =====================================================================
   Data model
   A "space" is the self-contained unit that is shared (by link, see
   SpaceCodec). Everything a reader needs lives inside it.

   space = {
     id, name, created, updated,
     rootId,                       // the starting note
     oppositions: [[id, id], ...],
     nodes: { [id]: { id, title, text, parents: [id...], children: [id...], x, y, created, collapsed?: true } }
   }
   A note may stem from several notes (parents), so the notes form a
   web without loops rather than a strict tree. parents[0] is the note
   it was first connected to. x/y is where each note sits. Notes stay
   where they are put; Tidy rearranges a note's branches on request.
   (Spaces saved before several parents existed have a single "parent";
   normalizeSpace converts them.)
   ===================================================================== */

const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

// Shared snapshots carry the visible theme, even when it follows the system.
// Only previews hold settings directly. Saved copies use their own local IDs.
function shareSettings(s, owner = store) {
  const theme = s.settings?.theme || owner.spaceThemes[s.id] || owner.theme || (systemDark.matches ? 'dark' : 'light');
  const autoTidy = s.settings?.autoTidy ?? !!owner.autoTidy[s.id];
  return { theme, autoTidy };
}
function withSettings(s, settings) {
  if (settings && ['dark', 'light'].includes(settings.theme) && typeof settings.autoTidy === 'boolean') {
    s.settings = { theme: settings.theme, autoTidy: settings.autoTidy };
  }
  return s;
}
function importSettings(id, settings) {
  if (!settings) return;
  store.spaceThemes[id] = settings.theme;
  if (settings.autoTidy) store.autoTidy[id] = true;
  else delete store.autoTidy[id];
}

// Bound automatic link previews. Large files still open with the reader's consent.
const CONFIG = {
  linkBytes: 8 * 1024 * 1024, linkNotes: 5000, linkTies: 20000,
  undoEntries: 300, undoBytes: 8 * 1024 * 1024,
  importSpaces: 1000, importNotes: 200000,
};
const LINK_BYTES = CONFIG.linkBytes;
const LINK_NOTES = CONFIG.linkNotes, LINK_TIES = CONFIG.linkTies;
class LinkSizeError extends Error {}
function checkLinkSize(ok) {
  if (!ok) throw new LinkSizeError('This space is too large for a link. Share it as a file instead.');
}
async function expandBytes(bytes, max = LINK_BYTES) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader(), chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new LinkSizeError('This space is too large for a link. Share it as a file instead.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
const expandLink = bytes => expandBytes(bytes);
async function compressBytes(bytes) {
  if (typeof CompressionStream !== 'function') return { bytes, compressed: false };
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (compressed.length < bytes.length) return { bytes: compressed, compressed: true };
  } catch (_) { /* Some browsers only support wrapped deflate. */ }
  return { bytes, compressed: false };
}
function checkLinkGraph(rows, oppositions) {
  checkLinkSize(rows.length <= LINK_NOTES);
  let ties = Array.isArray(oppositions) ? oppositions.length : 0;
  for (const row of rows) {
    const parents = row[2];
    ties += Array.isArray(parents) ? parents.length : parents === -1 ? 0 : 1;
  }
  checkLinkSize(ties <= LINK_TIES);
}

const NOTE_COLORS = [
  { name: 'Sage', light: '#dce8d2', dark: '#33402c' },
  { name: 'Sky', light: '#d7e6f2', dark: '#2c3a48' },
  { name: 'Rose', light: '#f2dadd', dark: '#482f33' },
  { name: 'Sand', light: '#f0e4c8', dark: '#453a24' },
  { name: 'Lilac', light: '#e3dcf2', dark: '#3a3350' },
  { name: 'Mint', light: '#d2ece4', dark: '#27423b' },
];
const nodeFlags = n => (n.collapsed ? 1 : 0) | (n.pinned ? 2 : 0) | ((n.color || 0) << 2);
const hasExtras = s => Object.values(s.nodes).some(n => n.pinned || n.color)
  || !!(s.tieNotes && Object.keys(s.tieNotes).length);
const spaceVersion = s => s.tieNotes && Object.keys(cleanTieNotes(s)).length ? 7
  : hasExtras(s) ? 6 : hasCollapsed(s) ? 5 : 4;
// A description belongs to one relationship: branch parent->child and the
// opposition between the same pair are different ties, so keys carry the kind.
const tieKey = (a, b, opposition) => opposition ? 'o:' + [a, b].sort().join('|') : 'b:' + a + '|' + b;
const parseTieKey = key => {
  const m = /^([bo]):([^|]+)\|([^|]+)$/.exec(key);
  if (m) return { opposition: m[1] === 'o', a: m[2], b: m[3] };
  const [a, b] = String(key).split('|');   // pre-kind keys (format v6 / link v7)
  return a && b ? { opposition: null, a, b } : null;
};
/** Descriptions for ties that still exist, migrated to kinded keys. A legacy
    unkinded key whose pair has both a branch and an opposition described the
    same text on both, so it is kept on both; the two originals cannot be
    recovered separately. Stale entries are dropped, never serialized. */
function cleanTieNotes(space) {
  const notes = {}, nodes = space.nodes || {};
  const opposed = new Set((space.oppositions || []).map(pair => tieKey(pair[0], pair[1], true)));
  for (const [key, text] of Object.entries(space.tieNotes || {})) {
    const t = parseTieKey(key);
    if (!t || !nodes[t.a] || !nodes[t.b] || t.a === t.b || typeof text !== 'string' || !text.trim()) continue;
    const value = text.slice(0, 1000);
    if (t.opposition !== true && nodes[t.b].parents?.includes(t.a)) notes[tieKey(t.a, t.b, false)] = value;
    if (t.opposition !== false && opposed.has(tieKey(t.a, t.b, true))) notes[tieKey(t.a, t.b, true)] = value;
  }
  return notes;
}
const pruneTieNotes = space => {
  const notes = cleanTieNotes(space);
  if (Object.keys(notes).length) space.tieNotes = notes; else delete space.tieNotes;
};

const SpaceCodec = {
  FORMAT: 'arbor-space',
  VERSION: 7,   // 7 kinds tie descriptions; 6 pins/colors/descriptions; 5 folds. Emit the oldest that fits.
  /** Space -> portable plain object (what a space file carries). */
  encode(space) {
    const copy = JSON.parse(JSON.stringify(space));
    pruneTieNotes(copy);   // never serialize descriptions of ties that are gone
    copy.settings = shareSettings(space);
    return { format: this.FORMAT, version: spaceVersion(copy), space: copy };
  },
  /** Portable object -> validated space. */
  decode(obj) {
    if (!obj || obj.format !== this.FORMAT) throw new Error('This file is not an Arbor space.');
    if (obj.version > this.VERSION) throw new Error('This space was made with a newer version of Arbor.');
    return withSettings(normalizeSpace(obj.space), obj.space?.settings);
  },

  /* ---------- Space files ----------
     A file is the full encode() object in the binary format below, saved as
     "<space name>.arbor". Binary plus deflate is far smaller than the old
     pretty-printed JSON ("<name>.arbor.json"), which still opens. A file has
     no size limit, unlike a link, and keeps IDs, timestamps and exact
     positions, so backups still recognize their own spaces. */
  FILE_EXT: '.arbor',
  /** Space -> binary file bytes. */
  async fileBytes(space) {
    return binaryFile('S', encodeSpacePayload(this.encode(space)));
  },
  /** Space -> { blob, name } ready to download. */
  async toFile(space) {
    const base = (space.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { blob: new Blob([await this.fileBytes(space)], { type: 'application/octet-stream' }),
             name: (base || 'Arbor space') + this.FILE_EXT };
  },
  /** Read once, before deciding whether this is a space or a full backup. */
  async readFile(file) {
    if (file.size > LINK_BYTES && !confirm('This file is over 8 MiB. Opening it may slow down this tab. Continue only if you trust the file.')) {
      throw new Error('Opening cancelled.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isBinaryFile(bytes)) return readBinaryFile(bytes);
    try { return JSON.parse(new TextDecoder().decode(bytes)); }
    catch (e) { throw new Error('This file is not an Arbor space.'); }
  },
  async fromFile(file) {
    return this.importSpace(await this.readFile(file));
  },
  // Assign a fresh id so an imported space never replaces an existing one.
  importSpace(obj) {
    const space = this.decode(obj);
    space.id = uid();
    return space;
  },

  /* ---------- Share links ----------
     The snapshot stays in the URL fragment. v5 stores a compact binary
     version of the same parent-first rows used by earlier JSON links.
     A parent is -1 (none), one index, or an array of indexes. */
  LINK_PREFIX: '#s=',
  pack(space) {
    const N = space.nodes, order = [], index = new Map();
    const visit = start => {   // iterative: deep trees must not overflow the stack
      const stack = [[start, false]];
      while (stack.length) {
        const [id, ready] = stack.pop();
        if (index.has(id)) continue;
        if (!ready) {
          stack.push([id, true]);
          for (let i = N[id].parents.length - 1; i >= 0; i--) if (!index.has(N[id].parents[i])) stack.push([N[id].parents[i], false]);
          continue;
        }
        index.set(id, order.length); order.push(id);
        for (let i = N[id].children.length - 1; i >= 0; i--) if (!index.has(N[id].children[i])) stack.push([N[id].children[i], false]);
      }
    };
    if (space.rootId && N[space.rootId]) visit(space.rootId);
    Object.keys(N).forEach(visit);
    const v = Object.keys(cleanTieNotes(space)).length ? 8 : hasExtras(space) ? 7 : hasCollapsed(space) ? 6 : 5;
    const d = order.map(id => {
      const n = N[id], ps = n.parents.map(p => index.get(p));
      const row = [n.title, n.text, ps.length === 0 ? -1 : ps.length === 1 ? ps[0] : ps, Math.round(n.x), Math.round(n.y)];
      if (v >= 7) row.push(nodeFlags(n));
      else if (n.collapsed) row.push(true);
      return row;
    });
    const o = space.oppositions.map(([a, b]) => [index.get(a), index.get(b)]);
    const t = Object.entries(cleanTieNotes(space)).map(([key, text]) => {
      const { a, b, opposition } = parseTieKey(key);
      return [index.get(a), index.get(b), opposition ? 1 : 0, text];
    }).filter(([a, b]) => a !== undefined && b !== undefined);
    return { f: 'arbor', v, n: space.name, r: index.get(space.rootId) ?? 0, d, o, t, settings: shareSettings(space) };
  },
  unpack(o) {
    if (!o || o.f !== 'arbor' || !Array.isArray(o.d)) throw new Error('This link does not contain an Arbor space.');
    if (o.v > 8) throw new Error('This link was made with a newer version of Arbor.');
    checkLinkGraph(o.d, o.o);
    const ids = o.d.map(() => uid()), nodes = {}, now = Date.now();
    o.d.forEach((e, i) => {
      nodes[ids[i]] = { id: ids[i], title: String(e[0] || ''), text: String(e[1] || ''), parents: [], children: [],
                        x: Number(e[3]) || 0, y: Number(e[4]) || 0, created: now };
      if (o.v === 6 && e[5] === true) nodes[ids[i]].collapsed = true;
      if (o.v >= 7 && Number.isInteger(e[5])) {
        if (e[5] & 1) nodes[ids[i]].collapsed = true;
        if (e[5] & 2) nodes[ids[i]].pinned = true;
        const color = e[5] >> 2;
        if (color >= 1 && color <= NOTE_COLORS.length) nodes[ids[i]].color = color;
      }
    });
    o.d.forEach((e, i) => {
      const ps = Array.isArray(e[2]) ? e[2] : [e[2]];
      for (const p of ps) {   // parents must come earlier, which also rules out loops
        if (Number.isInteger(p) && p >= 0 && p < i && !nodes[ids[i]].parents.includes(ids[p])) {
          nodes[ids[i]].parents.push(ids[p]); nodes[ids[p]].children.push(ids[i]);
        }
      }
    });
    const oppositions = [];
    for (const pair of Array.isArray(o.o) ? o.o : []) {
      if (Array.isArray(pair) && pair.length === 2 && pair.every(Number.isInteger)) {
        oppositions.push([ids[pair[0]], ids[pair[1]]]);
      }
    }
    const tieNotes = {};
    for (const row of Array.isArray(o.t) ? o.t : []) {
      if (!Array.isArray(row) || !ids[row[0]] || !ids[row[1]]) continue;
      // v8 rows carry the kind; v7 rows are legacy keys normalizeSpace migrates.
      if (typeof row[3] === 'string' && row[3]) tieNotes[tieKey(ids[row[0]], ids[row[1]], row[2] === 1)] = row[3];
      else if (typeof row[2] === 'string' && row[2]) tieNotes[ids[row[0]] + '|' + ids[row[1]]] = row[2];
    }
    const space = normalizeSpace({ id: uid(), name: String(o.n || 'Shared space'), rootId: ids[o.r] || ids[0] || null, nodes, oppositions, tieNotes });
    if (!(o.v >= 2)) Object.defineProperty(space, 'needsTidy', { value: true });   // not saved or shared
    return withSettings(space, o.settings);
  },
  /** Space -> share link (async: compression is streamed). */
  async toLink(space, base, password) {
    const packed = this.pack(space);
    checkLinkGraph(packed.d, packed.o);
    const bytes = encodeLink(packed);
    checkLinkSize(bytes.length <= LINK_BYTES);
    let kind = 'b', body = bytes;
    if (typeof CompressionStream === 'function') {
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        if (compressed.length < bytes.length) { kind = 'd'; body = compressed; }
      } catch (_) { /* Some browsers only support wrapped deflate. */ }
    }
    if (password !== undefined) {
      const payload = new Uint8Array(body.length + 1);
      payload[0] = kind.charCodeAt(0);
      payload.set(body, 1);
      body = await sealShare(payload, password, 'link');
      kind = 'e';
    }
    return base + this.LINK_PREFIX + kind + b64url(body);
  },
  /** Share link (or just its "#s=..." part) -> space. */
  async fromLink(url, unlock) {
    const at = url.indexOf(this.LINK_PREFIX);
    if (at < 0) throw new Error('This is not an Arbor share link.');
    const payload = url.slice(at + this.LINK_PREFIX.length).trim();
    let kind = payload[0];
    const max = LINK_BYTES + (kind === 'e' ? SEALED_OVERHEAD + 1 : 0);
    checkLinkSize(payload.length <= Math.ceil(max * 4 / 3) + 3);
    let bytes;
    try { bytes = unb64url(payload.slice(1)); } catch (e) { throw new Error('This share link is damaged or incomplete.'); }
    checkLinkSize(bytes.length <= max);
    if (kind === 'e') {
      if (!unlock) throw new Error('This link requires a password.');
      const opened = await unlock(bytes, 'link');
      if (!opened) return null;
      kind = String.fromCharCode(opened[0]);
      bytes = opened.subarray(1);
      if (kind !== 'b' && kind !== 'd') throw new Error('Unknown protected link format.');
    }
    try {
      if (kind === 'z' || kind === 'd') {
        if (typeof DecompressionStream !== 'function') throw new Error('This browser is too old to open share links.');
        bytes = await expandLink(bytes);
      }
      if (kind === 'b' || kind === 'd') return this.unpack(decodeLink(bytes));
      if (kind === 'j' || kind === 'z') return this.unpack(JSON.parse(new TextDecoder().decode(bytes)));
      throw new Error('Unknown share format.');
    } catch (e) {
      if (e instanceof LinkSizeError || /newer version|too old/.test(e.message)) throw e;
      throw new Error('This share link is damaged or incomplete.');
    }
  },
};

// Small numbers take one byte. Positions are signed offsets from the first
// parent (or the origin), so distant clusters still have short coordinates.
function encodeLink({ v, settings, n, r, d, o, t = [] }) {
  const out = [v, (settings.theme === 'dark' ? 1 : 0) | (settings.autoTidy ? 2 : 0)];
  const encoder = new TextEncoder();
  function uint(x) {
    if (!Number.isSafeInteger(x) || x < 0) throw new Error('Number out of range.');
    while (x >= 128) { out.push((x & 127) | 128); x = Math.floor(x / 128); }
    out.push(x);
  }
  const signed = x => uint(x < 0 ? -2 * x - 1 : 2 * x);
  function str(s) {
    const bytes = encoder.encode(s);
    uint(bytes.length);
    for (const b of bytes) out.push(b);
  }
  str(n); uint(r); uint(d.length);
  d.forEach(([title, text, parents, x, y, extra], i) => {
    const ps = Array.isArray(parents) ? parents : parents < 0 ? [] : [parents];
    // v6 packs the fold in the low bit; v7 packs fold/pin/color flags below the count.
    uint(v >= 7 ? ps.length * 32 + (extra || 0) : v === 6 ? ps.length * 2 + (extra ? 1 : 0) : ps.length);
    for (const p of ps) uint(i - p);
    const anchor = d[ps[0]];
    signed(x - (anchor?.[3] ?? 0)); signed(y - (anchor?.[4] ?? 0));
    str(title); str(text);
  });
  uint(o.length);
  for (const [a, b] of o) { uint(a); uint(b); }
  if (v >= 7) {
    uint(t.length);
    for (const [a, b, kind, text] of t) { uint(a); uint(b); if (v >= 8) uint(kind); str(text); }
  }
  return Uint8Array.from(out);
}

function decodeLink(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let at = 0;
  function check(ok) { if (!ok) throw new Error('Invalid link data.'); }
  function uint() {
    let x = 0;
    for (let scale = 1; ; scale *= 128) {
      check(at < bytes.length && scale <= Number.MAX_SAFE_INTEGER);
      const b = bytes[at++];
      x += (b & 127) * scale;
      check(Number.isSafeInteger(x));
      if (b < 128) return x;
    }
  }
  function signed() { const x = uint(); return x % 2 ? -(x + 1) / 2 : x / 2; }
  function str() {
    const length = uint();
    check(length <= bytes.length - at);
    at += length;
    return decoder.decode(bytes.subarray(at - length, at));
  }
  const v = uint(), flags = uint();
  if (v > 8) throw new Error('This link was made with a newer version of Arbor.');
  check((v === 5 || v === 6 || v === 7 || v === 8) && flags < 4);
  const settings = { theme: flags & 1 ? 'dark' : 'light', autoTidy: !!(flags & 2) };
  const n = str(), r = uint(), count = uint(), d = [], o = [];
  checkLinkSize(count <= LINK_NOTES);
  let branches = 0;
  check(r < Math.max(1, count) && count <= (bytes.length - at) / 5);
  for (let i = 0; i < count; i++) {
    const parents = [], field = uint(), size = v >= 7 ? Math.floor(field / 32) : v === 6 ? Math.floor(field / 2) : field;
    branches += size;
    checkLinkSize(branches <= LINK_TIES);
    check(size <= i);
    for (let j = 0; j < size; j++) {
      const p = i - uint();
      check(p >= 0 && p < i);
      parents.push(p);
    }
    const anchor = d[parents[0]];
    const x = signed() + (anchor?.[3] ?? 0), y = signed() + (anchor?.[4] ?? 0);
    d.push([str(), str(), parents, x, y, v >= 7 ? field % 32 : v === 6 && field % 2 === 1]);
  }
  const pairs = uint();
  checkLinkSize(pairs + branches <= LINK_TIES);
  for (let j = 0; j < pairs; j++) {
    const a = uint(), b = uint();
    check(a < count && b < count && a !== b);
    o.push([a, b]);
  }
  const t = [];
  if (v >= 7) {
    const notes = uint();
    checkLinkSize(notes <= LINK_TIES);
    for (let j = 0; j < notes; j++) {
      const a = uint(), b = uint(), kind = v >= 8 ? uint() : null, text = str();
      check(a < count && b < count && a !== b && (kind === null || kind <= 1));
      t.push(kind === null ? [a, b, text] : [a, b, kind, text]);
    }
  }
  check(at === bytes.length);
  return { f: 'arbor', v, settings, n, r, d, o, t };
}

/* Binary files: "ARBOR" + kind (S space, B backup, P protected) + version +
   flags (bit 0: deflate-raw payload). The payload uses the same varint and
   length-prefixed UTF-8 strings as share links, plus float64 positions.
   Unlike links it preserves space/note IDs, timestamps and child order.
   Version any change and keep reading older payloads and JSON files. */
const FILE_MAGIC = [0x41, 0x52, 0x42, 0x4f, 0x52];   // ARBOR
const isBinaryFile = bytes => bytes.length > 7 && FILE_MAGIC.every((b, i) => bytes[i] === b);
async function binaryFile(kind, payload) {
  const { bytes, compressed } = await compressBytes(payload);
  const out = new Uint8Array(8 + bytes.length);
  out.set(FILE_MAGIC);
  out[5] = kind.charCodeAt(0);
  out[6] = 1;
  out[7] = compressed ? 1 : 0;
  out.set(bytes, 8);
  return out;
}
function payloadWriter() {
  const out = [], encoder = new TextEncoder(), view = new DataView(new ArrayBuffer(8));
  return {
    uint(x) {
      if (!Number.isSafeInteger(x) || x < 0) throw new Error('Number out of range.');
      while (x >= 128) { out.push((x & 127) | 128); x = Math.floor(x / 128); }
      out.push(x);
    },
    str(s) {
      const bytes = encoder.encode(String(s ?? ''));
      this.uint(bytes.length);
      for (const b of bytes) out.push(b);
    },
    float(x) {
      view.setFloat64(0, Number(x) || 0);
      for (let i = 0; i < 8; i++) out.push(view.getUint8(i));
    },
    bytes: () => Uint8Array.from(out),
  };
}
function payloadReader(bytes) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const check = ok => { if (!ok) throw new Error('This file is damaged.'); };
  return {
    uint() {
      let x = 0;
      for (let scale = 1; ; scale *= 128) {
        check(at < bytes.length && scale <= Number.MAX_SAFE_INTEGER);
        const b = bytes[at++];
        x += (b & 127) * scale;
        check(Number.isSafeInteger(x));
        if (b < 128) return x;
      }
    },
    str() {
      const length = this.uint();
      check(length <= bytes.length - at);
      at += length;
      return decoder.decode(bytes.subarray(at - length, at));
    },
    float() {
      check(at + 8 <= bytes.length);
      const x = view.getFloat64(at);
      at += 8;
      return x;
    },
    done() { check(at === bytes.length); },
  };
}
function writeSpacePayload(w, { version, space }) {
  const nodes = Object.values(space.nodes);
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  w.uint(version);
  w.str(space.id); w.str(space.name);
  w.uint(space.created || 0); w.uint(space.updated || 0);
  w.str(space.rootId || '');
  const settings = space.settings;
  w.uint(settings ? 1 + (settings.theme === 'dark' ? 2 : 0) + (settings.autoTidy ? 4 : 0) : 0);
  w.uint(nodes.length);
  for (const n of nodes) {
    w.str(n.id); w.str(n.title); w.str(n.text);
    const parents = n.parents.filter(p => index.has(p));
    w.uint(parents.length);
    for (const p of parents) w.uint(index.get(p));
    const children = n.children.filter(c => index.has(c));
    w.uint(children.length);
    for (const c of children) w.uint(index.get(c));
    w.float(n.x); w.float(n.y);
    w.uint(n.created || 0);
    w.uint(version >= 6 ? nodeFlags(n) : n.collapsed ? 1 : 0);
  }
  const oppositions = (space.oppositions || []).filter(([a, b]) => index.has(a) && index.has(b));
  w.uint(oppositions.length);
  for (const [a, b] of oppositions) { w.uint(index.get(a)); w.uint(index.get(b)); }
  if (version >= 6) {
    const notes = Object.entries(cleanTieNotes(space));
    w.uint(notes.length);
    for (const [key, text] of notes) {
      const { a, b, opposition } = parseTieKey(key);
      w.uint(index.get(a)); w.uint(index.get(b));
      if (version >= 7) w.uint(opposition ? 1 : 0);
      w.str(text);
    }
  }
}
function readSpacePayload(r) {
  const version = r.uint();
  if (version > SpaceCodec.VERSION) throw new Error('This space was made with a newer version of Arbor.');
  const space = { id: r.str(), name: r.str(), created: r.uint(), updated: r.uint(),
                  rootId: r.str() || null, nodes: {}, oppositions: [] };
  const flags = r.uint();
  if (flags & 1) space.settings = { theme: flags & 2 ? 'dark' : 'light', autoTidy: !!(flags & 4) };
  const count = r.uint(), rows = [];
  for (let i = 0; i < count; i++) {
    const node = { id: r.str(), title: r.str(), text: r.str(), parents: [], children: [] };
    const parents = Array.from({ length: r.uint() }, () => r.uint());
    const children = Array.from({ length: r.uint() }, () => r.uint());
    node.x = r.float(); node.y = r.float();
    node.created = r.uint();
    const nodeFlag = r.uint();
    if (version >= 6) {
      if (nodeFlag & 1) node.collapsed = true;
      if (nodeFlag & 2) node.pinned = true;
      const color = nodeFlag >> 2;
      if (color >= 1 && color <= NOTE_COLORS.length) node.color = color;
    } else if (nodeFlag) node.collapsed = true;
    rows.push({ node, parents, children });
    space.nodes[node.id] = node;
  }
  for (const { node, parents, children } of rows) {
    node.parents = parents.map(i => rows[i]?.node.id).filter(Boolean);
    node.children = children.map(i => rows[i]?.node.id).filter(Boolean);
  }
  const pairs = r.uint();
  for (let i = 0; i < pairs; i++) {
    const a = rows[r.uint()]?.node.id, b = rows[r.uint()]?.node.id;
    if (a && b) space.oppositions.push([a, b]);
  }
  if (version >= 6) {
    const notes = {};
    for (let i = 0, n = r.uint(); i < n; i++) {
      const a = rows[r.uint()]?.node.id, b = rows[r.uint()]?.node.id;
      const kind = version >= 7 ? r.uint() : null, text = r.str();
      if (a && b && text) notes[kind === null ? a + '|' + b : tieKey(a, b, kind === 1)] = text;
    }
    if (Object.keys(notes).length) space.tieNotes = notes;
  }
  return { format: SpaceCodec.FORMAT, version, space };
}
function encodeSpacePayload(obj) {
  const w = payloadWriter();
  writeSpacePayload(w, obj);
  return w.bytes();
}
function decodeSpacePayload(bytes) {
  const r = payloadReader(bytes);
  const obj = readSpacePayload(r);
  r.done();
  return obj;
}
function encodeBackupPayload(obj) {
  const w = payloadWriter();
  w.uint(obj.version);
  w.uint(obj.created || 0);
  w.uint(obj.spaces.length);
  for (const space of obj.spaces) {
    writeSpacePayload(w, { version: spaceVersion(space), space });
  }
  const folders = obj.folders || [];
  w.uint(folders.length);
  for (const f of folders) { w.str(f.id); w.str(f.name); }
  const assignments = Object.entries(obj.spaceFolders || {});
  w.uint(assignments.length);
  for (const [spaceId, folderId] of assignments) { w.str(spaceId); w.str(folderId); }
  return w.bytes();
}
function decodeBackupPayload(bytes) {
  const r = payloadReader(bytes);
  const obj = { format: 'arbor-backup', version: r.uint(), created: r.uint(), spaces: [] };
  const count = r.uint();
  for (let i = 0; i < count; i++) obj.spaces.push(readSpacePayload(r).space);
  const folders = Array.from({ length: r.uint() }, () => ({ id: r.str(), name: r.str() }));
  if (folders.length) obj.folders = folders;
  const assignments = {};
  for (let i = 0, n = r.uint(); i < n; i++) assignments[r.str()] = r.str();
  if (folders.length) obj.spaceFolders = assignments;
  r.done();
  return obj;
}
async function readBinaryFile(bytes) {
  const kind = String.fromCharCode(bytes[5]);
  if (bytes[6] > 1) throw new Error('This file was made with a newer version of Arbor.');
  if (kind === 'P') return { format: SEALED_FILE, bytes: bytes.subarray(8) };
  let payload = bytes.subarray(8);
  try {
    if (bytes[7] & 1) {
      if (typeof DecompressionStream !== 'function') throw new Error('This browser is too old to open this file.');
      payload = await expandBytes(payload, 64 * 1024 * 1024);
    }
    if (kind === 'S') return decodeSpacePayload(payload);
    if (kind === 'B') return decodeBackupPayload(payload);
  } catch (e) {
    if (/newer version|too old/.test(e.message)) throw e;
    throw new Error('This file is damaged.');
  }
  throw new Error('This file is not an Arbor space.');
}

function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - s.length % 4) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Protected v1: version byte, random salt, IV, then ciphertext with a 16-byte GCM tag.
const SEALED_HEADER = 1 + 16 + 12, SEALED_OVERHEAD = SEALED_HEADER + 16;
const SEALED_FILE = 'arbor-encrypted';
function requireCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error('Password protection needs a modern browser and a secure connection. Open Arbor over HTTPS.');
}
async function shareCipher(header, password, type) {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: header.subarray(1, 17)
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const params = {
    name: 'AES-GCM', iv: header.subarray(17, SEALED_HEADER),
    additionalData: encoder.encode('arbor/' + type + '/v' + header[0]), tagLength: 128
  };
  return { key, params };
}
async function sealShare(bytes, password, type) {
  requireCrypto();
  const out = new Uint8Array(SEALED_OVERHEAD + bytes.length);
  out[0] = 1;
  crypto.getRandomValues(out.subarray(1, SEALED_HEADER));
  const { key, params } = await shareCipher(out, password, type);
  const encrypted = await crypto.subtle.encrypt(params, key, bytes);
  out.set(new Uint8Array(encrypted), SEALED_HEADER);
  return out;
}
async function protectedFile(snapshot, password) {
  // Compress before encryption, as with links. The flag byte says whether
  // the sealed payload is deflated; old JSON payloads start with "{" instead.
  const { bytes, compressed } = await compressBytes(encodeSpacePayload(SpaceCodec.encode(snapshot)));
  const plain = new Uint8Array(bytes.length + 1);
  plain[0] = compressed ? 1 : 0;
  plain.set(bytes, 1);
  const sealed = await sealShare(plain, password, 'file');
  const out = new Uint8Array(8 + sealed.length);
  out.set(FILE_MAGIC);
  out[5] = 'P'.charCodeAt(0);
  out[6] = 1;
  out.set(sealed, 8);
  return { blob: new Blob([out], { type: 'application/octet-stream' }), name: 'Protected' + SpaceCodec.FILE_EXT };
}

// Where share links point. A copy opened from disk (file://) links to the hosted app.
const HOSTED_URL = 'https://ivankaijuntse.github.io/arbor/';
const shareBase = () => /^https?:$/.test(location.protocol) ? location.origin + location.pathname : HOSTED_URL;

const hasCollapsed = s => Object.values(s.nodes).some(n => n.collapsed === true);
const safeId = id => typeof id === 'string' && id && !id.includes('|')
  && !['__proto__', 'constructor', 'prototype'].includes(id) ? id : uid();
const stamp = v => Number.isFinite(v) && v > 0 ? Math.floor(v) : Date.now();
const coord = v => Number.isFinite(Number(v)) ? Number(v) : 0;
function normalizeSpace(s) {
  s = s || {};
  // Imported IDs are foreign: remap ones that would collide with object
  // internals or tie-key syntax, and coerce stamps/coords so every format
  // (JSON, binary, link) can serialize what normalization accepted.
  const remap = new Map();
  for (const id of Object.keys(s.nodes || {})) remap.set(id, safeId(id));
  const rid = id => remap.get(id) || id;
  const out = {
    id: safeId(s.id), name: String(s.name || 'Untitled space'),
    created: stamp(s.created), updated: stamp(s.updated),
    rootId: s.rootId ? rid(s.rootId) : null, nodes: {}, oppositions: [],
  };
  for (const [rawId, n] of Object.entries(s.nodes || {})) {
    const id = rid(rawId);
    const parents = Array.isArray(n.parents) ? n.parents : (n.parent ? [n.parent] : []);   // older spaces: one "parent"
    out.nodes[id] = {
      id, title: String(n.title || ''), text: String(n.text || ''),
      parents: [...new Set(parents.map(x => rid(String(x))))],
      children: Array.isArray(n.children) ? n.children.map(x => rid(String(x))) : [],
      x: coord(n.x), y: coord(n.y), created: stamp(n.created),
    };
  }
  const N = out.nodes;
  // Opposition is mutual. Store each valid pair once, outside the branch graph.
  const seen = new Set();
  for (const pair of Array.isArray(s.oppositions) ? s.oppositions : []) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [a, b] = pair.map(rid);
    if (a === b || ![a, b].every(id => Object.hasOwn(N, id))) continue;
    const key = JSON.stringify([a, b].sort());
    if (!seen.has(key)) out.oppositions.push([a, b]);
    seen.add(key);
  }
  // Links must point at notes that exist, and children lists must mirror parents lists.
  for (const n of Object.values(N)) n.parents = n.parents.filter(p => Object.hasOwn(N, p) && p !== n.id);
  for (const n of Object.values(N)) n.children = [...new Set(n.children)].filter(c => Object.hasOwn(N, c) && N[c].parents.includes(n.id));
  for (const n of Object.values(N)) for (const p of n.parents) if (!N[p].children.includes(n.id)) N[p].children.push(n.id);
  // Break any loops defensively: drop each link that closes one.
  const state = {};   // 1 = on the current path, 2 = finished; iterative for deep trees
  for (const start of Object.keys(N)) {
    if (state[start]) continue;
    const stack = [[start, 0]];
    while (stack.length) {
      const [id, childAt] = stack[stack.length - 1];
      if (!state[id]) state[id] = 1;
      if (childAt >= N[id].children.length) { state[id] = 2; stack.pop(); continue; }
      stack[stack.length - 1][1]++;
      const c = N[id].children[childAt];
      if (state[c] === 1) {
        N[id].children = N[id].children.filter(k => k !== c);
        N[c].parents = N[c].parents.filter(p => p !== id);
        stack[stack.length - 1][1]--;
      } else if (!state[c]) stack.push([c, 0]);
    }
  }
  const rawOf = id => s.nodes[[...remap].find(([, v]) => v === id)?.[0]] || {};
  for (const n of Object.values(N)) if (n.children.length && rawOf(n.id).collapsed === true) n.collapsed = true;
  for (const n of Object.values(N)) {
    if (rawOf(n.id).pinned === true) n.pinned = true;
    const color = rawOf(n.id).color;
    if (Number.isInteger(color) && color >= 1 && color <= NOTE_COLORS.length) n.color = color;
  }
  if (s.tieNotes && typeof s.tieNotes === 'object') {
    out.tieNotes = {};
    for (const [key, text] of Object.entries(s.tieNotes)) {
      const t = parseTieKey(key);
      if (t) out.tieNotes[t.opposition === null ? rid(t.a) + '|' + rid(t.b) : tieKey(rid(t.a), rid(t.b), t.opposition)] = text;
    }
    pruneTieNotes(out);   // migrate legacy keys; drop descriptions of missing ties
  }
  if (!Object.hasOwn(N, out.rootId)) out.rootId = Object.keys(N)[0] || null;
  return out;
}

function newSpace(name) {
  return { id: uid(), name, created: Date.now(), updated: Date.now(), rootId: null, nodes: {}, oppositions: [] };
}
