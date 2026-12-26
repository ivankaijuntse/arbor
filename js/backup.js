// Automatic backup state, Recently Deleted, version history, local recovery.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Automatic backup ----------
   One Back up button offers two independent destinations. Where the
   browser allows it (Chrome and Edge on a computer), you pick a folder
   once and Arbor writes every space there a few seconds after each
   change, as "<name> (<id>).arbor": the same format as a shared file,
   so "Open a file" brings one back. The folder handle is kept in
   IndexedDB (localStorage can't hold it); after a restart the browser
   may ask again before Arbor can write there.
   Google Drive backup signs in with Google Identity Services (loaded
   only when chosen) and writes the same files to an "Arbor" folder in
   My Drive. The access token lives in memory only and lasts about an
   hour; there is no backend and no refresh token, so reconnecting is a
   user gesture. Every browser also gets "Download all spaces": one
   "Arbor backup <date>.arbor" holding all spaces, which "Open a file"
   restores. With neither automatic destination set up, a reminder
   appears after a week without a backup. On startup a non-modal card
   prompts to connect each destination that is not connected (folder
   permission not granted counts as not connected, as does a paused
   Drive); "Not now" remembers the dismissal per destination in
   localStorage (`arbor.backupPrompt.v1`) so it does not nag every
   load, and connecting a destination clears its dismissal so a later
   disconnect prompts again. The card never blocks using the app.
   store.backup = { folder, files: { spaceId: fileName }, last, since,
                    drive?: { folderId, last, deviceId, manifestId, manifestMeta,
                              manifest (last known), tombstones: { spaceId: deletedAt },
                              backupOnly: [spaceId], snoozed (remote fingerprint),
                              files: { spaceId: { id, name, modifiedTime, size, md5Checksum, role, hash } },
                              declined?: { fileId: { spaceId, modifiedTime, size, md5Checksum, role } } } }
   Google Drive is also two-device sync: an "Arbor sync.json" manifest in
   the Arbor folder is the authority for which spaces are active (vs
   backup-only), their order, folders and assignments, and deletions
   (tombstones). Space files are tagged appProperties.arborRole
   active|backup. While connected Arbor checks Drive every 30 seconds
   (plus on focus/visibility, reconnect and before uploading); a remote
   change that differs from this device pauses uploads and asks Adopt
   cloud change / Reverse it (keep local) / Cancel before anything is
   overwritten. Backup-only files are never imported or overwritten
   automatically. Older Arbor versions ignore the manifest and role
   tags, so they can still overwrite space files; the next sync check
   here treats that as a remote change and asks. */
const BACKUP_FORMAT = 'arbor-backup';
const canPickFolder = typeof showDirectoryPicker === 'function' && isSecureContext;
// The owner's Google Cloud OAuth web client ID. It is a public identifier,
// safe to commit; never put a client secret in this file.
const GOOGLE_DRIVE_CLIENT_ID = '493822775630-i4hk9d7es6je0kq1v8k5c8sqosenpmaq.apps.googleusercontent.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
var backupDir = null, backupState = 'off', backupTimer = null, backupBusy = false, backupFailed = false, backupPending = false;   // var: save() may run before this point
var driveState = 'off', driveToken = null, driveTokenExpiry = 0, driveFailed = false, drivePending = false, driveExpiryTimer = null, drivePollTimer = null;   // var: syncStore may run before this point
var backupReminder = false;   // weekly download reminder, shown in the top bar
const CONNECT_PROMPT_KEY = 'arbor.backupPrompt.v1';   // { folder?: ts, drive?: ts } dismissals
let connectPrompt = null;   // Set of destinations missing at startup, or null
const backupWritten = new Map();   // spaceId -> file contents written this visit
const driveWritten = new Map();   // same, for Google Drive
let gisPromise = null;
let driveConsentNeeded = false;   // set after a denied sign-in so the next try asks for consent again

/* One cached connection: the primary store is written on every save
   (board #612), and a pagehide save must start its transaction without
   waiting for a fresh open. A failed open clears the cache so a later
   save can retry; another tab upgrading the database closes ours. */
let arborDbPromise = null;
function arborDb(mode, fn) {
  if (!arborDbPromise) {
    arborDbPromise = new Promise((resolve, reject) => {
      const open = indexedDB.open('arbor', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        open.result.onversionchange = () => { open.result.close(); arborDbPromise = null; };
        resolve(open.result);
      };
    }).catch(e => { arborDbPromise = null; throw e; });
  }
  return arborDbPromise.then(db => new Promise((resolve, reject) => {
    let tx, req;
    try {
      tx = db.transaction('kv', mode);
      req = fn(tx.objectStore('kv'));
    } catch (e) { reject(e); return; }
    tx.oncomplete = () => resolve(req && req.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  }));
}
const dbGet = k => arborDb('readonly', st => st.get(k));
const dbSet = (k, v) => arborDb('readwrite', st => st.put(v, k));
const dbDelete = k => arborDb('readwrite', st => st.delete(k));

/* ---------- Recently Deleted ----------
   Keep small list entries separate from their payloads. Both keys start with
   a timestamp so expired items can be removed without loading any notes. */
const trashDialog = $('#trashDialog'), trashList = $('#trashList');
const trashLifetime = 30 * 86400000;
const trashMeta = 'trash:list:', trashData = 'trash:data:';
let archiving = false;
function pruneTrash() {
  return arborDb('readwrite', db => {
    for (const prefix of [trashMeta, trashData]) {
      db.delete(IDBKeyRange.bound(prefix, prefix + (Date.now() - trashLifetime) + ':\uffff'));
    }
  });
}
function removeTrashItem(key) {
  return arborDb('readwrite', db => {
    db.delete(trashMeta + key);
    db.delete(trashData + key);
  });
}
function deletedGraph(ids) {
  const removed = new Set(ids), links = [], bridges = [];
  for (const child of Object.values(space.nodes)) {
    child.parents.forEach((p, i) => {
      if (removed.has(p) || removed.has(child.id)) links.push([p, child.id, i, N(p).children.indexOf(child.id)]);
    });
    // Deletion promotes children to surviving ancestors. Remember only new
    // shortcuts so a pre-existing direct branch survives a later restore.
    if (removed.has(child.id)) continue;
    const queue = new Set(child.parents.filter(p => removed.has(p)));
    for (const id of queue) for (const p of N(id).parents) {
      if (removed.has(p)) queue.add(p);
      else if (!child.parents.includes(p)) bridges.push([p, child.id]);
    }
  }
  const tieNotes = {};
  for (const [key, text] of Object.entries(cleanTieNotes(space))) {
    const { a, b } = parseTieKey(key);
    if (removed.has(a) || removed.has(b)) tieNotes[key] = text;
  }
  return { nodes: ids.map(N), links, bridges, root: space.rootId, tieNotes,
           oppositions: space.oppositions.filter(pair => pair.some(id => removed.has(id))) };
}
async function archiveDeletion(ids) {
  if (archiving) return false;
  archiving = true;
  document.body.inert = true;
  const id = space.id, time = Date.now(), key = time + ':' + uid();
  try {
    const info = { key, time, id, ids, name: space.name, title: ids ? label(ids[0]) : space.name };
    const data = ids ? deletedGraph(ids) : {
      space: SpaceCodec.encode(space).space, view: { ...view }, history: await dbGet(historyKey(id))
    };
    await arborDb('readwrite', db => {
      db.put(info, trashMeta + key);
      db.put(data, trashData + key);
    });
    if (id !== space.id || readOnly()) {
      await removeTrashItem(key);
      return false;
    }
    return true;
  } catch (e) {
    toast('Deletion cancelled. This browser could not save a recovery copy.');
    return false;
  } finally {
    document.body.inert = false;
    archiving = false;
  }
}
/* Archive a whole space that is not necessarily the open one (a Drive
   tombstone adopted from another device). Same trash shape as
   archiveDeletion(null), keyed by the deletion time so re-adopting the
   same tombstone does not duplicate the entry. */
async function archiveSpaceCopy(s, deletedAt) {
  const time = deletedAt || Date.now(), key = time + ':' + uid();
  const existing = await arborDb('readonly', db =>
    db.getAll(IDBKeyRange.bound(trashMeta, trashMeta + '\uffff'))).catch(() => []);
  if (existing.some(info => info && !info.ids && info.id === s.id && info.time === time)) return true;
  const info = { key, time, id: s.id, ids: null, name: s.name, title: s.name };
  const savedView = store.views[s.id];
  const data = { space: SpaceCodec.encode(s).space,
                 view: savedView && isFinite(savedView.x) && isFinite(savedView.y) && isFinite(savedView.k)
                   ? { ...savedView } : { x: innerWidth / 2, y: innerHeight / 2, k: 1 },
                 history: await dbGet(historyKey(s.id)) };
  await arborDb('readwrite', db => {
    db.put(info, trashMeta + key);
    db.put(data, trashData + key);
  });
  return true;
}
function restoreNotes(data) {
  checkpoint();
  const restored = new Set();
  for (const n of data.nodes) {
    if (N(n.id)) continue;
    space.nodes[n.id] = { ...n, parents: [], children: [] };
    restored.add(n.id);
  }
  let skipped = 0;
  for (const [p, c, pi, ci] of data.links) {
    if (!restored.has(p) && !restored.has(c)) continue;
    if (!N(p) || !N(c) || isAncestor(c, p)) { skipped++; continue; }
    N(c).parents.splice(pi, 0, p);
    N(p).children.splice(ci, 0, c);
  }
  for (const [p, c] of data.bridges) {
    if (!N(p) || !N(c)?.parents.includes(p)) continue;
    if (N(c).parents.some(id => restored.has(id) && isAncestor(p, id))) cutLink(p, c);
  }
  for (const [a, b] of data.oppositions) {
    if (!N(a) || !N(b)) { skipped++; continue; }
    if (!opposedTo(a).includes(b)) space.oppositions.push([a, b]);
  }
  // Descriptions return only for connections that actually came back.
  if (data.tieNotes) {
    space.tieNotes = { ...(space.tieNotes || {}), ...data.tieNotes };
    pruneTieNotes(space);
  }
  if (restored.has(data.root)) space.rootId = data.root;
  autoTidy();
  commit();
  return skipped;
}
async function restoreTrashItem(info) {
  const data = await dbGet(trashData + info.key);
  if (!trashDialog.open || recovery) return;
  if (!data || Date.now() - info.time >= trashLifetime) {
    await openTrash();
    return;
  }
  let skipped = 0;
  if (info.ids && store.spaces[info.id]) {
    if (space.id !== info.id || readOnly()) { await openTrash(); return; }
    skipped = restoreNotes(data);
  } else {
    // If the original space is gone, keep individually deleted notes recoverable.
    if (info.ids) {
      const recovered = newSpace(info.name + ' (recovered notes)');
      store.spaces[recovered.id] = recovered;
      store.order.push(recovered.id);
      switchSpace(recovered.id);
      const group = new Set(info.ids);
      for (const n of data.nodes) recovered.nodes[n.id] = { ...n,
        children: n.children.filter(id => group.has(id)), parents: n.parents.filter(id => group.has(id)) };
      recovered.rootId = group.has(data.root) ? data.root : info.ids[0];
      recovered.oppositions = data.oppositions.filter(pair => pair.every(id => group.has(id)));
      if (data.tieNotes) { recovered.tieNotes = data.tieNotes; pruneTieNotes(recovered); }
      syncDom(); syncPositions(); fit();
    } else {
      const recovered = normalizeSpace(data.space);
      if (store.spaces[recovered.id]) { recovered.id = uid(); recovered.name += ' (restored)'; }
      store.spaces[recovered.id] = recovered;
      store.order.push(recovered.id);
      store.views[recovered.id] = data.view;
      importSettings(recovered.id, data.space.settings);
      switchSpace(recovered.id);
      if (data.history) await dbSet(historyKey(recovered.id), data.history);
    }
    pendingEdits();
    reactivateDriveSpace(store.currentId);   // restoring re-activates Drive sync for it
  }
  trashDialog.close();
  if (!await saveNow()) return;
  scheduleBackup();
  await removeTrashItem(info.key);
  toast(skipped ? `Restored. ${skipped} connection${skipped === 1 ? '' : 's'} could not be reattached.` : 'Restored from Recently Deleted.');
}
function changeTrashItem(key, action) {
  return navigator.locks ? navigator.locks.request(STORE_KEY + '.trash:' + key, action) : action();
}
$('#trashClose').onclick = () => trashDialog.close();
trashDialog.addEventListener('close', () => trashList.replaceChildren());
async function openTrash() {
  if (!advancedOn()) return;
  trashList.textContent = 'Loading…';
  if (!trashDialog.open) trashDialog.showModal();
  try {
    await pruneTrash();
    const items = await arborDb('readonly', db => db.getAll(IDBKeyRange.bound(trashMeta, trashMeta + '\uffff')));
    if (!trashDialog.open) return;
    trashList.replaceChildren();
    for (const info of items.reverse()) {
      const parent = store.spaces[info.id];
      if (info.ids && parent && info.ids.every(id => parent.nodes[id])) continue; // already undone
      if (!info.ids && parent) continue;
      const row = document.createElement('section'), title = document.createElement('strong');
      const detail = document.createElement('p'), restore = document.createElement('button'), purge = document.createElement('button');
      const count = info.ids?.length;
      title.textContent = count > 1 ? info.title + ' + ' + (count - 1) + ' more' : info.title;
      const days = Math.ceil((info.time + trashLifetime - Date.now()) / 86400000);
      detail.textContent = (info.ids ? 'From ' + info.name : 'Whole space') + ' · ' + days + (days === 1 ? ' day left' : ' days left');
      restore.className = 'btn solid';
      restore.textContent = 'Restore';
      restore.onclick = async () => {
        restore.disabled = purge.disabled = true;
        try { await changeTrashItem(info.key, () => restoreTrashItem(info)); }
        catch (e) { detail.textContent = 'Restore failed. Retry or download a backup.'; }
        finally { restore.disabled = purge.disabled = false; }
      };
      if (info.ids && parent && space.id !== info.id) {
        restore.textContent = 'Go to space';
        restore.onclick = () => { trashDialog.close(); switchSpace(info.id); toast('Open Recently Deleted here to restore those notes.'); };
      } else if (info.ids && parent && readOnly()) {
        restore.disabled = true;
        detail.textContent += ' · Take over editing to restore';
      } else if (info.ids && !parent) restore.textContent = 'Restore in new space';
      purge.className = 'btn danger';
      purge.textContent = 'Delete forever';
      purge.onclick = async () => {
        if (!confirm('Permanently remove “' + title.textContent + '” from Recently Deleted? Separate backups are unaffected.')) return;
        try { await changeTrashItem(info.key, () => removeTrashItem(info.key)); await openTrash(); }
        catch (e) { detail.textContent = 'Could not remove this item. Try again.'; }
      };
      row.append(title, detail, restore, purge);
      trashList.append(row);
    }
    if (!trashList.childElementCount) trashList.textContent = 'No recently deleted items.';
  } catch (e) { trashList.textContent = 'Recently Deleted is unavailable in this browser.'; }
}

/* ---------- Version history ----------
   Record the previous content on the first edit of a local day and after
   15 minutes of elapsed time. No idle timers or copies of unchanged spaces. */
const historyKey = id => 'history:' + id;
const intervalMs = 15 * 60 * 1000;
const historyHint = new Map();
let historyWarning = false;
function historyUnavailable() {
  if (!historyWarning) toast('Could not update version history. Download a backup to keep a separate copy.');
  historyWarning = true;
}
async function recordVersion(prior, next, force = false) {
  const key = historyKey(prior.id);
  if (!next) {
    historyHint.delete(key);
    return dbDelete(key);
  }
  const now = Date.now(), day = new Date(now).toDateString();
  const hint = historyHint.get(key);
  if (!force && hint?.day === day && now >= hint.last && now - hint.last < intervalMs) return;
  if (!Object.values(prior.nodes).some(n => n.title.trim() || n.text.trim())) return;
  // A metadata-only commit or a change of camera is not a new version.
  const content = s => JSON.stringify([s.name, s.rootId, s.nodes, s.oppositions, cleanTieNotes(s)]);
  if (content(prior) === content(next)) return;
  let saved;
  await arborDb('readwrite', db => {
    const read = db.get(key);
    read.onsuccess = () => {
      const history = read.result || { recent: [], daily: [] };
      const recent = history.recent[0];
      const dailyDue = history.daily[0]?.day !== day;
      const recentDue = force || !recent || now < recent.time || now - recent.time >= intervalMs;
      if (dailyDue || recentDue) {
        const version = { time: now, day, space: prior };
        if (dailyDue) history.daily = [version, ...history.daily].slice(0, 7);
        if (recentDue) history.recent = [version, ...history.recent].slice(0, 10);
        db.put(history, key);
      }
      saved = { day, last: history.recent[0].time };
    };
  });
  historyHint.set(key, saved);
}
const statsDialog = $('#statsDialog');
$('#statsClose').onclick = () => statsDialog.close();
async function openStats() {
  if (!advancedOn()) return;
  const st = spaceStats();
  $('#statsSpace').textContent = space.name;
  await refreshStorageEstimate();
  const usage = storageUsage();
  const fill = $('#storageMeterFill');
  fill.style.width = usage?.fraction ? Math.min(100, usage.fraction * 100) + '%' : '0%';
  fill.classList.toggle('warn', !!usage && usage.fraction >= STORAGE_WARN);
  $('#storageMeter').setAttribute('aria-valuenow', usage?.fraction ? Math.round(usage.fraction * 100) : 0);
  $('#storageNote').textContent = !usage ? 'Browser storage usage is unavailable.'
    : usage.fraction >= STORAGE_WARN
      ? `Browser storage is over 70% full (${storageEstimateText()}). Download a backup and consider removing spaces you no longer need.`
      : `Browser storage: ${storageEstimateText()} of the browser quota. Arbor warns at 70%.`;
  const rows = [
    ['Browser storage', storageEstimateText() || 'unavailable'],
    ['Tidiness score', st.score === null ? '— (space too large)' : st.score + ' / 100'],
    ['Notes', st.notes], ['Branches', st.branches], ['Oppositions', st.oppositions],
    ['Starting notes', st.roots], ['End notes', st.leaves],
    ['Notes with several parents', st.shared], ['Deepest chain', st.depth],
    ['Words', st.words], ['Crossing lines', st.crossings ?? '—'],
    ['Overlapping pairs', st.overlaps ?? '—'],
    ['Crowded pairs (under clearance)', st.crowded ?? '—'], ['Notes under a line', st.covered ?? '—'],
  ];
  $('#statsList').replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'stats-row';
    const a = document.createElement('span'); a.textContent = label;
    const b = document.createElement('b'); b.textContent = value;
    row.append(a, b);
    return row;
  }));
  statsDialog.showModal();
}
const historyDialog = $('#historyDialog');
const historyList = $('#historyList');
$('#historyClose').onclick = () => historyDialog.close();
historyDialog.addEventListener('close', () => {
  historyList.replaceChildren();
  $('#historyRecent').onclick = $('#historyDaily').onclick = null;
});
async function openHistory() {
  const id = space.id;
  $('#historySpace').textContent = space.name + ' · Saved in this browser';
  historyList.textContent = 'Loading versions…';
  historyDialog.showModal();
  try {
    await saveNow();
    const history = await dbGet(historyKey(id));
    if (!historyDialog.open || id !== space.id) return;
    function show(group) {
      const daily = group === 'daily';
      $('#historyRecent').setAttribute('aria-pressed', String(!daily));
      $('#historyDaily').setAttribute('aria-pressed', String(daily));
      historyList.replaceChildren();
      historyList.scrollTop = 0;
      const list = history?.[group] || [];
      if (!list.length) {
        const p = document.createElement('p');
        p.textContent = 'No earlier versions yet. Arbor saves versions as you edit this space.';
        historyList.append(p);
      }
      for (const v of list) {
        const row = document.createElement('button'), label = document.createElement('span');
        const detail = document.createElement('small'), action = document.createElement('b');
        row.className = 'btn';
        label.textContent = new Date(v.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        const n = Object.keys(v.space.nodes).length;
        detail.textContent = v.space.name + ' · ' + n + (n === 1 ? ' note' : ' notes');
        action.textContent = 'Preview';
        label.append(detail);
        row.append(label, action);
        row.onclick = () => {
          const snapshot = withSettings(normalizeSpace(v.space), v.space.settings);
          snapshot.id = uid();
          historyDialog.close();
          showShared(snapshot, 'history');
        };
        historyList.append(row);
      }
    }
    $('#historyRecent').onclick = () => show('recent');
    $('#historyDaily').onclick = () => show('daily');
    show('recent');
  } catch (e) {
    historyList.textContent = 'Version history is unavailable in this browser.';
  }
}

/* ---------- Primary store (IndexedDB) ----------
   Board #612: the whole store used to be one localStorage value, so a
   space over the ~5-10 MiB localStorage ceiling could never save
   locally. The primary record is now `store` ({ text, saved }) in the
   same IndexedDB `kv` store as the recovery copy, trash and history;
   the text keeps the exact pre-#612 store JSON shape, so share links,
   files, backups and Drive sync are untouched. localStorage keeps a
   best-effort mirror of small stores only (theme before paint, older
   Arbor versions, and the fallback below), with a hash marker so a
   later write by an older version is recognized as external and
   merged (adoptExternalStore) instead of silently overwritten. A
   failed IndexedDB write is a failed save: the in-memory space stays
   editable and Download backup keeps working, and a Drive "Backed up"
   state never masks it. Only when IndexedDB is unavailable at boot
   does the session fall back to localStorage as primary, with a
   warning that large spaces may not save there. */
const STORE_IDB_KEY = 'store';
const MIRROR_MARKER_KEY = STORE_KEY + '.mirror';
const THEME_MIRROR_KEY = 'arbor.theme.v1';
const MIRROR_MAX_CHARS = 2400000;   // safely under the localStorage ceiling
function mirrorHash(text) {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return text.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
}
function mirrorStore(text, decoded) {
  try {
    localStorage.setItem(THEME_MIRROR_KEY, JSON.stringify(
      { theme: decoded.theme, spaceThemes: decoded.spaceThemes, currentId: decoded.currentId }));
  } catch (e) { /* theme falls back to the system choice before paint */ }
  try {
    if (text.length > MIRROR_MAX_CHARS) throw new Error('too large to mirror');
    localStorage.setItem(STORE_KEY, text);
    localStorage.setItem(MIRROR_MARKER_KEY, mirrorHash(text));
  } catch (e) {
    // No mirror beats a stale mirror: an old copy must never look current.
    try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(MIRROR_MARKER_KEY); } catch (err) { /* ignore */ }
  }
}
/* Synchronous last-chance journal for small stores: IndexedDB writes
   are async, so an edit followed immediately by closing/reloading the
   tab could die before the transaction lands (the old localStorage
   save was synchronous). On pagehide/visibility-hidden this tab writes
   its current store to its own journal key (`arbor.store.v1.journal.
   <tab id>`), naming only the records changed since the baseline; the
   next boot/save adopts exactly those (adoptExternalStore), persists
   to IndexedDB and removes the journal key. Per-tab keys (board #624):
   two tabs journaling on pagehide used to overwrite one shared slot,
   losing the first tab's changed records. A landed IndexedDB save
   removes this tab's own journal; other tabs' journals stay until a
   save adopts them. Large stores cannot journal here and rely on the
   debounced/visibility saves having landed. */
