// Automatic backup, Recently Deleted, version history, recovery, restore.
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
   appears after a week without a backup.
   store.backup = { folder, files: { spaceId: fileName }, last, since,
                    drive?: { folderId, last,
                              files: { spaceId: { id, name, modifiedTime, size, md5Checksum } },
                              declined?: { fileId: { spaceId, modifiedTime, size, md5Checksum } } } }
   Connecting Drive first checks the cloud save: a differing save from
   another device asks Use cloud save / Keep local save / Cancel before
   anything is overwritten. Declined cloud files are remembered by
   metadata so the question only returns when they change. */
const BACKUP_FORMAT = 'arbor-backup';
const canPickFolder = typeof showDirectoryPicker === 'function' && isSecureContext;
// The owner's Google Cloud OAuth web client ID. It is a public identifier,
// safe to commit; never put a client secret in this file.
const GOOGLE_DRIVE_CLIENT_ID = '493822775630-i4hk9d7es6je0kq1v8k5c8sqosenpmaq.apps.googleusercontent.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
var backupDir = null, backupState = 'off', backupTimer = null, backupBusy = false, backupFailed = false, backupPending = false;   // var: save() may run before this point
var driveState = 'off', driveToken = null, driveTokenExpiry = 0, driveFailed = false, drivePending = false, driveExpiryTimer = null;   // var: syncStore may run before this point
var backupReminder = false;   // weekly download reminder, shown in the top bar
const backupWritten = new Map();   // spaceId -> file contents written this visit
const driveWritten = new Map();   // same, for Google Drive
let gisPromise = null;

