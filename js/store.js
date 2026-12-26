// Local persistence, shared state, graph helpers, bubble measuring.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Local persistence ----------
   The primary store lives in IndexedDB (`store` in the `arbor`/`kv`
   database, see js/backup.js), whose quota is far above the ~5-10 MiB
   localStorage ceiling that used to cap space size (board #612).
   localStorage `arbor.store.v1` is now only a best-effort mirror of
   small stores (theme before paint, older Arbor versions, fallback
   when IndexedDB is unavailable); a hash marker beside it tells our
   mirror apart from a write by an older version, which is merged in
   rather than overwritten. Boot (js/boot.js) loads the primary
   asynchronously and migrates a pre-#612 localStorage store with no
   manual step; until then the synchronous read below is a placeholder
   (the page is inert) or the fallback copy. */
const STORE_KEY = 'arbor.store.v1';
let store, recovery = null, starting = true, hasSaved = false;
let storeBackend = 'idb';   // 'local' only when IndexedDB is unavailable at boot
let blindFallback = false;   // local fallback started with no mirror: it cannot see IndexedDB spaces (board #624)
let pendingStorePersist = false;   // boot merged an external write; save once editable
let bootHadSaved = false;   // a saved store existed at boot, before any save this visit
const record = value => value && typeof value === 'object' && !Array.isArray(value);
function decodeStore(text) {
  const raw = JSON.parse(text);
  if (!record(raw?.spaces) || !Object.keys(raw.spaces).length) throw new Error('No saved spaces found.');
  if (Array.isArray(raw.order) && raw.order.some(id => !Object.hasOwn(raw.spaces, id))) {
    throw new Error('Some saved spaces are missing.');
  }
  const spaces = {};
  for (const [id, s] of Object.entries(raw.spaces)) {
    if (s?.id !== id || !record(s.nodes) || !Object.values(s.nodes).every(record)) {
      throw new Error('A space is incomplete.');
    }
    spaces[id] = normalizeSpace(s);
  }
  const order = Array.isArray(raw.order) ? raw.order.filter(id => Object.hasOwn(spaces, id)) : [];
  for (const id of Object.keys(spaces)) if (!order.includes(id)) order.push(id);
  const spaceThemes = {};
  for (const id of order) if (['light', 'dark'].includes(raw.spaceThemes?.[id])) spaceThemes[id] = raw.spaceThemes[id];
  // Folders organize spaces in the menu. They are local organization, like views.
  const folders = [], folderIds = new Set();
  for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
    if (record(f) && typeof f.id === 'string' && f.id && !folderIds.has(f.id)) {
      folderIds.add(f.id);
      folders.push({ id: f.id, name: String(f.name || 'Folder') });
    }
  }
  const spaceFolders = {};
  for (const id of order) if (folderIds.has(raw.spaceFolders?.[id])) spaceFolders[id] = raw.spaceFolders[id];
  const collapsedFolders = {};
  for (const id of folderIds) if (raw.collapsedFolders?.[id]) collapsedFolders[id] = true;
  return { spaces, order, folders, spaceFolders, collapsedFolders, currentId: Object.hasOwn(spaces, raw.currentId) ? raw.currentId : order[0],
           views: record(raw.views) ? raw.views : {}, helpHidden: raw.helpHidden !== false, spaceThemes,
           advanced: raw.advanced !== false,
           theme: raw.theme === 'dark' || raw.theme === 'light' ? raw.theme : null,
           autoTidy: record(raw.autoTidy) ? raw.autoTidy : {}, backup: record(raw.backup) ? raw.backup : {},
           panelSizes: Object.fromEntries(['dock', 'width', 'height', 'sheet', 'top']
             .filter(key => Number.isFinite(raw.panelSizes?.[key]) && raw.panelSizes[key] > 0)
             .map(key => [key, raw.panelSizes[key]])),
           panelPos: raw.panelPos === 'right' ? 'right' :
             raw.panelPos && isFinite(raw.panelPos.x) && isFinite(raw.panelPos.y) ? { x: +raw.panelPos.x, y: +raw.panelPos.y } : null };
}
function emptyStore() {
  const s = newSpace('First space');
  return { spaces: { [s.id]: s }, order: [s.id], folders: [], spaceFolders: {}, collapsedFolders: {}, currentId: s.id, views: {}, helpHidden: true, theme: null, spaceThemes: {}, autoTidy: {}, panelPos: null, panelSizes: {}, backup: {}, advanced: false };
}
function loadStore() {
  let text;
  try {
    text = localStorage.getItem(STORE_KEY);
    hasSaved = text !== null;
    return text === null ? emptyStore() : decodeStore(text);
  } catch (e) {
    recovery = { text };
    return emptyStore();   // UI placeholder only. Never save it during recovery.
  }
}
let saveTimer = null;
function warnBeforeLeaving(e) {
  e.preventDefault();
  e.returnValue = true;
}
function pendingEdits() {
  addEventListener('beforeunload', warnBeforeLeaving);
}
function saveFailed() {
  pendingEdits();
  $('#saveWarning').hidden = false;
  return false;
}
function savedLocally() {
  removeEventListener('beforeunload', warnBeforeLeaving);
  $('#saveWarning').hidden = true;
  $('#retryError').hidden = true;
  return true;
}
function save(edited = false) {
  if (readOnly()) return;
  if (edited) pendingEdits();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
  scheduleBackup();
}
let saveChain = Promise.resolve();
function saveNow() {
  clearTimeout(saveTimer);
  if (starting || recovery) return Promise.resolve(false);
  if (!readOnly()) store.views[space.id] = { ...view };
  // Chain saves in this tab (IndexedDB writes are async now) and hold the
  // store Web Lock across read/merge/write so tabs cannot interleave.
  const run = () => navigator.locks ? navigator.locks.request(STORE_KEY, async () => {
    const ok = await syncStore();
    // Let the browser publish this task's localStorage changes before the next writer.
    await new Promise(resolve => setTimeout(resolve, 0));
    return ok;
  }) : syncStore();
  saveChain = saveChain.then(run, run).catch(saveFailed);
  return saveChain;
}