const JOURNAL_PREFIX = STORE_KEY + '.journal.';
const journalTabId = uid();
function journalStore() {
  if (storeBackend === 'local') return;
  try {
    const text = JSON.stringify(store);
    if (text === baseline || text.length > MIRROR_MAX_CHARS) {
      // Nothing to journal, and a stale journal from earlier this visit
      // must not resurrect edits that were undone or outgrew the journal.
      localStorage.removeItem(JOURNAL_PREFIX + journalTabId);
      return;
    }
    const before = JSON.parse(baseline);
    const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
    const ids = field => [...new Set([...Object.keys(before[field]), ...Object.keys(store[field])])]
      .filter(id => changed(before[field][id], store[field][id]));
    const f = {};
    for (const field of ['views', 'autoTidy', 'spaceThemes', 'spaceFolders', 'collapsedFolders', 'panelSizes']) {
      const list = ids(field);
      if (list.length) f[field] = list;
    }
    const journal = { j: mirrorHash(text), s: ids('spaces'), f,
      k: ['theme', 'helpHidden', 'backup', 'advanced', 'folders', 'order', 'currentId']
        .filter(key => changed(before[key], store[key])), text };
    localStorage.setItem(JOURNAL_PREFIX + journalTabId, JSON.stringify(journal));
  } catch (e) { /* the async IndexedDB save is still attempted */ }
}
/* Snapshot every per-tab journal revision, then retire exactly those
   revisions: a journal another tab rewrote (or newly wrote) after the
   snapshot is a genuinely concurrent edit and must survive (board #624). */