function arborDb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('arbor', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode), req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => { open.result.close(); resolve(req && req.result); };
      tx.onabort = tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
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
function openStats() {
  const st = spaceStats();
  $('#statsSpace').textContent = space.name;
  const rows = [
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

/* ---------- Local recovery ----------
   Keep a single readable snapshot outside localStorage. Do not touch the
   backup directory or the damaged record while the recovery dialog is open. */
const COPY_KEY = 'lastGood';
let copyWarning = false;
function rememberStore(text) {
  dbSet(COPY_KEY, { text, saved: Date.now() }).catch(() => {
    if (!copyWarning) toast('Local recovery copy unavailable. Download a backup to keep your notes safe.');
    copyWarning = true;
  });
}
function persistStore(text) {
  decodeStore(text);
  localStorage.setItem(STORE_KEY, text);
  hasSaved = true;
  rememberStore(text);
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
  if (driveState === 'on') driveState = 'paused';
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
  const replace = () => {
    if (localStorage.getItem(STORE_KEY) !== recovery.text) {
      throw new Error('The save changed in another tab. Choose Try again to reload it.');
    }
    persistStore(text);
  };
  if (navigator.locks) await navigator.locks.request(STORE_KEY, replace);
  else replace();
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

function backupFileName(s) {
  const base = (s.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70) || 'Untitled space';
  // Hash the whole ID: an 8-char prefix collides for imported sequential IDs.
  let h = 0x811c9dc5;
  for (const ch of String(s.id)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${base} (${h.toString(16).padStart(8, '0')})${SpaceCodec.FILE_EXT}`;
}
function driveConfigured() { return !!store.backup.drive?.folderId; }
function driveTokenValid() { return !!driveToken && Date.now() < driveTokenExpiry - 30000; }
function pauseDrive() {
  driveToken = null;
  driveTokenExpiry = 0;
  clearTimeout(driveExpiryTimer);
  if (driveConfigured()) driveState = 'paused';
  updateBackupStatus();
}
function scheduleBackup() {
  if (recovery) return;
  if (driveState === 'on' && !driveTokenValid()) pauseDrive();
  const folderOn = backupState === 'on', driveOn = driveState === 'on';
  if (!folderOn && !driveOn) return;
  if (folderOn) backupPending = true;
  if (driveOn) drivePending = true;
  updateBackupStatus();
  clearTimeout(backupTimer);
  backupTimer = setTimeout(runBackup, 3000);
}
function updateBackupStatus() {
  const el = $('#backupStatus');
  const show = (icon, label, title, warn = false) => {
    el.querySelector('.backup-icon').textContent = icon;
    el.querySelector('.backup-label').textContent = label;
    el.title = title;
    el.setAttribute('aria-label', label + '. ' + title);
    el.classList.toggle('warn', warn);
    el.hidden = preview || !!recovery;
  };
  const folderOn = backupState === 'on', driveOn = driveState === 'on';
  if (driveState === 'connecting') {
    show('☁', 'Connecting', 'Checking the Google Drive save before backing up.');
    return;
  }
  const destinations = [folderOn && `“${store.backup.folder}”`, driveOn && 'Google Drive'].filter(Boolean).join(' and ');
  const failed = [backupState === 'error' ? `the computer folder “${store.backup.folder}” is gone`
      : folderOn && backupFailed && `the last backup to “${store.backup.folder}” failed`,
    driveOn && driveFailed && 'the last backup to Google Drive failed'].filter(Boolean);
  const paused = [backupState === 'paused' && `backups to “${store.backup.folder}” are paused until you allow the folder again`,
    driveState === 'paused' && 'Google Drive backup is paused until you reconnect'].filter(Boolean);
  if (failed.length) {
    show('!', 'Backup failed', `Backup failed: ${failed.join('; ')}. Click for backup options.`, true);
  } else if (paused.length) {
    show('!', 'Backup paused', `Backup paused: ${paused.join('; ')}.` +
      (destinations ? ` Still backing up to ${destinations}.` : '') + ' Click for backup options.', true);
  } else if ((folderOn && backupPending) || (driveOn && drivePending)) {
    show('☁', 'Backing up', `Saving changes to ${destinations}…`);
  } else if (folderOn || driveOn) {
    show('✓', 'Backed up', `Backing up to ${destinations}: each space is saved there a few seconds after you change it. Click for backup options.`);
  } else if (backupReminder) {
    show('☁', 'Download backup', 'Your notes live only in this browser and haven’t been backed up for a week. Click for backup options.', true);
  } else {
    show('☁', 'Back up', 'Your notes live only in this browser. Click to back them up automatically to a computer folder or Google Drive.');
  }
}
$('#backupStatus').onclick = () => {
  const r = $('#backupStatus').getBoundingClientRect();
  openBackupMenu(r.left, r.bottom + 6);
};
function pauseBackup() {
  backupState = 'paused';
  updateBackupStatus();
}
async function runBackup() {
  // Tabs can edit different spaces, but all write to the same destinations.
  if (navigator.locks) return navigator.locks.request(STORE_KEY + '.backup', writeBackup);
  return writeBackup();
}
async function writeBackup() {
  if (recovery || backupBusy) { if (!recovery && backupBusy) scheduleBackup(); return; }
  if (driveState === 'on' && !driveTokenValid()) pauseDrive();
  if (backupState !== 'on' && driveState !== 'on') return;
  backupBusy = true;
  try {
    await saveNow();   // adopt destination changes made in another tab first
    if (recovery) return;
    if (backupState === 'on' && backupDir) await writeFolderBackup();
    if (driveState === 'on' && driveTokenValid()) await writeDriveBackup();
    else if (driveState === 'on') pauseDrive();
  } finally {
    backupBusy = false;
    updateBackupStatus();
  }
}
async function writeFolderBackup() {
  try {
    if (await backupDir.queryPermission({ mode: 'readwrite' }) !== 'granted') { pauseBackup(); return; }
    const files = store.backup.files || (store.backup.files = {});
    let wrote = false;
    for (const id of store.order) {
      if (recovery) return;
      const s = store.spaces[id], json = JSON.stringify(SpaceCodec.encode(s), null, 1), name = backupFileName(s);
      if (backupWritten.get(id) === json && files[id] === name) continue;
      // Write beside the target and move over it, so a failed write cannot
      // truncate the previous good backup. Fall back where move is absent.
      const bytes = await SpaceCodec.fileBytes(s);
      const tmp = await backupDir.getFileHandle(name + '.tmp', { create: true });
      const out = await tmp.createWritable();
      await out.write(bytes);
      await out.close();
      if (tmp.move) await tmp.move(name);
      else {
        const direct = await (await backupDir.getFileHandle(name, { create: true })).createWritable();
        await direct.write(bytes);
        await direct.close();
        await backupDir.removeEntry(name + '.tmp').catch(() => {});
      }
      if (files[id] && files[id] !== name) await backupDir.removeEntry(files[id]).catch(() => {});   // the space was renamed
      files[id] = name;
      backupWritten.set(id, json);
      wrote = true;
    }
    for (const id of Object.keys(files)) if (!store.spaces[id]) delete files[id];   // deleted spaces keep their last file
    backupFailed = false; backupPending = false;   // every intended file completed
    if (wrote) store.backup.last = Date.now();
    await saveNow(); updateBackupStatus();
  } catch (e) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') pauseBackup();
    else if (e.name === 'NotFoundError') { backupState = 'error'; backupFailed = true; backupPending = false; updateBackupStatus(); toast(`The backup folder “${store.backup.folder}” is gone. Choose another from Back up.`); }
    else { backupFailed = true; backupPending = false; updateBackupStatus(); toast('Computer backup failed: ' + e.message); }
  }
}
async function chooseBackupFolder() {
  let dir;
  try { dir = await showDirectoryPicker({ id: 'arbor-backup', mode: 'readwrite', startIn: 'documents' }); }
  catch (e) { if (e.name !== 'AbortError') toast('Could not use that folder: ' + e.message); return; }
  backupDir = dir;
  backupState = 'on';
  backupFailed = false; backupPending = true;
  backupWritten.clear();
  store.backup = { ...store.backup, folder: dir.name, files: {} };
  backupReminder = false;
  saveNow();
  dbSet('backupDir', dir).catch(() => toast('This browser could not remember the folder; you may need to choose it again next time.'));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  await runBackup();
  updateBackupStatus();
}
async function resumeBackup() {
  if (!backupDir) return chooseBackupFolder();
  try {
    if (await backupDir.requestPermission({ mode: 'readwrite' }) !== 'granted') { toast('Backups stay paused.'); return; }
  } catch (e) { toast('Could not reach the backup folder: ' + e.message); return; }
  backupState = 'on';
  backupPending = true;
  await runBackup();
  updateBackupStatus();
}
function stopBackup() {
  const folder = store.backup.folder;
  backupDir = null;
  backupState = 'off';
  backupFailed = false; backupPending = false;
  if (driveState !== 'on') clearTimeout(backupTimer);
  store.backup = { ...store.backup, folder: null, files: {}, since: Date.now() };
  saveNow();
  updateBackupStatus();
  dbDelete('backupDir').catch(() => {});
  toast(`Computer backup is off. The files already in “${folder}” stay there.`);
}

/* ---------- Google Drive backup ----------
   drive.file scope only: Arbor can see and change just the folder and
   files it creates, never the rest of the user's Drive. */
function loadGoogleIdentity() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = () => window.google?.accounts?.oauth2 ? resolve() : reject(new Error('Google sign-in did not load.'));
      script.onerror = () => reject(new Error('Google sign-in could not be loaded. Check your connection and try again.'));
      document.head.append(script);
    }).catch(e => { gisPromise = null; throw e; });
  }
  return gisPromise;
}
async function connectDrive() {
  if (recovery) return;
  if (preview || watching) { toast('Close the preview or take over editing before connecting Google Drive backup.'); return; }
  if (driveState === 'connecting') return;
  if (!GOOGLE_DRIVE_CLIENT_ID) {
    toast('Google Drive backup isn’t set up yet: the site owner still has to add a Google OAuth client ID.');
    return;
  }
  let client;
  try {
    await loadGoogleIdentity();
    client = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_DRIVE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: async response => {
        if (response.error || !response.access_token ||
            (google.accounts.oauth2.hasGrantedAllScopes &&
             !google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE))) {
          toast('Google Drive sign-in failed. Backups are unchanged.');
          return;
        }
        driveToken = response.access_token;
        driveTokenExpiry = Date.now() + (response.expires_in || 3600) * 1000;
        clearTimeout(driveExpiryTimer);
        driveExpiryTimer = setTimeout(pauseDrive, Math.max(0, driveTokenExpiry - Date.now() - 30000));
        driveState = 'connecting';
        driveFailed = false; drivePending = true;
        backupReminder = false;
        updateBackupStatus();
        try {
          await connectDriveAfterSignIn();
        } catch (e) {
          drivePending = false;
          if (e.status === 401) {
            driveToken = null; driveTokenExpiry = 0; clearTimeout(driveExpiryTimer);
            if (driveState === 'connecting') driveState = 'paused';
            updateBackupStatus();
            toast('Google Drive backup paused. Reconnect from Back up.');
          } else {
            if (driveState === 'connecting') driveState = 'paused';
            driveFailed = true; updateBackupStatus();
            toast('Google Drive backup failed: ' + e.message);
          }
        }
      },
      error_callback: error => {
        toast(error?.type === 'popup_closed' || error?.type === 'popup_failed_to_open'
          ? 'Google Drive sign-in was cancelled. Backups are unchanged.'
          : 'Google Drive sign-in failed. Backups are unchanged.');
      },
    });
    client.requestAccessToken({ prompt: driveConfigured() ? '' : 'consent' });
  } catch (e) {
    toast(e.message || 'Google Drive sign-in failed. Backups are unchanged.');
  }
}
function stopDriveBackup() {
  driveToken = null;
  driveTokenExpiry = 0;
  clearTimeout(driveExpiryTimer);
  driveState = 'off';
  driveFailed = false; drivePending = false;
  driveWritten.clear();
  if (backupState !== 'on') clearTimeout(backupTimer);
  store.backup = { ...store.backup, since: Date.now() };
  delete store.backup.drive;
  saveNow();
  updateBackupStatus();
  toast('Google Drive backup is off. The files already in the Arbor folder in Google Drive stay there.');
}
async function driveFetch(path, options = {}) {
  const response = await fetch('https://www.googleapis.com' + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + driveToken, ...(options.headers || {}) },
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { /* reported below */ }
  if (!response.ok) {
    const error = new Error(data?.error?.message || 'Google Drive returned ' + response.status + '.');
    error.status = response.status;
    throw error;
  }
  return data;
}
function driveMeta(file) {
  const meta = { id: file.id, name: file.name };
  if (file.modifiedTime) meta.modifiedTime = file.modifiedTime;
  if (file.size !== undefined && file.size !== null) meta.size = String(file.size);
  if (file.md5Checksum) meta.md5Checksum = file.md5Checksum;
  return meta;
}
function driveMetaSame(a, b) {
  return !!a && !!b && a.id === b.id && !!a.modifiedTime &&
    a.modifiedTime === b.modifiedTime && String(a.size ?? '') === String(b.size ?? '') &&
    (a.md5Checksum || '') === (b.md5Checksum || '');
}
function canonValue(v) {
  if (Array.isArray(v)) return '[' + v.map(canonValue).join(',') + ']';
  if (record(v)) return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonValue(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function spaceContentKey(s, settings) {
  // Both sides are already normalized (local store / SpaceCodec.decode).
  return canonValue([s.name, s.rootId, s.nodes,
    (s.oppositions || []).map(p => [...p].sort()).sort(), cleanTieNotes(s),
    settings || shareSettings(s)]);
}
async function downloadDriveSpace(file) {
  const response = await fetch('https://www.googleapis.com/drive/v3/files/' +
    encodeURIComponent(file.id) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + driveToken },
  });
  if (!response.ok) {
    const error = new Error('Google Drive returned ' + response.status + '.');
    error.status = response.status;
    throw error;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    if (bytes.length > 64 * 1024 * 1024) throw new Error('This space file is too large.');
    const obj = isBinaryFile(bytes) ? await readBinaryFile(bytes)
      : JSON.parse(new TextDecoder().decode(bytes));
    const space = SpaceCodec.decode(obj);
    if (!record(space.nodes) || space.id !== file.appProperties?.arborSpaceId) {
      throw new Error('This space file is damaged.');
    }
    return space;
  } catch (e) {
    e.invalid = true;   // decode/validation only; network/HTTP errors abort instead
    throw e;
  }
}
async function listDriveFiles(folderId) {
  const query = `'${folderId}' in parents and trashed = false ` +
    "and appProperties has { key = 'arborBackupFile' and value = '1' }";
  // shortcut: first 1,000 files only; paginate if a folder ever holds more.
  const found = await driveFetch('/drive/v3/files?' + new URLSearchParams({
    q: query, orderBy: 'createdTime', pageSize: '1000', spaces: 'drive',
    fields: 'files(id,name,createdTime,modifiedTime,size,md5Checksum,appProperties)',
  }));
  return found.files || [];
}
/* Inspect the cloud save without changing anything. Downloads only files
   this device cannot already account for (unknown, changed, or known by ID
   from before metadata tracking), and validates them before any choice. */
async function prepareDriveConnect(folderId, cloudFiles, previous) {
  const sameFolder = previous?.folderId === folderId;
  const known = new Map(), declined = sameFolder && record(previous.declined) ? previous.declined : {};
  if (sameFolder && record(previous.files)) {
    for (const [spaceId, entry] of Object.entries(previous.files)) {
      if (entry?.id) known.set(entry.id, { spaceId, ...entry });
    }
  }
  const groups = new Map(), invalid = [], declinedFiles = [], duplicates = [];
  for (const file of cloudFiles) {
    const spaceId = file.appProperties?.arborSpaceId;
    if (!spaceId || typeof spaceId !== 'string') { invalid.push({ file, spaceId: null }); continue; }
    if (!groups.has(spaceId)) groups.set(spaceId, []);
    groups.get(spaceId).push(file);
  }
  const entries = [];
  for (const [spaceId, files] of groups) {
    files.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
    const file = files[0];
    duplicates.push(...files.slice(1).map(f => ({ file: f, spaceId })));
    const local = store.spaces[spaceId];
    const wasDeclined = declined[file.id] && driveMetaSame(declined[file.id], file) && !local;
    const knownEntry = known.get(file.id);
    if (sameFolder && local && knownEntry?.spaceId === spaceId && driveMetaSame(knownEntry, file)) {
      entries.push({ file, spaceId, known: true, differing: false, cloudOnly: false });
      continue;
    }
    let cloud;
    try {
      cloud = await downloadDriveSpace(file);
    } catch (e) {
      if (!e.invalid) throw e;
      // A declined damaged file stays declined; a new one is reported.
      if (wasDeclined) declinedFiles.push({ file, spaceId });
      else invalid.push({ file, spaceId });
      continue;
    }
    const differing = !local ||
      spaceContentKey(local) !== spaceContentKey(cloud, cloud.settings);
    entries.push({ file, spaceId, space: cloud, differing, cloudOnly: !local,
                   declined: !!wasDeclined });
  }
  const valid = entries;
  const counts = {
    cloud: valid.length,
    differing: valid.filter(e => e.differing && !e.cloudOnly).length,
    cloudOnly: valid.filter(e => e.cloudOnly).length,
    localOnly: store.order.filter(id => !groups.has(id)).length,
    invalid: invalid.length,
  };
  return { folderId, previous, sameFolder, entries, invalid, declinedFiles, duplicates, counts,
           // Declined cloud-only spaces alone never re-ask; if another change
           // opens the dialog, they are counted and Use cloud adds them.
           needsDialog: entries.some(e => !e.declined && (e.differing || e.cloudOnly)) ||
             counts.invalid > 0 };
}
function buildDriveConfig(prep, choice) {
  const files = {}, declined = {};
  const decline = ({ file, spaceId }) => {
    declined[file.id] = { spaceId, ...driveMeta(file) };
    delete declined[file.id].name;
  };
  prep.declinedFiles.forEach(decline);
  prep.duplicates.forEach(decline);
  for (const item of prep.invalid) {
    if (item.spaceId && store.spaces[item.spaceId]) files[item.spaceId] = driveMeta(item.file);
    else decline(item);
  }
  for (const entry of prep.entries) {
    if (entry.cloudOnly && (choice === 'local' || (choice === 'adopt' && entry.declined))) decline(entry);
    else files[entry.spaceId] = driveMeta(entry.file);
  }
  if (prep.sameFolder && record(prep.previous.files)) {
    // A local space whose file vanished from Drive keeps its entry, so the
    // next upload recreates it (404 path in writeDriveBackup).
    for (const id of store.order) {
      if (!files[id] && prep.previous.files[id]?.id &&
          !prep.entries.some(e => e.spaceId === id) &&
          !prep.invalid.some(i => i.spaceId === id)) files[id] = prep.previous.files[id];
    }
  }
  const config = { folderId: prep.folderId, files, last: prep.sameFolder ? prep.previous.last || null : null };
  if (Object.keys(declined).length) config.declined = declined;
  return config;
}
const driveConflictDialog = $('#driveConflictDialog');
let driveConflictResolve = null;
function askDriveConflict(prep) {
  const c = prep.counts, plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  $('#driveConflictText').textContent =
    `Google Drive already has a save with ${plural(c.cloud, 'space', 'spaces')}. ` +
    `${plural(c.differing, 'space matches', 'spaces match')} this device but differ, ` +
    `${plural(c.cloudOnly, 'space is', 'spaces are')} only in Google Drive, and ` +
    `${plural(c.localOnly, 'space is', 'spaces are')} only on this device.` +
    (c.invalid ? ` ${plural(c.invalid, 'cloud file is', '`cloud file is', 'cloud files are')} damaged or too large and will be skipped.` : '');
  $('#driveConflictDetail').textContent =
    'Use cloud save replaces the differing spaces on this device and adds the ' +
    'cloud-only spaces; spaces only on this device stay and are then backed up. ' +
    'Keep local save uploads this device over the matching Google Drive files; ' +
    'cloud-only spaces stay in Google Drive. Nothing changes until you choose.';
  return new Promise(resolve => {
    driveConflictResolve = resolve;
    driveConflictDialog.showModal();
    $('#driveConflictCancel').focus();
  });
}
function settleDriveConflict(choice) {
  if (driveConflictDialog.open) driveConflictDialog.close();
  const resolve = driveConflictResolve;
  driveConflictResolve = null;
  if (resolve) resolve(choice);
}
$('#driveConflictCancel').onclick = () => settleDriveConflict('cancel');
$('#driveConflictLocal').onclick = () => settleDriveConflict('local');
$('#driveConflictCloud').onclick = () => settleDriveConflict('cloud');
driveConflictDialog.addEventListener('close', () => settleDriveConflict('cancel'));
async function connectDriveAfterSignIn() {
  await saveNow();   // adopt another tab's spaces/config before deciding
  if (preview || watching || recovery) throw new Error('Close the preview or take over editing first.');
  const previous = store.backup.drive ? JSON.parse(JSON.stringify(store.backup.drive)) : null;
  const backupPrint = JSON.stringify(store.backup.drive || null);
  const spacesPrint = JSON.stringify([store.order, store.spaces]);
  const unchanged = async (spacesToo) => {
    await saveNow();
    return driveState === 'connecting' && driveTokenValid() &&
      JSON.stringify(store.backup.drive || null) === backupPrint &&
      (!spacesToo || JSON.stringify([store.order, store.spaces]) === spacesPrint);
  };
  const abortChanged = () => {
    drivePending = false;
    if (driveState === 'connecting') driveState = driveConfigured() ? 'paused' : 'off';
    updateBackupStatus();
    toast('Backup settings changed in another tab. Reconnect Google Drive to try again.');
  };
  const query = "mimeType = 'application/vnd.google-apps.folder' and trashed = false " +
    "and appProperties has { key = 'arborBackupFolder' and value = '1' }";
  const found = await driveFetch('/drive/v3/files?' + new URLSearchParams({
    q: query, fields: 'files(id,name,createdTime)', orderBy: 'createdTime', pageSize: '100', spaces: 'drive',
  }));
  const folders = found.files || [];
  let folderId = folders.some(f => f.id === previous?.folderId) ? previous.folderId : folders[0]?.id;
  if (!folderId) {
    const created = await driveFetch('/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Arbor', mimeType: 'application/vnd.google-apps.folder',
        appProperties: { arborBackupFolder: '1' } }),
    });
    folderId = created.id;
    if (!await unchanged(false)) return abortChanged();
    store.backup = { ...store.backup, drive: { folderId, files: {}, last: null } };
    driveWritten.clear();
    driveState = 'on';
    await saveNow();
    await runBackup();
    return;
  }
  const prep = await prepareDriveConnect(folderId, await listDriveFiles(folderId), previous);
  if (!prep.needsDialog) {
    if (!await unchanged(false)) return abortChanged();
    store.backup = { ...store.backup, drive: buildDriveConfig(prep, 'adopt') };
    for (const e of prep.entries) {
      if (e.space && !e.differing) driveWritten.set(e.spaceId, JSON.stringify(SpaceCodec.encode(store.spaces[e.spaceId]), null, 1));
    }
    driveState = 'on';
    await saveNow();
    await runBackup();
    return;
  }
  const choice = await askDriveConflict(prep);
  if (choice === 'cancel') {
    driveToken = null; driveTokenExpiry = 0; clearTimeout(driveExpiryTimer);
    drivePending = false;
    await saveNow();
    driveState = driveConfigured() ? 'paused' : 'off';
    updateBackupStatus();
    toast(driveConfigured()
      ? 'Google Drive backup stays paused. Nothing was changed.'
      : 'Google Drive backup is not connected. Nothing was changed.');
    return;
  }
  if (!await unchanged(true)) return abortChanged();
  if (choice === 'cloud') {
    // Keep the replaced local versions in version history before applying.
    for (const e of prep.entries) {
      const prior = store.spaces[e.spaceId];
      if (e.space && prior && e.differing) {
        await recordVersion({ ...prior, settings: shareSettings(prior) }, e.space, true);
      }
    }
    if (!await unchanged(true)) return abortChanged();
    const currentReplaced = prep.entries.some(e => e.space && e.differing && e.spaceId === store.currentId);
    pendingEdits();
    for (const e of prep.entries) {
      if (!e.space) continue;
      const settings = e.space.settings;
      delete e.space.settings;
      store.spaces[e.spaceId] = e.space;
      if (!store.order.includes(e.spaceId)) store.order.push(e.spaceId);
      if (e.cloudOnly) delete store.spaceFolders[e.spaceId];
      importSettings(e.spaceId, settings);
      driveWritten.set(e.spaceId, JSON.stringify(SpaceCodec.encode(e.space), null, 1));
    }
    store.backup = { ...store.backup, drive: buildDriveConfig(prep, 'cloud') };
    driveState = 'on';
    if (currentReplaced) {
      space = store.spaces[store.currentId];
      loadSpaceView();
    }
    await saveNow();
    await runBackup();
    toast(`Using the Google Drive save: ${prep.counts.differing} replaced, ` +
      `${prep.counts.cloudOnly} added, ${prep.counts.localOnly} kept from this device.` +
      (prep.counts.invalid ? ` ${prep.counts.invalid} damaged or oversized cloud file${prep.counts.invalid === 1 ? ' was' : 's were'} skipped.` : ''));
    return;
  }
  // Keep local save.
  store.backup = { ...store.backup, drive: buildDriveConfig(prep, 'local') };
  for (const e of prep.entries) if (e.differing) driveWritten.delete(e.spaceId);
  driveState = 'on';
  await saveNow();
  await runBackup();
  toast('Keeping this device’s save. Google Drive files for matching spaces will be overwritten.');
}
async function uploadDriveFile(spaceId, name, bytes, fileId) {
  // shortcut: multipart upload, which Google recommends under 5 MB; switch
  // to resumable uploads if a space file grows past that.
  const boundary = 'arbor-' + Math.random().toString(36).slice(2);
  const metadata = fileId ? { name, trashed: false }
    : { name, parents: [store.backup.drive.folderId], mimeType: 'application/octet-stream',
        appProperties: { arborBackupFile: '1', arborSpaceId: spaceId } };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
  return driveFetch('/upload/drive/v3/files' + (fileId ? '/' + encodeURIComponent(fileId) : '') +
    '?uploadType=multipart&fields=id,name,modifiedTime,size,md5Checksum', {
    method: fileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
    body,
  });
}
async function writeDriveBackup() {
  try {
    // Connecting goes through the conflict check; never adopt a folder here.
    if (!driveConfigured()) { pauseDrive(); return; }
    const files = store.backup.drive.files || (store.backup.drive.files = {});
    let wrote = false;
    for (const id of store.order) {
      if (recovery || driveState !== 'on') return;
      const s = store.spaces[id], json = JSON.stringify(SpaceCodec.encode(s), null, 1), name = backupFileName(s);
      if (driveWritten.get(id) === json && files[id]?.id && files[id].name === name) continue;
      if (!files[id]?.id && store.backup.drive.declined) {
        // A space restored/imported after its cloud file was declined reuses
        // that file instead of creating a duplicate.
        const declinedId = Object.keys(store.backup.drive.declined)
          .find(fid => store.backup.drive.declined[fid].spaceId === id);
        if (declinedId) {
          files[id] = { id: declinedId, name: store.backup.drive.declined[declinedId].name || name };
          delete store.backup.drive.declined[declinedId];
        }
      }
      const bytes = await SpaceCodec.fileBytes(s);
      let uploaded;
      try {
        uploaded = await uploadDriveFile(id, name, bytes, files[id]?.id);
      } catch (e) {
        if (e.status !== 404 || !files[id]?.id) throw e;
        uploaded = await uploadDriveFile(id, name, bytes, null);   // deleted in Drive: recreate
      }
      if (driveState !== 'on') return;   // stopped while uploading
      files[id] = driveMeta({ ...uploaded, name: uploaded.name || name });
      driveWritten.set(id, json);
      wrote = true;
    }
    for (const id of Object.keys(files)) {
      if (store.spaces[id]) continue;
      // Deleted spaces keep their last file; remember it as declined so a
      // reconnect does not ask about it unless it changes or returns locally.
      if (files[id]?.id) {
        const declined = store.backup.drive.declined || (store.backup.drive.declined = {});
        declined[files[id].id] = { spaceId: id, ...files[id] };
        delete declined[files[id].id].name;
      }
      delete files[id];
    }
    driveFailed = false; drivePending = false;
    if (wrote && store.backup.drive) store.backup.drive.last = store.backup.last = Date.now();
    await saveNow(); updateBackupStatus();
  } catch (e) {
    if (e.status === 401) { pauseDrive(); toast('Google Drive backup paused. Reconnect from Back up.'); }
    else { driveFailed = true; drivePending = false; updateBackupStatus(); toast('Google Drive backup failed: ' + e.message); }
  }
}
// Export directly from memory, including edits the browser could not save.
function backupObject() {
  const spaces = store.order.map(id => SpaceCodec.encode(store.spaces[id]).space);
  const obj = { format: BACKUP_FORMAT, version: spaces.some(s => s.tieNotes && Object.keys(s.tieNotes).length) ? 7 : spaces.some(hasExtras) ? 6 : store.folders.length ? 5 : spaces.some(hasCollapsed) ? 4 : 3, created: Date.now(), spaces };
  if (store.folders.length) { obj.folders = store.folders; obj.spaceFolders = store.spaceFolders; }
  return obj;
}
function downloadProtectedBackup() {
  const dialog = $('#protectBackupDialog');
  $('#backupPassword').value = $('#backupPassword2').value = '';
  $('#protectBackupStatus').textContent = '';
  dialog.showModal();
  $('#backupPassword').focus();
}
$('#cancelProtectBackup').onclick = () => $('#protectBackupDialog').close();
$('#confirmProtectBackup').onclick = async () => {
  const password = $('#backupPassword').value;
  if (!password.trim()) { $('#protectBackupStatus').textContent = 'Enter a password.'; return; }
  if ($('#backupPassword2').value !== password) { $('#protectBackupStatus').textContent = 'Passwords do not match.'; return; }
  $('#protectBackupDialog').close();
  $('#backupPassword').value = $('#backupPassword2').value = '';
  try {
    const { bytes, compressed } = await compressBytes(encodeBackupPayload(backupObject()));
    const plain = new Uint8Array(bytes.length + 2);
    plain[0] = 0x42;   // 'B' marks a backup inside the sealed payload
    plain[1] = compressed ? 1 : 0;
    plain.set(bytes, 2);
    const sealed = await sealShare(plain, password, 'file');
    const out = new Uint8Array(8 + sealed.length);
    out.set(FILE_MAGIC);
    out[5] = 'P'.charCodeAt(0);
    out[6] = 1;
    out.set(sealed, 8);
    downloadBlob(new Blob([out], { type: 'application/octet-stream' }), 'Protected backup' + SpaceCodec.FILE_EXT);
    store.backup.last = Date.now();
    backupReminder = false;
    saveNow();
    updateBackupStatus();
    toast('Protected backup downloaded. Keep the password somewhere safe.');
  } catch (e) { toast('Could not create the protected backup: ' + e.message); }
};
async function downloadBackupFile() {
  const obj = backupObject();
  const bytes = await binaryFile('B', encodeBackupPayload(obj));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `Arbor backup ${new Date().toISOString().slice(0, 10)}${SpaceCodec.FILE_EXT}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$('#saveBackup').onclick = downloadBackupFile;
$('#retrySave').onclick = async e => {
  const button = e.currentTarget;
  button.disabled = true;
  const ok = await saveNow();
  button.disabled = false;
  if (ok) toast('Changes saved.');
  else $('#retryError').hidden = false;
};
async function downloadAllSpaces() {
  await downloadBackupFile();
  store.backup.last = Date.now();
  backupReminder = false;
  saveNow();
  updateBackupStatus();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const n = store.order.length;
  toast(`Downloaded a backup of ${n === 1 ? 'your space' : `all ${n} spaces`}. Open it with “Open a file” to restore.`);
}
/** A backup file: add its spaces, skipping ones that are already here unchanged. */
function restoreBackup(obj) {
  if (!Array.isArray(obj.spaces) || obj.spaces.length > CONFIG.importSpaces
      || obj.spaces.some(raw => !record(raw) || !record(raw.nodes))) {
    toast('This backup file is damaged.'); return;
  }
  if (obj.version > 7) { toast('This backup was made with a newer version of Arbor.'); return; }
  const noteCount = obj.spaces.reduce((k, raw) => k + Object.keys(raw.nodes).length, 0);
  if (noteCount > CONFIG.importNotes) { toast('This backup is too large to restore here.'); return; }
  // Validate everything before mutating, so a damaged entry is reported up
  // front instead of silently skipped mid-restore.
  const prepared = [], invalid = [];
  for (const raw of obj.spaces) {
    try {
      if (!Object.values(raw.nodes).every(record)) throw new Error('incomplete');
      prepared.push(withSettings(normalizeSpace(raw), raw.settings));
    } catch (e) { invalid.push(raw?.name || 'Untitled space'); }
  }
  if (invalid.length && !confirm(`${invalid.length} of ${obj.spaces.length} spaces in this backup are damaged and will be skipped (${invalid.join(', ')}). Restore the rest?`)) {
    toast('Restore cancelled.'); return;
  }
  if (!confirm(`Restore ${prepared.length === 1 ? '1 space' : prepared.length + ' spaces'} (${noteCount} notes) from this backup? Your current spaces stay; changed copies come back as “(from backup)”.`)) {
    toast('Restore cancelled.');
    return;
  }
  // Folders merge by ID, then by name, so restoring twice does not duplicate them.
  const folderMap = new Map();
  for (const f of Array.isArray(obj.folders) ? obj.folders : []) {
    if (!record(f) || typeof f.id !== 'string') continue;
    const name = String(f.name || 'Folder');
    let mine = store.folders.find(x => x.id === f.id) || store.folders.find(x => x.name === name);
    if (!mine) { mine = { id: uid(), name }; store.folders.push(mine); }
    folderMap.set(f.id, mine.id);
  }
  const fileSpace = (spaceId, rawId) => {
    const folderId = folderMap.get(obj.spaceFolders?.[rawId]);
    if (folderId) store.spaceFolders[spaceId] = folderId;
  };
  let added = 0, same = 0;
  for (const s of prepared) {
    const mine = store.spaces[s.id];
    const canon = o => JSON.stringify(o, Object.keys(o).sort());
    const canonNodes = nodes => Object.keys(nodes).sort().map(id => canon(nodes[id])).join('\n');
    if (mine && mine.name === s.name && mine.rootId === s.rootId
        && canonNodes(mine.nodes) === canonNodes(s.nodes)
        && JSON.stringify(mine.oppositions.map(p => [...p].sort()).sort()) === JSON.stringify(s.oppositions.map(p => [...p].sort()).sort())
        && JSON.stringify(cleanTieNotes(mine)) === JSON.stringify(cleanTieNotes(s))
        && (!s.settings || JSON.stringify(shareSettings(mine)) === JSON.stringify(s.settings))) { same++; continue; }
    const rawId = s.id;
    if (mine || !s.id) { s.id = uid(); s.name = (s.name || 'Untitled space') + ' (from backup)'; }
    importSettings(s.id, s.settings);
    delete s.settings;
    store.spaces[s.id] = s;
    store.order.push(s.id);
    fileSpace(s.id, rawId);
    added++;
  }
  if (added) pendingEdits();
  saveNow();
  scheduleBackup();
  if (!added) toast(same ? 'Everything in this backup is already here.' : 'This backup has no spaces in it.');
  else toast(`Restored ${added === 1 ? 'a space' : added + ' spaces'} from the backup; find ${added === 1 ? 'it' : 'them'} in the spaces menu.` + (same ? ` ${same} already matched.` : '') + (invalid.length ? ` ${invalid.length} damaged ${invalid.length === 1 ? 'space was' : 'spaces were'} skipped.` : ''));
}
function openBackupMenu(x, y) {
  const items = [{ label: 'Back up' }];
  if (!canPickFolder) items.push({ text: 'Computer folder', hint: 'Chrome or Edge', disabled: true, run: () => {} });
  else if (backupState === 'on') items.push(
    { text: `Computer folder “${store.backup.folder}”`, hint: backupFailed ? 'failed' : 'change', run: chooseBackupFolder },
    { text: 'Stop computer backup', run: stopBackup });
  else if (backupState === 'paused') items.push(
    { text: 'Resume computer backup', hint: store.backup.folder, run: resumeBackup },
    { text: 'Stop computer backup', run: stopBackup });
  else if (backupState === 'error') items.push(
    { text: 'Computer folder', hint: 'folder gone', run: chooseBackupFolder },
    { text: 'Stop computer backup', run: stopBackup });
  else items.push({ text: 'Computer folder', hint: 'choose', run: chooseBackupFolder });
  if (driveState === 'connecting') items.push(
    { text: 'Google Drive', hint: 'checking', disabled: true, run: () => {} });
  else if (driveState === 'on') items.push(
    { text: 'Google Drive', hint: driveFailed ? 'failed' : 'connected', run: connectDrive },
    { text: 'Stop Google Drive backup', run: stopDriveBackup });
  else if (driveState === 'paused') items.push(
    { text: 'Reconnect Google Drive', hint: 'paused', run: connectDrive },
    { text: 'Stop Google Drive backup', run: stopDriveBackup });
  else items.push({ text: 'Google Drive', hint: 'connect', run: connectDrive });
  items.push('-',
    { text: 'Download all spaces', run: downloadAllSpaces },
    { text: 'Download protected backup', run: downloadProtectedBackup });
  showMenu(items, x, y);
}
function backupMenuItems() {
  return [{ text: 'Back up', hint: '›', run: () => {
    const r = $('#topbar').getBoundingClientRect();
    openBackupMenu(r.left, r.bottom + 6);
  } }];
}
async function initBackup() {
  if (!store.backup.since) { store.backup.since = Date.now(); saveNow(); }
  if (canPickFolder && store.backup.folder) {
    try { backupDir = await dbGet('backupDir'); } catch (e) { backupDir = null; }
    if (backupDir) {
      let p = 'denied';
      try { p = await backupDir.queryPermission({ mode: 'readwrite' }); } catch (e) { /* treated as paused */ }
      if (p === 'granted') { backupState = 'on'; backupPending = true; }
      else backupState = 'paused';
    } else {
      store.backup.folder = null;   // the browser forgot the folder
    }
  }
  // The Drive token is memory-only, so a configured Drive backup always
  // starts paused in a new tab until the user reconnects.
  if (driveConfigured()) driveState = 'paused';
  // With neither destination set up, remind once a week to download a
  // backup, if there is something to lose.
  if (!store.backup.folder && !driveConfigured()) {
    const quiet = Date.now() - Math.max(store.backup.last || 0, store.backup.since || 0);
    const notes = store.order.reduce((k, id) => k + Object.keys(store.spaces[id].nodes).length, 0);
    if (quiet > 7 * 864e5 && notes > 0) {
      store.backup.since = Date.now();   // once a week at most
      saveNow();
      backupReminder = true;
    }
  }
  updateBackupStatus();
  if (backupState === 'on') runBackup();
}