// Serialize read/merge/write across editors of different spaces. Only apply
// differences since our last sync, so closing an idle tab cannot revert edits.
async function syncStore() {
  if (starting || recovery) return false;
  let text, remote, externals = [];
  try {
    text = await readPrimaryStoreText();
    if (text === null && hasSaved) throw new Error('Missing browser save');
    if (text !== null) remote = decodeStore(text);
    externals = externalLocalStores(text);
  } catch (e) {
    if (text === undefined) return saveFailed();
    recovery = { text };
    showRecovery();
    return false;
  }
  try {
    if (!remote && !externals.length) {
      const initial = JSON.stringify(store);
      await persistStore(initial);
      baseline = initial;
      const ok = savedLocally();
      // Edits made while the first save was in flight are not in it:
      // journal them and save again instead of calling them saved.
      if (JSON.stringify(store) !== initial) { journalStore(); save(true); }
      return ok;
    }
    if (!remote) remote = externals[0].decoded;
    hasSaved = true;
    const before = JSON.parse(baseline);
    const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    // Writes by an older Arbor version (localStorage only), per-tab
    // pagehide journals and blind-fallback saves are adopted where this
    // tab has not changed the same record, then persisted to IndexedDB
    // below; dirty forces the mirror/marker to normalize.
    for (const external of externals) adoptExternalStore(external.decoded, before, external.only);
    let dirty = !!externals.length;
    const previousSpaces = new Map();
    // Apply `local`'s differences since `before` onto `remote`. Run once
    // for the merge, and again after the persist await for any edits
    // made while it was in flight (board #624).
    function applyLocal(before, local, previousSpaces) {
      let dirty = false;
      function merge(old, local, latest, key, owned = false) {
        if (!changed(owned ? latest[key] : old[key], local[key])) return;
        if (Object.hasOwn(local, key)) latest[key] = local[key];
        else delete latest[key];
        dirty = true;
      }
      for (const field of ['spaces', 'views', 'autoTidy', 'spaceThemes', 'spaceFolders', 'collapsedFolders']) {
        for (const id of new Set([...Object.keys(before[field]), ...Object.keys(local[field])])) {
          // Only the editor can change this record. If a concurrent save of
          // another space observed an older storage snapshot, keep our edit.
          const owned = !readOnly() && session?.release && id === space.id && remote.spaces[id];
          if (field === 'spaces' && (owned || changed(before.spaces[id], local.spaces[id]))) {
            const previous = remote.spaces[id];
            if (previous && changed(previous, local.spaces[id])) {
              previousSpaces.set(id, { ...previous, settings: shareSettings(previous, remote) });
            }
          }
          merge(before[field], local[field], remote[field], id, owned);
        }
      }
      // Folders merge per ID so concurrent folder edits in two tabs both survive.
      {
        const byId = list => new Map((list || []).map(f => [f.id, f]));
        const oldF = byId(before.folders), localF = byId(local.folders), remoteF = byId(remote.folders);
        for (const id of new Set([...oldF.keys(), ...localF.keys()])) {
          if (!changed(oldF.get(id), localF.get(id))) continue;
          if (localF.has(id)) remoteF.set(id, localF.get(id)); else remoteF.delete(id);
          dirty = true;
        }
        // A local folder reorder (or a reorder adopted from Drive) wins over
        // the stored order; folders only the other tab knows stay appended.
        const localSeq = local.folders.map(f => f.id), beforeSeq = (before.folders || []).map(f => f.id);
        if (JSON.stringify(localSeq) !== JSON.stringify(beforeSeq)) {
          const ordered = localSeq.filter(id => remoteF.has(id)).map(id => remoteF.get(id));
          for (const f of remoteF.values()) if (!localSeq.includes(f.id)) ordered.push(f);
          if (JSON.stringify(ordered) !== JSON.stringify(remote.folders)) dirty = true;
          remote.folders = ordered;
        } else remote.folders = [...remoteF.values()];
      }
      for (const key of ['currentId', 'theme', 'helpHidden', 'panelPos', 'backup', 'advanced']) {
        merge(before, local, remote, key);
      }
      for (const key of new Set([...Object.keys(before.panelSizes), ...Object.keys(local.panelSizes)])) {
        merge(before.panelSizes, local.panelSizes, remote.panelSizes, key);
      }
      // Same for space order: apply this tab's reorder since the baseline
      // (including one adopted from Drive), keep other tabs' new spaces after.
      if (JSON.stringify(local.order) !== JSON.stringify(before.order)) {
        const ordered = [...new Set([...local.order, ...remote.order])].filter(id => remote.spaces[id]);
        if (JSON.stringify(ordered) !== JSON.stringify(remote.order)) dirty = true;
        remote.order = ordered;
      } else {
        remote.order = [...new Set([...remote.order, ...local.order])].filter(id => remote.spaces[id]);
      }
      if (!remote.spaces[remote.currentId]) remote.currentId = remote.order[0];
      return dirty;
    }
    dirty = applyLocal(before, store, previousSpaces) || dirty;
    let lateDirty = false, persistedText = null;
    if (dirty) {
      // Snapshot the live store before the await: `store = remote` below
      // must not discard edits made while persistence was in flight
      // (board #624). Re-apply exactly those onto the persisted remote,
      // keep the baseline at the persisted text so the next save writes
      // them, and journal + resave below.
      const live = store, snapshot = JSON.stringify(live);
      persistedText = JSON.stringify(remote);
      await persistStore(persistedText);
      for (const external of externals) {
        // Remove only the journal revision that was adopted: another tab
        // may have journaled newer records during the persist await,
        // outside the store lock (board #624).
        if (external.journalKey) try {
          if (localStorage.getItem(external.journalKey) === external.journalValue) {
            localStorage.removeItem(external.journalKey);
          }
        } catch (e) { /* adopted already */ }
      }
      for (const [id, prior] of previousSpaces) {
        recordVersion(prior, remote.spaces[id]).catch(historyUnavailable);
      }
      if (store === live && JSON.stringify(live) !== snapshot) {
        const latePrevious = new Map();
        applyLocal(JSON.parse(snapshot), live, latePrevious);
        // Any snapshot difference is unwritten, even when applyLocal
        // sees no change because remote already aliases the live owned
        // space object edited in place (board #624).
        lateDirty = true;
        for (const [id, prior] of latePrevious) {
          recordVersion(prior, remote.spaces[id]).catch(historyUnavailable);
        }
      }
    }

    // Follow content, never another tab's navigation or camera.
    const removed = !remote.spaces[store.currentId];
    const refresh = !preview && !removed && changed(space, remote.spaces[space.id]);
    if (!removed) remote.currentId = store.currentId;
    if (!preview && !removed && !refresh) remote.spaces[space.id] = space;
    let backupChanged = false;
    if (!changed(store.backup, remote.backup)) remote.backup = store.backup;
    else {
      backupChanged = true;
      // Another tab changed the backup destinations. Follow it: a folder
      // this tab no longer owns must not be written, and a Drive token
      // only ever belongs to the tab that signed in.
      if (backupDir && store.backup.folder !== remote.backup.folder) {
        backupDir = null;
        backupState = 'off';
        backupPending = false;
        backupWritten.clear();
      }
      const localDrive = store.backup.drive, remoteDrive = remote.backup.drive;
      if (!remoteDrive?.folderId && localDrive?.folderId) {
        driveToken = null;
        driveTokenExpiry = 0;
        clearTimeout(driveExpiryTimer);
        if (typeof drivePollTimer !== 'undefined') { clearInterval(drivePollTimer); drivePollTimer = null; }
        driveState = 'off';
        driveFailed = false; drivePending = false;
        driveWritten.clear();
      } else if (remoteDrive?.folderId && localDrive?.folderId !== remoteDrive.folderId) {
        driveToken = null;
        driveTokenExpiry = 0;
        clearTimeout(driveExpiryTimer);
        if (typeof drivePollTimer !== 'undefined') { clearInterval(drivePollTimer); drivePollTimer = null; }
        driveState = 'paused';
        driveFailed = false; drivePending = false;
        driveWritten.clear();
      } else if (remoteDrive?.folderId && driveState === 'off') {
        driveState = 'paused';
      }
      if (backupState !== 'on' && driveState !== 'on') clearTimeout(backupTimer);
    }
    const panelChanged = changed(store.panelPos, remote.panelPos) || changed(store.panelSizes, remote.panelSizes);
    const advancedBefore = store.advanced;
    store = remote;
    baseline = lateDirty ? persistedText : JSON.stringify(store);
    if (backupChanged && typeof updateBackupStatus === 'function') updateBackupStatus();
    if (store.advanced !== advancedBefore && typeof applyAdvanced === 'function') applyAdvanced();
    if (panelChanged && !preview) {
      cancelPanelDrag?.();
      placePanel();
    }
    if (!preview && removed) {
      closePanel(true);
      space = store.spaces[store.currentId];
      loadSpaceView();
      toast('This space was deleted in another tab.');
    } else if (!preview) {
      if (refresh) {
        space = store.spaces[store.currentId];
        nameEl.value = space.name;
        document.title = (space.name || 'Untitled') + ' — Arbor';
        for (const id of picked) if (!N(id)) picked.delete(id);
        if (selectedId && !N(selectedId)) closePanel(true);
        syncDom();
        syncPositions();
        updatePickBar();
        if (selectedId) fillPanel();
      }
      applyTheme();
      updateAutoTidySwitch();
    }
    const ok = savedLocally();
    if (lateDirty) { journalStore(); save(true); }
    return ok;
  } catch (e) {
    return saveFailed();
  }
}