function journalEntries() {
  const entries = new Map();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(JOURNAL_PREFIX)) entries.set(k, localStorage.getItem(k));
    }
  } catch (e) { /* journals are best-effort */ }
  return entries;
}
function retireJournals(entries) {
  for (const [k, value] of entries) {
    try {
      if (localStorage.getItem(k) === value) localStorage.removeItem(k);
    } catch (e) { /* boot adoption is idempotent */ }
  }
}
async function persistStore(text) {
  const decoded = decodeStore(text);
  if (storeBackend === 'local') {
    localStorage.setItem(STORE_KEY, text);
    // A blind fallback (no mirror at boot, so IndexedDB spaces were
    // invisible) marks its writes: adoption later must add its records
    // without treating the spaces it never saw as deleted (board #624).
    if (blindFallback) {
      try { localStorage.setItem(MIRROR_MARKER_KEY, JSON.stringify({ b: mirrorHash(text) })); } catch (e) { /* adoption falls back to full merge */ }
    }
    hasSaved = true;
    warnStorageFull();
    return;
  }
  let ownJournal = null;
  try { ownJournal = localStorage.getItem(JOURNAL_PREFIX + journalTabId); } catch (e) { /* ignore */ }
  await dbSet(STORE_IDB_KEY, { text, saved: Date.now() });
  hasSaved = true;
  mirrorStore(text, decoded);
  // Only the journal revision present when this save started is covered
  // by it; a newer own journal written during the await stays.
  try {
    if (localStorage.getItem(JOURNAL_PREFIX + journalTabId) === ownJournal) {
      localStorage.removeItem(JOURNAL_PREFIX + journalTabId);
    }
  } catch (e) { /* journal adoption is idempotent */ }
  tabChannel?.postMessage({ saved: true });   // other tabs merge from IndexedDB
  warnStorageFull();
  rememberStore(text);
}
async function readPrimaryStoreText() {
  if (storeBackend === 'local') return localStorage.getItem(STORE_KEY);
  const record = await dbGet(STORE_IDB_KEY);
  if (record == null) return null;
  return typeof record.text === 'string' ? record.text : '';
}
/* LocalStorage stores that are not our mirror: a write by an older
   Arbor version (or a pre-#612 store not yet migrated), a blind-
   fallback save, the legacy shared journal slot, and other tabs'
   per-tab pagehide journals. Returns them decoded (possibly empty);
   `only` restricts adoption to named records, `journalKey` is removed
   once a save has persisted the adoption. */
function externalLocalStores(primaryText) {
  if (storeBackend === 'local') return [];
  const found = [];
  let local;
  try { local = localStorage.getItem(STORE_KEY); } catch (e) { return found; }
  if (local && local !== primaryText) {
    let only = null, blind = false, skip = false;
    try {
      const marker = localStorage.getItem(MIRROR_MARKER_KEY);
      if (marker === mirrorHash(local)) skip = true;
      const parsed = marker && marker.startsWith('{') ? JSON.parse(marker) : null;
      if (parsed?.j === mirrorHash(local)) only = parsed;   // legacy shared journal
      else if (parsed?.p === mirrorHash(local)) skip = true;   // legacy journal write never landed
      else if (parsed?.b === mirrorHash(local)) blind = true;
    } catch (e) { /* no usable marker: treat as external */ }
    if (!skip) {
      try {
        const decoded = decodeStore(local);
        if (blind) {
          // Only records the fallback actually held may be adopted;
          // everything absent was never seen, not deleted (board #624).
          const f = {};
          for (const field of ['views', 'autoTidy', 'spaceThemes', 'spaceFolders', 'collapsedFolders', 'panelSizes']) {
            f[field] = Object.keys(decoded[field]);
          }
          only = { blind: true, s: Object.keys(decoded.spaces), f, k: [] };
        }
        found.push({ decoded, only });
      } catch (e) {
        // A corrupt mirror never shadows a readable primary.
        if (primaryText !== null) {
          try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(MIRROR_MARKER_KEY); } catch (err) { /* ignore */ }
        }
      }
    }
  }
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(JOURNAL_PREFIX) && k !== JOURNAL_PREFIX + journalTabId) keys.push(k);
    }
    for (const journalKey of keys) {
      try {
        const journalValue = localStorage.getItem(journalKey);
        const journal = JSON.parse(journalValue);
        if (!journal || journal.j !== mirrorHash(journal.text)) throw new Error('incomplete journal');
        found.push({ decoded: decodeStore(journal.text),
          only: { s: journal.s || [], f: journal.f || {}, k: journal.k || [] }, journalKey, journalValue });
      } catch (e) {
        try { localStorage.removeItem(journalKey); } catch (err) { /* ignore */ }
      }
    }
  } catch (e) { /* journals are best-effort */ }
  return found;
}
/* Adopt an external (older-version) store where this tab has not
   changed the same record since `before`; the normal merge in
   syncStore then persists the result to IndexedDB. Navigation
   (currentId, panel position) is never adopted. */