/* =====================================================================
   State
   ===================================================================== */
const $ = s => document.querySelector(s);
const svg = $('#canvas'), world = $('#world'), edgesG = $('#edges'), nodesG = $('#nodes'), tempG = $('#temp');
const SVGNS = 'http://www.w3.org/2000/svg';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

store = loadStore();
let baseline = JSON.stringify(store);
let space = store.spaces[store.currentId];
let preview = false;           // true while viewing a shared link (read-only, not stored)
let watching = false;
const readOnly = () => preview || watching || !!recovery || starting;
/* Advanced mode (board #321): a persisted local setting gating collapse,
   middle-drag cut, focus, presenting, space statistics, Recently Deleted,
   protected-backup download and password-protected share. Off hides or
   disables those entry points only; underlying data (collapsed flags,
   trash, protected files) is untouched and returns when turned back on. */
const advancedOn = () => !!store.advanced;
/* Browser-storage usage (boards #569, #612): spaces live in IndexedDB,
   so Advanced mode meters the browser's own origin estimate
   (navigator.storage.estimate: usage against the real quota, usually
   far above the old 5 MiB localStorage ceiling), warns once per session
   past 70% of quota, and estimates imports before they land. The
   estimate is cached (refreshed at boot, on save, and when statistics
   or a document import asks) because the synchronous dialogs that
   project an import cannot await it. Without the estimate API the
   meter reports usage only, never the old localStorage limit. */