function adoptExternalStore(external, before, only = null) {
  const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  for (const field of ['spaces', 'views', 'autoTidy', 'spaceThemes', 'spaceFolders', 'collapsedFolders', 'panelSizes']) {
    for (const id of new Set([...Object.keys(before[field]), ...Object.keys(external[field])])) {
      // A pagehide journal (below) adopts only the records this tab
      // actually changed, so it cannot revert another tab's newer work.
      if (only && !(field === 'spaces' ? only.s : only.f?.[field])?.includes(id)) continue;
      if (changed(before[field][id], store[field][id])) continue;
      if (!changed(before[field][id], external[field][id])) continue;
      if (Object.hasOwn(external[field], id)) store[field][id] = external[field][id];
      else delete store[field][id];
    }
  }
  for (const key of ['theme', 'helpHidden', 'backup', 'advanced', 'folders', 'order']) {
    if (only && !only.k?.includes(key)) continue;
    if (!changed(before[key], store[key]) && changed(before[key], external[key])) store[key] = external[key];
  }
  if (only?.blind) {
    // Folder assignments were adopted above; bring the folders they name
    // without dropping folders the fallback never saw.
    for (const folder of external.folders) {
      const at = store.folders.findIndex(f => f.id === folder.id);
      if (at >= 0) store.folders[at] = folder; else store.folders.push(folder);
    }
  }
  store.order = [...new Set([...store.order, ...Object.keys(store.spaces)])].filter(id => store.spaces[id]);
  if (!store.spaces[store.currentId]) store.currentId = store.order[0];
}
function adoptLoadedStore(decoded, baselineText) {
  store = decoded;
  baseline = baselineText;
  space = store.spaces[store.currentId];
  hasSaved = true;
  recovery = null;
}
/* Boot-time load and migration. Sets store/baseline/space, or recovery
   when the primary record is damaged/missing, or the localStorage
   fallback when IndexedDB is unavailable. A pre-#612 localStorage
   store migrates to IndexedDB here with no manual step; the mirror
   stays for small stores. */