const STORAGE_WARN = 0.7;
let storageCache = null;   // { usage, quota } from navigator.storage.estimate()
async function refreshStorageEstimate() {
  try {
    const e = await navigator.storage?.estimate();
    if (e && Number.isFinite(e.usage)) storageCache = { usage: e.usage, quota: e.quota || 0 };
  } catch (err) { /* keep the last known estimate */ }
  return storageCache;
}
function storageUsage(extra = 0) {
  if (!storageCache) return null;
  const bytes = storageCache.usage + extra;
  const limit = storageCache.quota || null;
  return { bytes, limit, fraction: limit ? bytes / limit : null };
}
const formatBytes = b => b < 1024 ? b + ' B'
  : b < 1048576 ? (b / 1024).toFixed(1) + ' KiB' : (b / 1048576).toFixed(2) + ' MiB';
function storageEstimateText(extra = 0) {
  const u = storageUsage(extra);
  if (!u) return null;
  return u.limit ? `${formatBytes(u.bytes)} of ~${formatBytes(u.limit)} (${Math.round(u.fraction * 100)}%)`
    : `${formatBytes(u.bytes)} used`;
}
let storageWarned = false;
async function warnStorageFull() {
  if (!advancedOn()) return;
  await refreshStorageEstimate();
  const u = storageUsage();
  if (!u || !(u.fraction >= STORAGE_WARN)) { storageWarned = false; return; }
  if (storageWarned) return;
  storageWarned = true;
  toast(`Browser storage is about ${Math.round(u.fraction * 100)}% full (${storageEstimateText()}). `
    + 'Download a backup and consider removing spaces you no longer need.');
}
const view = { x: innerWidth / 2, y: innerHeight / 2, k: 1 };
let selectedId = null;
let opposeSource = null;       // waiting for the second bubble
let freshId = null;            // a just-created note; removed if left blank
let targets = new Map();       // id -> laid-out position {x, y}
const disp = new Map();        // id -> displayed (animated) position
const movingIds = new Set();   // notes still easing toward their targets
const els = new Map();         // id -> node DOM refs
const edgeEls = new Map();     // [kind, endpoint, endpoint] as JSON -> edge DOM refs
let undoStack = [], redoStack = [];
let editingField = null;