async function loadPrimaryStore() {
  let localText = null, localError = false;
  try { localText = localStorage.getItem(STORE_KEY); } catch (e) { localError = true; }
  let idbRecord, idbError = null;
  try { idbRecord = await dbGet(STORE_IDB_KEY); } catch (e) { idbError = e; }
  const idbText = idbRecord == null ? null
    : typeof idbRecord.text === 'string' ? idbRecord.text : '';
  if (idbText !== null) {
    let decoded;
    try { decoded = decodeStore(idbText); } catch (e) {
      let copy;
      try { if (localText) copy = { text: localText, saved: Date.now() }; decodeStore(localText); }
      catch (err) { copy = undefined; }
      recovery = { text: idbText, primaryText: idbText, copy };
      hasSaved = true;
      return;
    }
    adoptLoadedStore(decoded, JSON.stringify(decoded));
    const externals = externalLocalStores(idbText);
    if (externals.length) {
      for (const external of externals) {
        adoptExternalStore(external.decoded, JSON.parse(baseline), external.only);
      }
      space = store.spaces[store.currentId];
      pendingStorePersist = true;
    } else {
      if (localText === null) mirrorStore(idbText, decoded);
      rememberStore(idbText);
    }
    return;
  }
  if (idbError) {
    // IndexedDB unavailable: fall back to the localStorage mirror as
    // primary for this session rather than pretending spaces are gone.
    storeBackend = 'local';
    if (localText !== null) {
      try {
        // Provenance carries over: a store a blind fallback wrote stays
        // blind until IndexedDB adoption normalizes it (board #624).
        const marker = localStorage.getItem(MIRROR_MARKER_KEY);
        const parsed = marker && marker.startsWith('{') ? JSON.parse(marker) : null;
        if (parsed?.b === mirrorHash(localText)) blindFallback = true;
      } catch (e) { /* no usable marker */ }
      try {
        const decoded = decodeStore(localText);
        adoptLoadedStore(decoded, JSON.stringify(decoded));
        toast('IndexedDB is unavailable, so Arbor is saving in localStorage. Large spaces may not save in this browser.');
      } catch (e) {
        recovery = { text: localText, primaryText: localText };
        hasSaved = true;
      }
    } else if (localError) {
      recovery = { text: undefined, primaryText: undefined };
    } else {
      // No mirror either: this session cannot see any IndexedDB spaces
      // (e.g. a large store with no mirror), so its saves are marked
      // blind and adoption later adds rather than deletes (board #624).
      blindFallback = true;
      store = emptyStore();
      baseline = JSON.stringify(store);
      space = store.spaces[store.currentId];
      hasSaved = false;
      recovery = null;
      toast('IndexedDB is unavailable, so Arbor is saving in localStorage. Large spaces may not save in this browser.');
    }
    return;
  }
  if (localText !== null) {
    // Pre-#612 store (or an older version's write before any migration):
    // migrate it to IndexedDB, keeping the localStorage mirror.
    let decoded;
    try { decoded = decodeStore(localText); } catch (e) {
      recovery = { text: localText, primaryText: null, localText };
      hasSaved = true;
      return;
    }
    adoptLoadedStore(decoded, JSON.stringify(decoded));
    try {
      // Migrate under the store Web Lock and re-read inside it: another
      // tab may have migrated and edited while this tab was booting,
      // and persisting the stale localText would overwrite its primary
      // (board #624). Reconcile with whatever is current instead.
      const migrate = async () => {
        const record = await dbGet(STORE_IDB_KEY);
        const primaryText = record == null ? null
          : typeof record.text === 'string' ? record.text : '';
        if (primaryText !== null) {
          let primary;
          try { primary = decodeStore(primaryText); } catch (e) {
            recovery = { text: primaryText, primaryText,
              copy: { text: localText, saved: Date.now() } };
            hasSaved = true;
            return;
          }
          adoptLoadedStore(primary, JSON.stringify(primary));
          const externals = externalLocalStores(primaryText);
          if (externals.length) {
            for (const external of externals) {
              adoptExternalStore(external.decoded, JSON.parse(baseline), external.only);
            }
            space = store.spaces[store.currentId];
            pendingStorePersist = true;
          } else {
            let mirror = null;
            try { mirror = localStorage.getItem(STORE_KEY); } catch (e) { /* ignore */ }
            if (mirror === null) mirrorStore(primaryText, primary);
            rememberStore(primaryText);
          }
          return;
        }
        let freshLocal = null;
        try { freshLocal = localStorage.getItem(STORE_KEY); } catch (e) { /* keep localText */ }
        if (freshLocal !== null && freshLocal !== localText) {
          try { decoded = decodeStore(freshLocal); } catch (e) {
            recovery = { text: freshLocal, primaryText: null, localText: freshLocal };
            hasSaved = true;
            return;
          }
          localText = freshLocal;
          adoptLoadedStore(decoded, JSON.stringify(decoded));
        }
        await persistStore(localText);
        // Per-tab journals beside the mirror adopt on the boot save.
        if (externalLocalStores(localText).some(external => external.journalKey)) {
          pendingStorePersist = true;
        }
      };
      if (navigator.locks) await navigator.locks.request(STORE_KEY, migrate);
      else await migrate();
    } catch (e) {
      storeBackend = 'local';
      toast('Arbor could not move your spaces to IndexedDB, so it is saving in localStorage. Large spaces may not save in this browser.');
    }
    return;
  }
  if (!localError) {
    // No primary and no mirror, but a per-tab journal may be the only
    // saved data (first visit closed before the initial IndexedDB
    // write landed, board #624). Its full snapshot is the store; the
    // boot save persists it and removes the journal keys.
    const journals = externalLocalStores(null).filter(external => external.journalKey);
    if (journals.length) {
      adoptLoadedStore(journals[0].decoded, JSON.stringify(journals[0].decoded));
      for (const journal of journals.slice(1)) {
        adoptExternalStore(journal.decoded, JSON.parse(baseline), journal.only);
      }
      space = store.spaces[store.currentId];
      hasSaved = false;   // primary is still missing until the boot save
      pendingStorePersist = true;
      return;
    }
  }
  if (localError) {
    // localStorage blocked but IndexedDB works and is empty: start fresh
    // in IndexedDB; only the mirror/theme hint are unavailable.
    store = emptyStore();
    baseline = JSON.stringify(store);
    space = store.spaces[store.currentId];
    hasSaved = false;
    recovery = null;
    return;
  }
  const copy = await localCopy().catch(() => null);
  if (copy) {
    recovery = { text: null, primaryText: null, copy };
    hasSaved = true;
    return;
  }
  store = emptyStore();
  baseline = JSON.stringify(store);
  space = store.spaces[store.currentId];
  hasSaved = false;
  recovery = null;
}

/* ---------- Local recovery ----------
   Keep a single readable snapshot beside the primary store. Do not touch
   the backup directory or the damaged record while the recovery dialog
   is open. */
const COPY_KEY = 'lastGood';
let copyWarning = false;
function rememberStore(text) {
  dbSet(COPY_KEY, { text, saved: Date.now() }).catch(() => {
    if (!copyWarning) toast('Local recovery copy unavailable. Download a backup to keep your notes safe.');
    copyWarning = true;
  });
}
async function localCopy() {
  const copy = await dbGet(COPY_KEY);
  if (copy) decodeStore(copy.text);
  return copy;
}
async function showRecovery() {
  finishUnlock();
  closeShare();
  closeSearch();
  historyDialog.close();
  trashDialog.close();
  clearTimeout(saveTimer);
  clearTimeout(backupTimer);
  backupState = 'off';
  pauseDrive();
  leaveSpace();
  const dialog = $('#recovery');
  if (!dialog.open) dialog.showModal();
  $('#recoverRaw').hidden = typeof recovery.text !== 'string';
  if (recovery.text === undefined) {
    $('#recoveryReason').textContent = 'Browser storage is unavailable. Allow site storage and try again. Editing and backups are paused.';
  } else if (recovery.text === null) {
    $('#recoveryReason').textContent = 'Your main save is missing. Editing and backups are paused.';
  }
  try {
    const copy = recovery.copy || await localCopy();
    if (copy) {
      recovery.copy = copy;
      const count = decodeStore(copy.text).order.length;
      $('#recoveryInfo').textContent = 'Recovery copy · ' + count + (count === 1 ? ' space · ' : ' spaces · ') + new Date(copy.saved).toLocaleString();
      $('#recoverCopy').hidden = false;
      $('#recoverCopy').focus();
      return;
    }
  } catch (e) { /* A broken secondary copy must never replace the primary. */ }
  $('#recoveryInfo').textContent = 'No readable recovery copy was found. You can import an Arbor backup or a single space file.';
  $('#recoverEmpty').hidden = recovery.text === undefined;
}
async function replaceDamaged(text, action) {
  const restored = decodeStore(text);
  const count = restored.order.length;
  if (!confirm(action + ' (' + count + (count === 1 ? ' space' : ' spaces') +
    ')? This replaces the current browser save. Download the unreadable data first if you want to keep it.')) return;
  const replace = async () => {
    const expected = 'primaryText' in recovery ? recovery.primaryText : recovery.text;
    if (await readPrimaryStoreText().catch(() => undefined) !== expected
        || (recovery.localText !== undefined
          && localStorage.getItem(STORE_KEY) !== recovery.localText)) {
      throw new Error('The save changed in another tab. Choose Try again to reload it.');
    }
    // The chosen copy supersedes every journal revision present now:
    // left intact, boot would re-adopt them over it after the reload.
    // A journal rewritten or newly written during the persist await is
    // a genuinely concurrent edit and stays (board #624).
    const journals = journalEntries();
    await persistStore(text);
    retireJournals(journals);
  };
  if (navigator.locks) await navigator.locks.request(STORE_KEY, replace);
  else await replace();
  savedLocally();
  location.reload();
}
function recoveryError(e) {
  $('#recoveryError').textContent = 'Could not restore. ' + e.message;
}
$('#recovery').addEventListener('cancel', e => e.preventDefault());
$('#recoverRetry').onclick = () => location.reload();
$('#recoverCopy').onclick = () => replaceDamaged(recovery.copy.text, 'Restore this copy').catch(recoveryError);
$('#recoverEmpty').onclick = () => replaceDamaged(JSON.stringify(emptyStore()), 'Start over').catch(recoveryError);
$('#recoverRaw').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([recovery.text], { type: 'text/plain;charset=utf-8' }));
  a.download = 'Arbor unreadable save ' + new Date().toISOString().slice(0, 10) + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('#recoverFile').onclick = () => $('#recoveryFile').click();