/* =====================================================================
   Graph helpers
   ===================================================================== */
const N = id => space.nodes[id];
const opposedTo = id => space.oppositions.filter(pair => pair.includes(id)).map(([a, b]) => a === id ? b : a);
/** The top of id's first-parent chain. */
function topAncestor(id) { let n = N(id); while (n.parents.length) n = N(n.parents[0]); return n.id; }
/** Is a an ancestor of b (or b itself), through any parent? */
function isAncestor(a, b) {
  const seen = new Set(), stack = [b];
  while (stack.length) {
    const x = stack.pop();
    if (x === a) return true;
    if (seen.has(x)) continue;
    seen.add(x);
    stack.push(...N(x).parents);
  }
  return false;
}
function mainRootId() { return space.rootId && N(space.rootId) ? topAncestor(space.rootId) : null; }
/** id and everything that stems from it, each once. */
function subtreeIds(id, node = N) {
  const out = [id], seen = new Set(out);
  for (let i = 0; i < out.length; i++) for (const c of node(out[i]).children) if (!seen.has(c)) { seen.add(c); out.push(c); }
  return out;
}

/** Shift-drag moves the whole branch; plain drag moves only the note (or
    the explicit selection). Count moving parents once per edge: the last
    parent can arrive along a longer path, so a shared child must stay
    eligible until then, and follows only when all its parents move. */
function dragIds(id, shift) {
  const moving = new Set(picked.has(id) ? picked : [id]);
  if (!shift) return moving;   // plain drag: only the note (or explicit selection)
  const arrivals = new Map();
  for (const parent of moving) {
    for (const child of N(parent).children) {
      if (moving.has(child)) continue;
      const count = N(child).parents.length;
      if (count === 1) { moving.add(child); continue; }
      const arrived = (arrivals.get(child) || 0) + 1;
      arrivals.set(child, arrived);
      if (arrived === count) moving.add(child);
    }
  }
  return moving;
}

/* =====================================================================
   Bubble measuring
   ===================================================================== */