$('#recoveryFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    let obj = await SpaceCodec.readFile(file);
    if (obj?.format === SEALED_FILE) {
      let bytes = obj.bytes;
      if (!bytes) bytes = unb64url(obj.data);   // older JSON envelope
      const plain = await requestUnlock(bytes, 'file');
      if (!plain) throw new Error('Unlock cancelled. Nothing was changed.');
      if (plain[0] === 0x42) {   // 'B': protected backup, same as normal opening
        obj = decodeBackupPayload(plain[1] ? await expandBytes(plain.subarray(2), 64 * 1024 * 1024) : plain.subarray(2));
      } else {
        obj = plain[0] === 0x7b ? JSON.parse(new TextDecoder().decode(plain))
          : decodeSpacePayload(plain[0] ? await expandBytes(plain.subarray(1), 64 * 1024 * 1024) : plain.subarray(1));
      }
    }
    let list;
    if (obj?.format === BACKUP_FORMAT && !(obj.version > 7)) list = obj.spaces;
    else if (obj?.format === SpaceCodec.FORMAT && !(obj.version > SpaceCodec.VERSION)) list = [obj.space];
    if (!Array.isArray(list) || !list.length) throw new Error('Choose a supported Arbor backup or space file.');
    if (list.length > CONFIG.importSpaces
        || list.reduce((k, raw) => k + (record(raw?.nodes) ? Object.keys(raw.nodes).length : 0), 0) > CONFIG.importNotes) {
      throw new Error('This backup is too large to restore here.');
    }
    const next = { ...emptyStore(), spaces: {}, order: [] };
    for (const raw of list) {
      if (!record(raw?.nodes) || !Object.values(raw.nodes).every(record)) throw new Error('A space is incomplete.');
      const s = withSettings(normalizeSpace(raw), raw.settings);
      if (Object.hasOwn(next.spaces, s.id)) throw new Error('The backup contains duplicate space IDs.');
      if (s.settings) {
        next.spaceThemes[s.id] = s.settings.theme;
        if (s.settings.autoTidy) next.autoTidy[s.id] = true;
        delete s.settings;
      }
      next.spaces[s.id] = s;
      next.order.push(s.id);
    }
    if (Array.isArray(obj.folders)) {
      const seenFolders = new Set();
      next.folders = obj.folders.filter(f => record(f) && typeof f.id === 'string' && !seenFolders.has(f.id) && seenFolders.add(f.id))
        .map(f => ({ id: f.id, name: String(f.name || 'Folder') }));
      const ids = new Set(next.folders.map(f => f.id));
      for (const id of next.order) if (ids.has(obj.spaceFolders?.[id])) next.spaceFolders[id] = obj.spaceFolders[id];
    }
    next.currentId = next.order[0];
    await replaceDamaged(JSON.stringify(next), 'Restore from this file');
  } catch (e) { recoveryError(e); }
};