const mctx = document.createElement('canvas').getContext('2d');
const FONT_FAMILY = getComputedStyle(document.documentElement).getPropertyValue('--serif');
const LINE_H = 18, MAX_W = 118, MAX_LINES = 3;
const metricCache = new Map();
function metrics(title) {
  const raw = (title || '').trim();
  const key = raw;
  if (metricCache.has(key)) return metricCache.get(key);
  const t = raw || 'Untitled';
  mctx.font = (raw ? '' : 'italic ') + '15px ' + FONT_FAMILY;
  const w = s => mctx.measureText(s).width;
  let lines = [], cur = '';
  for (const word of t.split(/\s+/)) {
    const test = cur ? cur + ' ' + word : word;
    if (w(test) <= MAX_W) { cur = test; continue; }
    if (cur) lines.push(cur);
    cur = word;
    while (w(cur) > MAX_W) {
      let i = cur.length;
      while (i > 1 && w(cur.slice(0, i)) > MAX_W) i--;
      lines.push(cur.slice(0, i)); cur = cur.slice(i);
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > MAX_LINES) {
    lines = lines.slice(0, MAX_LINES);
    let last = lines[MAX_LINES - 1];
    while (last.length && w(last + '…') > MAX_W) last = last.slice(0, -1);
    lines[MAX_LINES - 1] = last.trimEnd() + '…';
  }
  const width = Math.max(...lines.map(w));
  const height = lines.length * LINE_H;
  const r = Math.max(32, Math.ceil(Math.hypot(width / 2, height / 2)) + 12);
  const m = { lines, r, untitled: !raw };
  if (metricCache.size > 2000) metricCache.clear();
  metricCache.set(key, m);
  return m;
}
function radius(id) {
  const e = els.get(id), title = N(id).title;
  return e && e.key === title ? e.r : metrics(title).r;
}

/* =====================================================================
   Fan layout (used by Tidy): children fan out away from their parent,
   equally spaced in angle. A parentless note's children spread around
   the full circle. Each child's branch is the shortest at which no
   bubbles in the subtree overlap. Only children with a single parent
   take part in a fan. Tidy arranges the paths joining shared notes
   first, then fits independent fans into the open angles.
   ===================================================================== */
// Tidy uses T for its working graph. N always reads the actual notes.
let tidyNodes = null;
const T = id => tidyNodes ? tidyNodes[id] : N(id);

/** Give mutual ties a direction only for layout. Start at the chosen note and
    visit nearby notes first, always putting real parents before their children.
    Every line then points forward in this order, even in a ring of oppositions. */
function layoutGraph(start, fixed, pinned = new Set()) {
  const nodes = Object.create(null);
  // Isolate drag-fixed branches so they remain collision obstacles. Pinned
  // notes keep their links so neighbours still anchor to them; runTidy
  // restores their coordinates afterwards. Only the temporary graph changes.
  const links = ids => fixed?.size ? ids.filter(id => !fixed.has(id) || pinned.has(id)) : ids.slice();
  for (const n of Object.values(space.nodes)) {
    nodes[n.id] = fixed?.has(n.id) && !pinned.has(n.id) ? { ...n, parents: [], children: [] }
      : { ...n, parents: links(n.parents), children: links(n.children) };
  }
  const ties = fixed?.size ? space.oppositions.filter(([a, b]) => (!fixed.has(a) || pinned.has(a)) && (!fixed.has(b) || pinned.has(b))) : space.oppositions;
  if (!ties.length) return nodes;
  const neighbours = new Map();
  for (const id of Object.keys(nodes)) neighbours.set(id, []);
  for (const [a, b] of ties) {
    neighbours.get(a).push(b);
    neighbours.get(b).push(a);
  }
  const rank = new Map(), queue = [];
  function visit(id) {
    if (rank.has(id)) return;
    for (const p of nodes[id].parents) visit(p);
    rank.set(id, rank.size);
    queue.push(...nodes[id].children, ...neighbours.get(id));
  }
  for (const root of [start, ...Object.keys(nodes)]) {
    if (!root || rank.has(root)) continue;
    visit(root);
    for (let i = 0; i < queue.length; i++) visit(queue[i]);
    queue.length = 0;
  }
  for (const [a, b] of ties) {
    const [p, c] = rank.get(a) < rank.get(b) ? [a, b] : [b, a];
    if (nodes[c].parents.includes(p)) continue;   // a branch and a tie count once
    nodes[p].children.push(c);
    nodes[c].parents.push(p);
  }
  return nodes;
}

const GAP = 16, MIN_EDGE = 44;
const FAN_ARC = 150 * Math.PI / 180;    // widest fan for a non-root note
const MAX_STEP = 50 * Math.PI / 180;    // widest angle between two siblings
let fanSkip = null;   // while arranging groups, skip deferred branches and already placed hubs
let tidyFresh = false;   // Auto tidy: lay out from the graph alone, ignoring current positions
const fanChildren = id => T(id).children.filter(c => T(c).parents.length === 1 && !(fanSkip && fanSkip.has(c)));

function layoutSubtree(id, isRoot) {
  const r = radius(id);
  const kids = fanChildren(id);
  if (!kids.length) return { pts: [{ id, x: 0, y: 0, r }], ext: r };
  // The group pass needs a stable seed independent of the previous layout.
  // Sort ordinary fans on a copy so Tidy never changes the graph's child order.
  if (!fanSkip && !tidyFresh && kids.length > 1) {
    const n = T(id);
    orderAround(kids, n, n.parents.length ? directionInto(n) - Math.PI : -Math.PI / 2);
  }
  const m = kids.length;
  const step = isRoot ? 2 * Math.PI / m : (m > 1 ? Math.min(MAX_STEP, FAN_ARC / (m - 1)) : 0);
  const angles = kids.map((_, i) => isRoot ? -Math.PI / 2 + i * step : (i - (m - 1) / 2) * step);

  const subs = kids.map((k, i) => {
    const s = layoutSubtree(k, false);
    const c = Math.cos(angles[i]), sn = Math.sin(angles[i]);
    return {
      pts: s.pts.map(p => ({ id: p.id, x: p.x * c - p.y * sn, y: p.x * sn + p.y * c, r: p.r })),
      ext: s.ext, ux: c, uy: sn,
    };
  });

  // Each child gets its own branch length: the shortest that keeps its
  // subtree clear of the parent and of siblings already placed. Small
  // subtrees are placed first so they sit close; big ones reach past them.
  const placed = [];
  const collides = (A, d) => {
    const ax = d * A.ux, ay = d * A.uy;
    if (Math.hypot(ax, ay) < A.ext + r + GAP) {
      for (const p of A.pts) if (Math.hypot(p.x + ax, p.y + ay) < p.r + r + GAP) return true;
    }
    for (const B of placed) {
      if (Math.hypot(ax - B.ox, ay - B.oy) >= A.ext + B.ext + GAP) continue;
      for (const p of A.pts) {
        const px = p.x + ax - B.ox, py = p.y + ay - B.oy;
        if (Math.hypot(px, py) >= p.r + B.ext + GAP) continue;
        for (const q of B.pts) {
          if (Math.hypot(px - q.x, py - q.y) < p.r + q.r + GAP) return true;
        }
      }
    }
    return false;
  };
  const order = subs.map((s, i) => i).sort((a, b) => subs[a].ext - subs[b].ext || a - b);
  for (const i of order) {
    const A = subs[i];
    let lo = r + A.pts[0].r + MIN_EDGE, d = lo;
    if (collides(A, lo)) {
      let hi = lo * 1.4 + 30;
      while (collides(A, hi) && hi < 1e6) { lo = hi; hi *= 1.5; }
      for (let k = 0; k < 14 && hi - lo > 2; k++) {
        const mid = (lo + hi) / 2;
        if (collides(A, mid)) lo = mid; else hi = mid;
      }
      d = hi;
    }
    A.ox = d * A.ux; A.oy = d * A.uy;
    placed.push(A);
  }

  const pts = [{ id, x: 0, y: 0, r }];
  let ext = r;
  for (const s of subs) {
    const ox = s.ox, oy = s.oy;
    for (const p of s.pts) {
      const q = { id: p.id, x: p.x + ox, y: p.y + oy, r: p.r };
      pts.push(q);
      ext = Math.max(ext, Math.hypot(q.x, q.y) + q.r);
    }
  }
  return { pts, ext };
}

/** Every note sits at its own stored x/y; displayed positions animate toward it. */
function syncPositions() {
  targets = new Map();
  movingIds.clear();
  for (const n of Object.values(space.nodes)) {
    targets.set(n.id, { x: n.x, y: n.y });
    const d = disp.get(n.id);
    if (!d) disp.set(n.id, { x: n.x, y: n.y });
    else if (d.x !== n.x || d.y !== n.y) movingIds.add(n.id);
  }
  requestFrame();
}
