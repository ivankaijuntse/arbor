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
function openStats() {
  if (!advancedOn()) return;
  const st = spaceStats();
  $('#statsSpace').textContent = space.name;
  const usage = storageUsage();
  const fill = $('#storageMeterFill');
  fill.style.width = usage ? Math.min(100, usage.fraction * 100) + '%' : '0%';
  fill.classList.toggle('warn', !!usage && usage.fraction >= STORAGE_WARN);
  $('#storageMeter').setAttribute('aria-valuenow', usage ? Math.round(usage.fraction * 100) : 0);
  $('#storageNote').textContent = !usage ? 'Browser storage usage is unavailable.'
    : usage.fraction >= STORAGE_WARN
      ? `Browser storage is over 70% full (${storageEstimateText()}). Download a backup and consider removing spaces you no longer need.`
      : `Browser storage: ${storageEstimateText()} of the typical limit. Arbor warns at 70%.`;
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
  warnStorageFull();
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
  clearInterval(drivePollTimer);
  drivePollTimer = null;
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
    show('☁', 'Connecting', 'Checking Google Drive for changes before backing up.');
    refreshConnectPrompt();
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
    show('✓', 'Backed up', `Backing up to ${destinations}: each space is saved there a few seconds after you change it.` + (driveOn ? ' Google Drive is also checked for changes from other devices.' : '') + ' Click for backup options.');
  } else if (backupReminder) {
    show('☁', 'Download backup', 'Your notes live only in this browser and haven’t been backed up for a week. Click for backup options.', true);
  } else {
    show('☁', 'Back up', 'Your notes live only in this browser. Click to back them up automatically to a computer folder or Google Drive.');
  }
  refreshConnectPrompt();
}
/* ---------- Startup connect prompt ----------
   Decided once in initBackup from the destinations missing at startup;
   refresh only removes rows as destinations connect, so a mid-session
   pause or stop never pops the card up. Dismissal is remembered per
   destination; connecting clears it, so the next disconnect prompts
   again instead of staying silenced forever. */
function connectPromptDismissed() {
  try { return JSON.parse(localStorage.getItem(CONNECT_PROMPT_KEY)) || {}; } catch (e) { return {}; }
}
function saveConnectPromptDismissed(dismissed) {
  try { localStorage.setItem(CONNECT_PROMPT_KEY, JSON.stringify(dismissed)); } catch (e) { /* prompt may return next load */ }
}
function refreshConnectPrompt() {
  const el = $('#connectPrompt');
  if (!el) return;
  const dismissed = connectPromptDismissed();
  let cleared = false;
  for (const [dest, on] of [['folder', backupState === 'on'], ['drive', driveState === 'on']]) {
    if (on && dismissed[dest]) { delete dismissed[dest]; cleared = true; }
  }
  if (cleared) saveConnectPromptDismissed(dismissed);
  if (connectPrompt) {
    if (backupState === 'on') connectPrompt.delete('folder');
    if (driveState === 'on') connectPrompt.delete('drive');
    if (!connectPrompt.size) connectPrompt = null;
  }
  if (!connectPrompt || preview || watching || recovery) { el.hidden = true; return; }
  $('#connectFolderRow').hidden = !connectPrompt.has('folder');
  if (connectPrompt.has('folder')) {
    $('#connectFolderText').textContent = backupState === 'paused'
      ? `Computer folder “${store.backup.folder}” is paused`
      : backupState === 'error' ? 'Computer folder is gone' : 'Computer folder not connected';
    $('#connectFolderBtn').textContent = backupState === 'paused' ? 'Resume' : 'Choose folder';
  }
  $('#connectDriveRow').hidden = !connectPrompt.has('drive');
  if (connectPrompt.has('drive')) {
    $('#connectDriveText').textContent = driveState === 'paused' || driveState === 'connecting'
      ? 'Google Drive is paused' : 'Google Drive not connected';
    const btn = $('#connectDriveBtn');
    btn.textContent = driveState === 'connecting' ? 'Connecting…' : driveState === 'paused' ? 'Reconnect' : 'Connect';
    btn.disabled = driveState === 'connecting';
  }
  el.hidden = false;
}
$('#connectFolderBtn').onclick = () => {
  if (backupState === 'paused') resumeBackup(); else chooseBackupFolder();
};
$('#connectDriveBtn').onclick = () => connectDrive();
$('#connectPromptDismiss').onclick = () => {
  if (!connectPrompt) return;
  const dismissed = connectPromptDismissed();
  for (const dest of connectPrompt) dismissed[dest] = Date.now();
  saveConnectPromptDismissed(dismissed);
  connectPrompt = null;
  refreshConnectPrompt();
};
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
    if (driveState === 'on' && driveTokenValid()) await driveSync('upload', true);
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
        const scopeMissing = !response.error && response.access_token &&
          google.accounts.oauth2.hasGrantedAllScopes &&
          !google.accounts.oauth2.hasGrantedAllScopes(response, DRIVE_SCOPE);
        if (response.error || !response.access_token || scopeMissing) {
          // Name the failure: a generic toast left the owner with nothing
          // to act on (access_denied while the OAuth app is in Testing
          // means this account is not a test user yet).
          driveConsentNeeded = true;
          toast(scopeMissing
            ? 'Google Drive permission wasn’t granted. Connect again and allow Drive access. Backups are unchanged.'
            : 'Google Drive sign-in failed (' + (response.error || 'no token') + ').' +
              (response.error === 'access_denied'
                ? ' This Google account can’t use Arbor yet: while the app is in Testing, the owner must add it as a test user or publish the app.'
                : '') + ' Backups are unchanged.');
          return;
        }
        driveConsentNeeded = false;
        driveToken = response.access_token;
        driveTokenExpiry = Date.now() + (response.expires_in || 3600) * 1000;
        clearTimeout(driveExpiryTimer);
        driveExpiryTimer = setTimeout(pauseDrive, Math.max(0, driveTokenExpiry - Date.now() - 30000));
        driveState = 'connecting';
        driveFailed = false; drivePending = true;
        backupReminder = false;
        updateBackupStatus();
        try {
          await driveSync('connect');
          if (driveState === 'connecting') {
            // The check never ran (this tab started watching, a preview
            // opened, another sync was busy): don't sit on Connecting.
            drivePending = false;
            driveState = driveConfigured() ? 'paused' : 'off';
            updateBackupStatus();
            toast('Google Drive backup paused. Reconnect from Back up.');
          }
        } catch (e) {
          drivePending = false;
          if (e.status === 401) {
            driveToken = null; driveTokenExpiry = 0; clearTimeout(driveExpiryTimer);
            if (driveState === 'connecting') driveState = 'paused';
            updateBackupStatus();
            toast('Google Drive backup paused. Reconnect from Back up.');
          } else {
            if (driveState === 'connecting') driveState = driveConfigured() ? 'paused' : 'off';
            driveFailed = true; updateBackupStatus();
            toast(e.damagedManifest
              ? 'Google Drive sync is paused: the Arbor sync manifest in Drive is damaged. Nothing was overwritten.'
              : 'Google Drive backup failed' + (e.status ? ' (' + e.status + ')' : '') + ': ' + e.message);
          }
        }
      },
      error_callback: error => {
        toast(error?.type === 'popup_failed_to_open'
          ? 'Google Drive sign-in popup was blocked. Allow popups for this site and try again. Backups are unchanged.'
          : error?.type === 'popup_closed'
            ? 'Google Drive sign-in was cancelled. Backups are unchanged.'
            : 'Google Drive sign-in failed' + (error?.type ? ' (' + error.type + ')' : '') + '. Backups are unchanged.');
      },
    });
    client.requestAccessToken({ prompt: driveConsentNeeded || !driveConfigured() ? 'consent' : '' });
  } catch (e) {
    toast(e.message || 'Google Drive sign-in failed. Backups are unchanged.');
  }
}
function stopDriveBackup() {
  driveToken = null;
  driveTokenExpiry = 0;
  clearTimeout(driveExpiryTimer);
  clearInterval(drivePollTimer);
  drivePollTimer = null;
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
    // Drive reports the machine-readable reason in errors[0].reason, or
    // in an ErrorInfo detail in the newer error format; keep both the
    // reason and Drive's own message for diagnostics instead of
    // guessing a cause from the status alone.
    error.reason = data?.error?.errors?.[0]?.reason ||
      data?.error?.details?.find(d => d?.reason)?.reason ||
      data?.error?.status || '';
    error.driveMessage = data?.error?.message || '';
    throw error;
  }
  return data;
}
/* One unwritable/foreign/trashed file must not abort the whole sync. A 403
   other than quota/rate limits means this account cannot write that file
   (read-only share, another owner, drive.file scope), so callers replace it
   with a fresh file in the folder and leave the old one untouched; quota
   and rate-limit 403s would fail the replacement too and stay failures.
   fieldNotWritable is our own payload bug, not a permission problem:
   replacing the file would send the same bad body and mask it as a
   read-only folder, so it stays a plain failure with Drive's message. */
const driveUnwritable = e => e.status === 403 &&
  !['storageQuotaExceeded', 'quotaExceeded', 'rateLimitExceeded',
    'userRateLimitExceeded', 'dailyLimitExceeded', 'sharingRateLimitExceeded',
    'RESOURCE_EXHAUSTED', 'fieldNotWritable'].includes(e.reason);
const driveCanEdit = file => file?.capabilities?.canEdit !== false;
/* A create-file 403 is not by itself proof the folder is read-only: on
   a fresh Arbor-created folder in the same account it also fires for
   app-authorization lag and other Drive refusals, and calling that
   folder read-only sends the owner chasing sharing settings that are
   already correct. Only claim read-only when the folder's own
   capabilities do not prove it can accept children, and always surface
   Drive's actual reason and message. */
function driveFolderReadOnly(cause) {
  const detail = cause ? ' Drive said ' + (cause.status || 403) +
    (cause.reason ? ' ' + cause.reason : '') +
    ((cause.driveMessage || cause.message)
      ? ': ' + (cause.driveMessage || cause.message) : '') + '.' : '';
  const error = new Error(cause?.folderCanAddChildren === true
    ? 'Google Drive refused to create a file in the Arbor folder even though ' +
      'the folder reports it can accept new files, so Arbor cannot back up ' +
      'there yet.' + detail + ' Local notes are unchanged. Try reconnecting ' +
      'Google Drive; if it persists, report this message.'
    : 'the Arbor folder in Google Drive is read-only for this account, ' +
      'so Arbor cannot write to it.' + detail + ' Ask the folder owner for ' +
      'edit access, or stop Google Drive backup and connect again to use a ' +
      'folder you can edit. Local notes are unchanged.');
  error.status = 403;
  error.reason = cause?.reason || '';
  return error;
}
async function driveFolderInfo(folderId) {
  try {
    return await driveFetch('/drive/v3/files/' + encodeURIComponent(folderId) +
      '?fields=id,name,ownedByMe,isAppAuthorized,capabilities(canAddChildren,canEdit)');
  } catch (e) { return null; }
}
/* Create a fresh file in the Arbor folder. If Drive 403s but the folder
   itself reports canAddChildren, this is not a read-only folder: on a
   just-created folder the app-authorization can lag the folder create,
   so retry once after a short pause before failing with the real
   reason attached for driveFolderReadOnly. */
async function driveCreateInFolder(create) {
  try {
    return await create();
  } catch (e) {
    if (!driveUnwritable(e)) throw e;
    const folder = await driveFolderInfo(store.backup.drive.folderId);
    e.folderCanAddChildren = folder?.capabilities?.canAddChildren;
    if (e.folderCanAddChildren !== true ||
        !['appNotAuthorizedToFile', 'insufficientFilePermissions', '']
          .includes(e.reason || '')) throw e;
    await new Promise(resolve => setTimeout(resolve, 1000));
    try {
      return await create();
    } catch (e2) {
      e2.folderCanAddChildren = true;
      throw e2;
    }
  }
}
let driveSkippedNote = '';   // unwritable-file note for the adopt/reverse toast
function driveMeta(file) {
  const meta = { id: file.id, name: file.name };
  if (file.modifiedTime) meta.modifiedTime = file.modifiedTime;
  if (file.size !== undefined && file.size !== null) meta.size = String(file.size);
  if (file.md5Checksum) meta.md5Checksum = file.md5Checksum;
  if (file.appProperties?.arborRole) meta.role = file.appProperties.arborRole;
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
/* Drive error body -> Error keeping the real message/reason (diagnostics
   for 403s that otherwise surface only as a status number). */
async function driveHttpError(response) {
  let data = null;
  try { data = JSON.parse(await response.text()); } catch (e) { /* status only */ }
  const error = new Error(data?.error?.message || 'Google Drive returned ' + response.status + '.');
  error.status = response.status;
  error.reason = data?.error?.errors?.[0]?.reason ||
    data?.error?.details?.find(d => d?.reason)?.reason ||
    data?.error?.status || '';
  error.driveMessage = data?.error?.message || '';
  return error;
}
async function downloadDriveSpace(file) {
  const response = await fetch('https://www.googleapis.com/drive/v3/files/' +
    encodeURIComponent(file.id) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + driveToken },
  });
  if (!response.ok) {
    const error = await driveHttpError(response);
    // Unreadable/foreign/trashed space file: skip it like a damaged one so
    // the other spaces still sync and local notes are preserved. Auth and
    // transient errors (401/429/5xx) still abort the sync.
    if (response.status === 403 || response.status === 404) error.invalid = true;
    // Download-restricted but maybe still editable: never PATCH over
    // cloud content this device could not read; replace it instead.
    if (response.status === 403) error.unreadable = true;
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
/* ---------- Google Drive two-device sync ----------
   The manifest ("Arbor sync.json", appProperties.arborSyncManifest=1) is
   the authority for active vs backup-only spaces, space order, folders,
   assignments and deletion tombstones. Space files carry
   appProperties.arborRole=active|backup alongside the older
   arborBackupFile/arborSpaceId tags. Backup-only files are never
   imported or overwritten automatically. While connected, Arbor checks
   Drive every 30 seconds, on focus/visibility, on reconnect and before
   uploading; a remote change that differs from this device asks Adopt
   cloud change / Reverse it (keep local) / Cancel. Local-only changes
   upload debounced, space files and role tags first, manifest last as
   the commit point. Collapsed folders are local-only and never sync. */
const DRIVE_MANIFEST_NAME = 'Arbor sync.json';
const DRIVE_POLL_MS = 30000;
let driveSyncBusy = false, driveDialogOpen = false;

function startDrivePoll() {
  if (drivePollTimer || driveState !== 'on' || !driveTokenValid()) return;
  drivePollTimer = setInterval(pollDrive, DRIVE_POLL_MS);
}
function pollDrive() {
  if (driveState !== 'on') return;
  if (!driveTokenValid()) { pauseDrive(); return; }
  if (document.hidden || preview || watching || recovery || driveDialogOpen || driveSyncBusy) return;
  driveSync('poll');
}
addEventListener('focus', pollDrive);
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollDrive(); });

/* Restoring a space (Recently Deleted, a backup file) re-activates it:
   drop the local backup-only/tombstone record so the next sync uploads
   it as active, reusing its declined Drive file instead of duplicating. */
function reactivateDriveSpace(id) {
  const drive = store.backup.drive;
  if (!drive || !id) return;
  if (Array.isArray(drive.backupOnly)) drive.backupOnly = drive.backupOnly.filter(x => x !== id);
  if (record(drive.tombstones)) delete drive.tombstones[id];
}

function driveHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0') + '-' + text.length;
}
const driveSpaceHash = s => driveHash(spaceContentKey(s));

function validateDriveManifest(m) {
  if (!record(m) || m.format !== 'arbor-drive-sync' || m.version !== 1) return null;
  if (!Array.isArray(m.active) || !Array.isArray(m.folders) || !Array.isArray(m.backupOnly) ||
      !record(m.spaceFolders) || !record(m.tombstones)) return null;
  const idList = list => list.every(id => typeof id === 'string' && id) &&
    new Set(list).size === list.length;
  if (!idList(m.active) || !idList(m.backupOnly)) return null;
  if (m.active.some(id => m.backupOnly.includes(id))) return null;
  const folders = [], folderIds = new Set();
  for (const f of m.folders) {
    if (!record(f) || typeof f.id !== 'string' || !f.id || typeof f.name !== 'string' ||
        folderIds.has(f.id)) return null;
    folderIds.add(f.id);
    folders.push({ id: f.id, name: f.name });
  }
  const spaceFolders = {};
  for (const [id, folderId] of Object.entries(m.spaceFolders)) {
    if (!m.active.includes(id) || !folderIds.has(folderId)) return null;
    spaceFolders[id] = folderId;
  }
  const tombstones = {};
  for (const [id, at] of Object.entries(m.tombstones)) {
    if (!id || m.active.includes(id) || !Number.isFinite(at) || at <= 0) return null;
    tombstones[id] = at;
  }
  if (!Number.isFinite(m.updatedAt) || typeof m.deviceId !== 'string') return null;
  return { format: 'arbor-drive-sync', version: 1, updatedAt: m.updatedAt, deviceId: m.deviceId,
           active: [...m.active], folders, spaceFolders, tombstones, backupOnly: [...m.backupOnly] };
}
function manifestSemantic(m) {
  if (!m) return null;
  return { active: [...m.active], folders: m.folders.map(f => ({ id: f.id, name: f.name })),
           spaceFolders: { ...m.spaceFolders }, tombstones: { ...m.tombstones },
           backupOnly: [...m.backupOnly].sort() };
}
const manifestSameSemantic = (a, b) =>
  canonValue(manifestSemantic(a)) === canonValue(manifestSemantic(b));
function buildDriveManifest({ active, folders, spaceFolders, tombstones, backupOnly, deviceId }) {
  const folderIds = new Set(folders.map(f => f.id)), assignments = {};
  for (const id of active) if (folderIds.has(spaceFolders?.[id])) assignments[id] = spaceFolders[id];
  const cleanTombstones = {};
  for (const [id, at] of Object.entries(tombstones || {})) {
    if (!active.includes(id) && Number.isFinite(at)) cleanTombstones[id] = at;
  }
  return { format: 'arbor-drive-sync', version: 1, updatedAt: Date.now(), deviceId,
           active: [...active], folders: folders.map(f => ({ id: f.id, name: f.name })),
           spaceFolders: assignments, tombstones: cleanTombstones,
           backupOnly: [...new Set(backupOnly)].filter(id => !active.includes(id)) };
}

async function downloadDriveManifest(file) {
  const response = await fetch('https://www.googleapis.com/drive/v3/files/' +
    encodeURIComponent(file.id) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + driveToken },
  });
  if (!response.ok) throw await driveHttpError(response);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let manifest = null;
  try {
    if (bytes.length <= 5 * 1024 * 1024) {
      manifest = validateDriveManifest(JSON.parse(new TextDecoder().decode(bytes)));
    }
  } catch (e) { manifest = null; }
  if (!manifest) {
    const error = new Error('The Arbor sync manifest in Google Drive is damaged.');
    error.damagedManifest = true;
    throw error;
  }
  return manifest;
}
async function listDriveFiles(folderId) {
  const query = `'${folderId}' in parents and trashed = false and ` +
    "(appProperties has { key = 'arborBackupFile' and value = '1' } or " +
    "appProperties has { key = 'arborSyncManifest' and value = '1' })";
  // Follow nextPageToken: stopping at the first page could miss the
  // manifest (created after the space files) in a large folder and
  // misread the save as a pre-manifest one.
  const files = [];
  let pageToken = null;
  do {
    const found = await driveFetch('/drive/v3/files?' + new URLSearchParams({
      q: query, orderBy: 'createdTime', pageSize: '1000', spaces: 'drive',
      fields: 'nextPageToken,files(id,name,createdTime,modifiedTime,size,md5Checksum,appProperties,capabilities(canEdit))',
      ...(pageToken ? { pageToken } : {}),
    }));
    files.push(...(found.files || []));
    pageToken = found.nextPageToken || null;
  } while (pageToken);
  return files;
}

/* Inspect the cloud save without changing anything. Downloads only active
   files this device cannot already account for, and validates them (and
   the manifest, before this is called) before any choice is offered.
   Backup-only files are never downloaded. */
async function prepareDriveSync(folderId, cloudFiles, manifestFile, manifest, previous, mode) {
  const sameFolder = previous?.folderId === folderId;
  const prev = sameFolder ? previous : null;
  const lastManifest = prev?.manifest ? validateDriveManifest(prev.manifest) : null;
  const prevBackupOnly = new Set(Array.isArray(prev?.backupOnly) ? prev.backupOnly : []);
  const prevTombstones = record(prev?.tombstones) ? prev.tombstones : {};
  const known = new Map();
  if (prev) {
    if (record(prev.files)) {
      for (const [spaceId, entry] of Object.entries(prev.files)) {
        if (entry?.id) known.set(entry.id, { spaceId, ...entry });
      }
    }
    if (record(prev.declined)) {
      for (const [fileId, entry] of Object.entries(prev.declined)) {
        if (entry) known.set(fileId, { id: fileId, ...entry });
      }
    }
  }
  const groups = new Map(), noIdFiles = [];
  for (const file of cloudFiles) {
    const spaceId = file.appProperties?.arborSpaceId;
    if (!spaceId || typeof spaceId !== 'string') { noIdFiles.push(file); continue; }
    if (!groups.has(spaceId)) groups.set(spaceId, []);
    groups.get(spaceId).push(file);
  }
  for (const files of groups.values()) {
    files.sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')));
  }
  const primary = id => groups.get(id)?.[0] || null;
  const duplicatesOf = id => (groups.get(id) || []).slice(1).map(file => ({ file, spaceId: id }));

  // Classify active vs backup-only. The manifest is the authority; a file
  // it does not mention (an older Arbor ignoring the manifest uploaded it)
  // counts as active unless tagged backup. Without a manifest (migration),
  // declined and backup-tagged files are backup-only, the rest active.
  let activeIds, backupOnlyIds, tombstones;
  if (manifest) {
    activeIds = [...manifest.active];
    backupOnlyIds = new Set(manifest.backupOnly);
    tombstones = { ...manifest.tombstones };
    for (const id of groups.keys()) {
      if (activeIds.includes(id) || backupOnlyIds.has(id)) continue;
      if (primary(id).appProperties?.arborRole === 'backup') backupOnlyIds.add(id);
      else activeIds.push(id);
    }
  } else {
    activeIds = [];
    backupOnlyIds = new Set();
    for (const id of groups.keys()) {
      const file = primary(id);
      const declinedKnown = prev?.declined?.[file.id] &&
        driveMetaSame({ id: file.id, ...prev.declined[file.id] }, file) && !store.spaces[id];
      if (file.appProperties?.arborRole === 'backup' || declinedKnown) backupOnlyIds.add(id);
      else activeIds.push(id);
    }
    if (record(prev?.declined)) {
      for (const entry of Object.values(prev.declined)) {
        if (entry?.spaceId && !store.spaces[entry.spaceId] && !activeIds.includes(entry.spaceId)) {
          backupOnlyIds.add(entry.spaceId);
        }
      }
    }
    if (record(prev?.files)) {
      for (const id of Object.keys(prev.files)) {
        if (!store.spaces[id] && !activeIds.includes(id)) backupOnlyIds.add(id);   // deleted here
      }
    }
    tombstones = { ...prevTombstones };
  }

  let remoteChanged;
  if (!prev) remoteChanged = true;
  else if (!!manifest !== !!lastManifest) remoteChanged = true;
  else {
    remoteChanged = !!manifest && !manifestSameSemantic(manifest, lastManifest);
    const seen = new Set();
    for (const file of cloudFiles) {
      seen.add(file.id);
      const entry = known.get(file.id);
      if (!entry || !driveMetaSame(entry, file) ||
          (entry.role || '') !== (file.appProperties?.arborRole || '')) remoteChanged = true;
    }
    for (const fileId of known.keys()) if (!seen.has(fileId)) remoteChanged = true;
    if (manifestFile && prev.manifestId && manifestFile.id !== prev.manifestId) remoteChanged = true;
  }

  const entries = [], invalid = [], duplicates = [];
  for (const id of activeIds) {
    duplicates.push(...duplicatesOf(id));
    const file = primary(id), local = store.spaces[id];
    if (!file) {
      const entry = { spaceId: id, file: null, missing: true, invalid: true, cloudOnly: !local };
      entries.push(entry);
      invalid.push(entry);
      continue;
    }
    const knownEntry = known.get(file.id);
    const knownSame = !!prev && knownEntry?.spaceId === id && driveMetaSame(knownEntry, file);
    const hashKnown = !!(knownEntry?.hash && local && knownEntry.hash === driveSpaceHash(local));
    if (!remoteChanged && mode !== 'connect') {
      entries.push({ file, spaceId: id, known: knownSame, cloudOnly: !local,
                     differing: !!(local && knownEntry?.hash && !hashKnown) });
      continue;
    }
    if (local && knownSame && hashKnown) {
      entries.push({ file, spaceId: id, known: true, differing: false, cloudOnly: false });
      continue;
    }
    if (!local && knownSame && prevTombstones[id]) {
      entries.push({ file, spaceId: id, known: true, differing: false, cloudOnly: true,
                     deletedLocally: true });
      continue;
    }
    let cloud;
    try {
      cloud = await downloadDriveSpace(file);
    } catch (e) {
      if (!e.invalid) throw e;
      const entry = { file, spaceId: id, invalid: true, unreadable: !!e.unreadable,
                      cloudOnly: !local, known: knownSame };
      entries.push(entry);
      invalid.push(entry);
      continue;
    }
    const differing = !local || spaceContentKey(local) !== spaceContentKey(cloud, cloud.settings);
    entries.push({ file, spaceId: id, space: cloud, differing, cloudOnly: !local,
                   known: knownSame,
                   remoteDiffering: differing &&
                     !(knownEntry?.hash && knownEntry.hash === driveSpaceHash(cloud)) });
  }
  const backupEntries = [];
  for (const id of backupOnlyIds) {
    duplicates.push(...duplicatesOf(id));
    backupEntries.push({ spaceId: id, file: primary(id) });
  }
  for (const file of noIdFiles) {
    const entry = { file, spaceId: null, invalid: true, known: known.has(file.id) &&
      driveMetaSame(known.get(file.id), file) };
    invalid.push(entry);
  }

  const excludedIds = store.order.filter(id => backupOnlyIds.has(id) && prevBackupOnly.has(id));
  const roleIds = store.order.filter(id => backupOnlyIds.has(id) && !excludedIds.includes(id));
  const deletedIds = manifest ? Object.keys(tombstones).filter(id => store.spaces[id] &&
    !(prevTombstones[id] === tombstones[id] && prevBackupOnly.has(id))) : [];
  const localOnlyIds = store.order.filter(id =>
    !activeIds.includes(id) && !backupOnlyIds.has(id) && !deletedIds.includes(id));
  const removedIds = lastManifest ? lastManifest.active.filter(id => store.spaces[id] &&
    !activeIds.includes(id) && !backupOnlyIds.has(id) && !tombstones[id]) : [];

  // What adopting would make of folders, assignments and order: the
  // manifest's, plus local folders still holding local-only or
  // backup-only spaces kept on this device.
  const entryById = new Map(entries.map(e => [e.spaceId, e]));
  const activePresent = activeIds.filter(id => store.spaces[id] || entryById.get(id)?.space);
  const remainingLocal = store.order.filter(id => !deletedIds.includes(id));
  const projectedOrder = [...activePresent,
    ...remainingLocal.filter(id => !activePresent.includes(id))];
  let projectedFolders, projectedAssignments;
  if (manifest) {
    projectedFolders = manifest.folders.map(f => ({ ...f }));
    const keepFolderIds = new Set([...localOnlyIds, ...excludedIds, ...roleIds]
      .map(id => store.spaceFolders[id]).filter(Boolean));
    for (const f of store.folders) {
      if (keepFolderIds.has(f.id) && !projectedFolders.some(x => x.id === f.id)) {
        projectedFolders.push({ ...f });
      }
    }
    const folderIds = new Set(projectedFolders.map(f => f.id));
    projectedAssignments = {};
    for (const id of projectedOrder) {
      if (activeIds.includes(id) && folderIds.has(manifest.spaceFolders[id])) {
        projectedAssignments[id] = manifest.spaceFolders[id];
      } else if ((localOnlyIds.includes(id) || excludedIds.includes(id) || roleIds.includes(id)) &&
                 folderIds.has(store.spaceFolders[id])) {
        projectedAssignments[id] = store.spaceFolders[id];
      }
    }
  } else {
    projectedFolders = store.folders.map(f => ({ ...f }));
    projectedAssignments = { ...store.spaceFolders };
  }
  let folderChanges = 0;
  if (manifest) {
    const localById = new Map(store.folders.map(f => [f.id, f]));
    const projById = new Map(projectedFolders.map(f => [f.id, f]));
    for (const f of projectedFolders) if (localById.get(f.id)?.name !== f.name) folderChanges++;
    for (const f of store.folders) if (!projById.has(f.id)) folderChanges++;
    if (localById.size === projById.size &&
        store.folders.some((f, i) => projectedFolders[i]?.id !== f.id)) folderChanges++;
    for (const id of projectedOrder) {
      if ((projectedAssignments[id] || null) !== (store.spaceFolders[id] || null)) folderChanges++;
    }
    const commonLocal = store.order.filter(id => activeIds.includes(id));
    const commonCloud = activeIds.filter(id => store.spaces[id]);
    if (canonValue(commonLocal) !== canonValue(commonCloud)) folderChanges++;
  }
  const remoteFolderChange = !!manifest && (!lastManifest ||
    canonValue([manifest.folders, manifest.spaceFolders]) !==
      canonValue([lastManifest.folders, lastManifest.spaceFolders]) ||
    canonValue(manifest.active.filter(id => store.spaces[id])) !==
      canonValue(lastManifest.active.filter(id => store.spaces[id])));

  let localAlsoChanged = 0;
  if (lastManifest) {
    const desiredActive = store.order.filter(id => !excludedIds.includes(id));
    for (const id of desiredActive) if (!lastManifest.active.includes(id)) localAlsoChanged++;
    for (const id of lastManifest.active) {
      if (!store.spaces[id] && !backupOnlyIds.has(id)) localAlsoChanged++;   // deleted here
    }
    const localStructure = [store.folders, Object.fromEntries(desiredActive
      .filter(id => store.spaceFolders[id]).map(id => [id, store.spaceFolders[id]])),
      desiredActive.filter(id => lastManifest.active.includes(id))];
    const lastStructure = [lastManifest.folders, lastManifest.spaceFolders,
      lastManifest.active.filter(id => store.spaces[id])];
    if (canonValue(localStructure) !== canonValue(lastStructure)) localAlsoChanged++;
    if (record(prev?.files)) {
      for (const id of desiredActive) {
        const hash = prev.files[id]?.hash;
        if (hash && store.spaces[id] && hash !== driveSpaceHash(store.spaces[id])) localAlsoChanged++;
      }
    }
  }

  const counts = {
    cloud: activeIds.length,
    differing: entries.filter(e => e.remoteDiffering && !e.cloudOnly).length,
    differingAny: entries.filter(e => e.differing && !e.cloudOnly).length,
    newActive: entries.filter(e => e.cloudOnly && e.space && !e.deletedLocally &&
      (!lastManifest || !lastManifest.active.includes(e.spaceId))).length,
    deleted: deletedIds.length,
    backupOnly: backupOnlyIds.size + duplicates.length,
    localOnly: localOnlyIds.length,
    folderChanges,
    invalid: invalid.length,
    role: roleIds.length,
    removed: removedIds.length,
    localAlsoChanged,
  };
  const invalidNew = invalid.filter(e => !e.known &&
    !(e.missing && lastManifest?.active.includes(e.spaceId))).length;
  const roleRemote = roleIds.filter(id => !lastManifest?.backupOnly.includes(id)).length;
  const remoteDiff = counts.differing > 0 || counts.newActive > 0 || counts.deleted > 0 ||
    roleRemote > 0 || counts.removed > 0 || invalidNew > 0 ||
    (remoteFolderChange && folderChanges > 0);
  const adoptDiffers = counts.differingAny > 0 || counts.newActive > 0 || counts.deleted > 0 ||
    counts.role > 0 || counts.removed > 0 || folderChanges > 0 ||
    entries.some(e => e.cloudOnly && e.space && !e.deletedLocally);
  const diffExists = remoteDiff || (remoteChanged && localAlsoChanged > 0 && adoptDiffers);
  const fingerprint = driveHash(canonValue([
    manifestFile ? driveMeta(manifestFile) : null,
    manifest ? manifestSemantic(manifest) : null,
    cloudFiles.map(f => [f.id, f.appProperties?.arborSpaceId || '',
      f.appProperties?.arborRole || '', f.modifiedTime || '', String(f.size ?? ''),
      f.md5Checksum || '']).sort(),
  ]));
  const snoozedBlock = remoteChanged && diffExists && !!prev?.snoozed &&
    prev.snoozed === fingerprint && mode !== 'connect';
  return { folderId, previous, sameFolder, prev, lastManifest, manifestFile, manifest,
           activeIds, backupOnlyIds, tombstones, entries, backupEntries, invalid, duplicates,
           excludedIds, roleIds, deletedIds, localOnlyIds, removedIds,
           projected: { order: projectedOrder, folders: projectedFolders,
                        assignments: projectedAssignments, activePresent },
           counts, remoteChanged, fingerprint, snoozedBlock,
           deviceId: prev?.deviceId || uid(),
           needsDialog: !snoozedBlock && diffExists &&
             (mode === 'connect' ? (remoteChanged || !sameFolder || !manifest) : remoteChanged) };
}

const driveConflictDialog = $('#driveConflictDialog');
let driveConflictResolve = null;
function askDriveConflict(prep) {
  const c = prep.counts, plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  $('#driveConflictText').textContent =
    `Google Drive has a change from another device. ` +
    `${plural(c.differingAny, 'space differs', 'spaces differ')} from this device, ` +
    `${plural(c.newActive, 'new active space is', 'new active spaces are')} only in Google Drive, ` +
    `${plural(c.deleted, 'space was', 'spaces were')} deleted there, ` +
    `${plural(c.backupOnly, 'backup-only space stays', 'backup-only spaces stay')} in Google Drive, ` +
    `${plural(c.localOnly, 'space is', 'spaces are')} only on this device, and there ` +
    `${c.folderChanges === 1 ? 'is 1 folder or order change' : `are ${c.folderChanges} folder or order changes`}.` +
    (c.role ? ` ${plural(c.role, 'space here became', 'spaces here became')} backup-only there.` : '') +
    (c.removed ? ` ${plural(c.removed, 'space was', 'spaces were')} removed from the cloud save.` : '') +
    (c.invalid ? ` ${plural(c.invalid, 'cloud file is', 'cloud files are')} damaged or too large and will be skipped.` : '') +
    (c.localAlsoChanged ? ' This device also has changes since the last sync.' : '');
  $('#driveConflictDetail').textContent =
    'Adopt cloud change replaces the differing spaces on this device (the replaced ' +
    'versions stay in version history), adds new active spaces with their folders, ' +
    'moves deleted spaces to Recently Deleted, and keeps spaces only on this device. ' +
    'Reverse it (keep local) uploads this device over the matching Google Drive files ' +
    'and folders; spaces only in Google Drive become backup-only there. ' +
    'Backup-only spaces are never imported or overwritten. Nothing changes until you choose.';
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
$('#driveConflictLocal').onclick = () => settleDriveConflict('reverse');
$('#driveConflictCloud').onclick = () => settleDriveConflict('adopt');
driveConflictDialog.addEventListener('close', () => settleDriveConflict('cancel'));

/* The manifest this device wants in Drive after a choice. Adopt takes the
   cloud classification and folders, then adds local-only spaces. Reverse
   and ordinary uploads take this device's active spaces and folders;
   cloud-only active spaces become backup-only (a space deleted here
   becomes a tombstone instead), and backup-only files stay untouched. */
function desiredDriveState(prep, choice) {
  const prevBackupOnly = new Set(Array.isArray(prep.prev?.backupOnly) ? prep.prev.backupOnly : []);
  const prevTombstones = record(prep.prev?.tombstones) ? prep.prev.tombstones : {};
  let active, backupOnly, tombstones, folders, assignments;
  if (choice === 'adopt') {
    // A damaged file the manifest never claimed as active becomes
    // backup-only; a damaged manifest-active space stays active there.
    const invalidOrphans = prep.invalid.map(e => e.spaceId)
      .filter(id => id && !prep.manifest?.active.includes(id));
    active = [...prep.activeIds, ...prep.localOnlyIds.filter(id => !prep.activeIds.includes(id))]
      .filter(id => !invalidOrphans.includes(id));
    backupOnly = new Set([...prep.backupOnlyIds, ...invalidOrphans]);
    tombstones = { ...prep.tombstones };
    folders = prep.projected.folders;
    assignments = prep.projected.assignments;
  } else {
    const reactivated = new Set(choice === 'reverse' ? [...prep.deletedIds, ...prep.roleIds] : []);
    active = store.order.filter(id => !prep.excludedIds.includes(id) || reactivated.has(id));
    backupOnly = new Set([...prep.backupOnlyIds, ...prevBackupOnly].filter(id => !active.includes(id)));
    tombstones = { ...prevTombstones };
    for (const [id, at] of Object.entries(prep.tombstones)) {
      if (!store.spaces[id]) tombstones[id] = at;
    }
    if (choice === 'reverse') {
      for (const e of prep.entries) {
        if (!e.cloudOnly || active.includes(e.spaceId)) continue;
        if (prevTombstones[e.spaceId] || prep.lastManifest?.active.includes(e.spaceId)) {
          tombstones[e.spaceId] = prevTombstones[e.spaceId] || Date.now();
          backupOnly.add(e.spaceId);
        } else backupOnly.add(e.spaceId);
      }
    }
    for (const id of prep.lastManifest?.active || []) {
      if (!store.spaces[id] && !active.includes(id)) {
        if (!tombstones[id]) tombstones[id] = Date.now();
        backupOnly.add(id);
      }
    }
    for (const e of prep.invalid) {
      if (e.spaceId && !active.includes(e.spaceId)) backupOnly.add(e.spaceId);
    }
    for (const id of active) delete tombstones[id];
    folders = store.folders;
    assignments = store.spaceFolders;
  }
  const manifest = buildDriveManifest({ active, folders, spaceFolders: assignments,
    tombstones, backupOnly: [...backupOnly], deviceId: prep.deviceId });
  return { active, backupOnly: [...manifest.backupOnly], tombstones: { ...manifest.tombstones }, manifest };
}

function buildDriveConfig(prep, desired) {
  const files = {}, declined = {};
  const decline = (file, spaceId) => {
    if (!file) return;
    declined[file.id] = { spaceId, ...driveMeta(file) };
    delete declined[file.id].name;
  };
  prep.duplicates.forEach(d => decline(d.file, d.spaceId));
  for (const item of prep.invalid) if (!item.spaceId) decline(item.file, null);
  for (const e of prep.entries) {
    if (!e.file) continue;
    if (store.spaces[e.spaceId] && !e.invalid) {
      files[e.spaceId] = { ...driveMeta(e.file),
        hash: e.space ? driveSpaceHash(e.space) : prep.prev?.files?.[e.spaceId]?.hash };
      if (!files[e.spaceId].hash) delete files[e.spaceId].hash;
    } else decline(e.file, e.spaceId);
  }
  for (const e of prep.backupEntries) {
    if (!e.file) continue;
    if (store.spaces[e.spaceId]) {
      files[e.spaceId] = { ...driveMeta(e.file) };
      const hash = prep.prev?.files?.[e.spaceId]?.hash;
      if (hash) files[e.spaceId].hash = hash;
    } else decline(e.file, e.spaceId);
  }
  if (record(prep.prev?.files)) {
    // A local space whose file vanished from Drive keeps its entry, so the
    // next upload recreates it (404 path in uploadDriveState).
    for (const id of store.order) {
      if (!files[id] && prep.prev.files[id]?.id &&
          !prep.entries.some(e => e.spaceId === id) &&
          !prep.backupEntries.some(e => e.spaceId === id)) files[id] = prep.prev.files[id];
    }
  }
  const config = { folderId: prep.folderId, files,
    last: prep.prev?.last || null, deviceId: prep.deviceId,
    manifestId: prep.manifestFile?.id || prep.prev?.manifestId || null,
    manifestMeta: prep.manifestFile ? driveMeta(prep.manifestFile) : prep.prev?.manifestMeta || null,
    manifest: prep.manifest || prep.prev?.manifest || null,
    tombstones: { ...desired.tombstones }, backupOnly: [...desired.backupOnly] };
  if (Object.keys(declined).length) config.declined = declined;
  // Unwritable files already reported once, still present in the folder:
  // keep skipping their role tags without re-reporting every sync.
  const present = new Set([prep.manifestFile?.id,
    ...prep.entries.map(e => e.file?.id), ...prep.backupEntries.map(e => e.file?.id),
    ...prep.duplicates.map(d => d.file?.id), ...prep.invalid.map(e => e.file?.id)]);
  const unwritable = (Array.isArray(prep.prev?.unwritable) ? prep.prev.unwritable : [])
    .filter(id => present.has(id));
  if (unwritable.length) config.unwritable = unwritable;
  return config;
}

/* Space files up to 5 MiB go multipart (Google's recommendation); larger
   ones use a resumable session: initiate with the metadata, then PUT the
   bytes in chunks (a multiple of 256 KiB, per Google) to the session URI
   from the Location header. A 308's Range says how much Drive holds, so
   an interrupted chunk resumes where Drive left off instead of restarting
   the file; transient failures (network, 429, 5xx) re-query the session
   status and retry with backoff, bounded so a dead network fails the
   sync instead of hanging it. A 404 on the session means it expired:
   start a fresh session (initiation alone creates nothing). Errors keep
   driveHttpError's status/reason shape, so the unwritable-file replace
   and read-only-folder handling above see the same errors as multipart.
   The manifest stays multipart: it is small and its download is already
   capped at 5 MiB. The session URI is on www.googleapis.com, already in
   the CSP connect-src. */
const DRIVE_MULTIPART_MAX = 5 * 1024 * 1024;
const DRIVE_RESUMABLE_CHUNK = 8 * 256 * 1024;
async function driveResumableUpload(metadata, bytes, fileId) {
  const total = bytes.length;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let sessionTry = 0; ; sessionTry++) {
    const init = await fetch('https://www.googleapis.com/upload/drive/v3/files' +
      (fileId ? '/' + encodeURIComponent(fileId) : '') +
      '?uploadType=resumable&fields=id,name,modifiedTime,size,md5Checksum,appProperties', {
      method: fileId ? 'PATCH' : 'POST',
      headers: { Authorization: 'Bearer ' + driveToken,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/octet-stream',
        'X-Upload-Content-Length': String(total) },
      body: JSON.stringify(metadata),
    });
    if (!init.ok) throw await driveHttpError(init);
    const session = init.headers.get('Location');
    if (!session) throw new Error('Google Drive did not start a resumable upload.');
    let offset = 0, failures = 0;
    // Ask Drive how much of the session it holds (or whether it finished).
    const resync = async () => {
      const status = await fetch(session, { method: 'PUT',
        headers: { Authorization: 'Bearer ' + driveToken,
          'Content-Length': '0', 'Content-Range': 'bytes */' + total } });
      if (status.ok) return status.json();
      if (status.status !== 308) throw await driveHttpError(status);
      const range = status.headers.get('Range');
      offset = range ? Number(range.split('-')[1]) + 1 : 0;
      return null;
    };
    while (offset < total) {
      const end = Math.min(offset + DRIVE_RESUMABLE_CHUNK, total);
      let response;
      try {
        response = await fetch(session, { method: 'PUT',
          headers: { Authorization: 'Bearer ' + driveToken,
            'Content-Length': String(end - offset),
            'Content-Range': `bytes ${offset}-${end - 1}/${total}` },
          body: bytes.subarray(offset, end) });
      } catch (e) {
        if (++failures > 5) throw e;
        await pause(1000 * 2 ** (failures - 1));
        try {
          const done = await resync();
          if (done) return done;
        } catch (e2) {
          if (e2.status === 404 && sessionTry < 1) break;   // expired session
          if (e2.status) throw e2;
        }
        continue;
      }
      if (response.ok) return response.json();
      if (response.status === 308) {
        const range = response.headers.get('Range');
        offset = range ? Number(range.split('-')[1]) + 1 : end;
        failures = 0;
        continue;
      }
      if (response.status === 404 && sessionTry < 1) break;   // expired session
      if (response.status !== 429 && response.status < 500) {
        throw await driveHttpError(response);
      }
      if (++failures > 5) throw await driveHttpError(response);
      await pause(1000 * 2 ** (failures - 1));
      try {
        const done = await resync();
        if (done) return done;
      } catch (e) {
        if (e.status === 404 && sessionTry < 1) break;
        if (e.status) throw e;
      }
    }
    if (offset >= total) {
      // Every byte acknowledged but no final response seen: one status
      // query returns the finished file (or throws for the caller).
      const done = await resync();
      if (done) return done;
      throw new Error('Google Drive resumable upload did not finish.');
    }
    // Session expired mid-upload: loop starts a fresh one.
  }
}
async function uploadDriveFile(spaceId, name, bytes, fileId, role = 'active') {
  const boundary = 'arbor-' + Math.random().toString(36).slice(2);
  // Writable-field allowlist per operation: `trashed` is writable only
  // on update (untrash); in a create body Drive 403s fieldNotWritable.
  const metadata = fileId
    ? { name, trashed: false,
        appProperties: { arborBackupFile: '1', arborSpaceId: spaceId, arborRole: role } }
    : { name, parents: [store.backup.drive.folderId], mimeType: 'application/octet-stream',
        appProperties: { arborBackupFile: '1', arborSpaceId: spaceId, arborRole: role } };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`,
  ]);
  const send = () => bytes.length > DRIVE_MULTIPART_MAX
    ? driveResumableUpload(metadata, bytes, fileId)
    : driveFetch('/upload/drive/v3/files' +
      (fileId ? '/' + encodeURIComponent(fileId) : '') +
      '?uploadType=multipart&fields=id,name,modifiedTime,size,md5Checksum,appProperties', {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body,
    });
  return fileId ? send() : driveCreateInFolder(send);
}
async function uploadDriveManifest(manifest, fileId) {
  const boundary = 'arbor-' + Math.random().toString(36).slice(2);
  const metadata = fileId
    ? { name: DRIVE_MANIFEST_NAME, trashed: false, appProperties: { arborSyncManifest: '1' } }
    : { name: DRIVE_MANIFEST_NAME, parents: [store.backup.drive.folderId],
        mimeType: 'application/json', appProperties: { arborSyncManifest: '1' } };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n`,
    JSON.stringify(manifest),
    `\r\n--${boundary}--`,
  ]);
  const send = () => driveFetch('/upload/drive/v3/files' +
    (fileId ? '/' + encodeURIComponent(fileId) : '') +
    '?uploadType=multipart&fields=id,name,modifiedTime,size,md5Checksum,appProperties', {
    method: fileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
    body,
  });
  return fileId ? send() : driveCreateInFolder(send);
}
async function patchDriveRole(file, spaceId, role) {
  return driveFetch('/drive/v3/files/' + encodeURIComponent(file.id) +
    '?fields=id,name,modifiedTime,size,md5Checksum,appProperties', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appProperties: { ...(file.appProperties || {}),
      arborBackupFile: '1', arborSpaceId: spaceId, arborRole: role } }),
  });
}

/* Upload this device's desired state: changed active space files first,
   then role-tag corrections, then the manifest last as the commit point.
   Backup-only file contents are never uploaded or overwritten. */
async function uploadDriveState(prep, desired) {
  const config = buildDriveConfig(prep, desired);
  store.backup = { ...store.backup, drive: config };
  driveState = 'on';
  driveFailed = false;
  drivePending = true;
  updateBackupStatus();
  let wrote = false, newlySkipped = 0;
  driveSkippedNote = '';
  const noteSkipped = file => {
    config.unwritable = config.unwritable || [];
    if (!config.unwritable.includes(file.id)) { config.unwritable.push(file.id); newlySkipped++; }
  };
  const failures = [];
  const entryById = new Map(prep.entries.map(e => [e.spaceId, e]));
  for (const id of desired.active) {
    const s = store.spaces[id];
    if (!s) continue;   // damaged/missing cloud-only active space, retained in the manifest
    if (recovery || preview || watching || driveState !== 'on' || !driveTokenValid()) {
      drivePending = true;
      return false;
    }
    const json = JSON.stringify(SpaceCodec.encode(s), null, 1), name = backupFileName(s);
    const entry = entryById.get(id);
    let fileId = config.files[id]?.id || null;
    if (!fileId && config.declined) {
      // A restored/reactivated space reuses its backup-only file. An
      // unreadable primary is replaced itself, never an older duplicate
      // that happens to be declined first.
      fileId = entry?.unreadable && entry.file ? entry.file.id
        : Object.keys(config.declined)
          .find(fid => config.declined[fid].spaceId === id) || null;
    }
    if (fileId && config.files[id]?.name === name &&
        (driveWritten.get(id) === json ||
         (entry && !entry.differing && config.files[id]?.hash === driveSpaceHash(s)))) {
      driveWritten.set(id, json);
      continue;
    }
    const bytes = await SpaceCodec.fileBytes(s);
    let uploaded;
    try {
      // A known read-only file (foreign/shared) is replaced, not patched;
      // an unwritable/trashed one is replaced after the failed patch. The
      // old file stays untouched and is remembered as declined so the next
      // sync does not rediscover it as a remote change.
      const replace = fileId && entry?.file?.id === fileId &&
        (!driveCanEdit(entry.file) || entry.unreadable);
      try {
        uploaded = await uploadDriveFile(id, name, bytes, replace ? null : fileId, 'active');
      } catch (e) {
        if (!fileId || replace) {
          if (driveUnwritable(e)) throw driveFolderReadOnly(e);
          throw e;
        }
        if (e.status !== 404 && !driveUnwritable(e)) throw e;
        try {
          uploaded = await uploadDriveFile(id, name, bytes, null, 'active');
        } catch (e2) {
          if (driveUnwritable(e2)) throw driveFolderReadOnly(e2);
          throw e2;
        }
      }
      if (fileId && uploaded.id !== fileId) {
        config.declined = config.declined || {};
        const old = entry?.file?.id === fileId ? entry.file : config.files[id];
        config.declined[fileId] = { spaceId: id,
          ...(old ? driveMeta({ ...old, id: fileId }) : { id: fileId }),
          role: old?.appProperties?.arborRole || old?.role || 'active' };
        delete config.declined[fileId].name;
      }
    } catch (e) {
      if (e.status === 401) throw e;   // expired token: pause, do not churn
      failures.push(e);   // quota/unwritable folder: keep syncing other spaces
      continue;
    }
    if (driveState !== 'on') return false;   // stopped while uploading
    config.files[id] = { ...driveMeta({ ...uploaded, name: uploaded.name || name }),
                         role: 'active', hash: driveSpaceHash(s) };
    if (config.declined) delete config.declined[uploaded.id];
    driveWritten.set(id, json);
    wrote = true;
  }
  const tag = async (file, spaceId, role) => {
    if (!file || file.appProperties?.arborRole === role) return;
    // Role tags are bookkeeping: an unwritable backup/duplicate file
    // keeps its old tag and is skipped, never blocking the sync. The
    // manifest, not the tag, decides active vs backup-only. Report each
    // such file once (remembered in backup.drive.unwritable).
    if (!driveCanEdit(file)) { noteSkipped(file); return; }
    let updated;
    try {
      updated = await patchDriveRole(file, spaceId, role);
    } catch (e) {
      // Gone, unwritable/foreign, or quota: the manifest is the authority
      // for active vs backup-only, so a failed role tag never aborts sync.
      if (e.status === 404) return;
      if (e.status === 403) { if (driveUnwritable(e)) noteSkipped(file); return; }
      throw e;
    }
    const meta = { ...driveMeta({ ...updated, name: updated.name || file.name }), role };
    if (config.files[spaceId]?.id === file.id) {
      config.files[spaceId] = { ...config.files[spaceId], ...meta };
    } else if (config.declined?.[file.id]) {
      config.declined[file.id] = { ...config.declined[file.id], ...meta };
      delete config.declined[file.id].name;
    }
    wrote = true;
  };
  for (const e of prep.backupEntries) {
    await tag(e.file, e.spaceId, desired.active.includes(e.spaceId) ? 'active' : 'backup');
  }
  for (const d of prep.duplicates) await tag(d.file, d.spaceId, 'backup');
  for (const e of prep.entries) {
    if (desired.backupOnly.includes(e.spaceId)) await tag(e.file, e.spaceId, 'backup');
    else if (desired.active.includes(e.spaceId)) await tag(e.file, e.spaceId, 'active');
  }
  if (newlySkipped) {
    driveSkippedNote = ' ' + newlySkipped +
      (newlySkipped === 1 ? ' unwritable file' : ' unwritable files') +
      ' in the Arbor folder ' + (newlySkipped === 1 ? 'was' : 'were') + ' left unchanged.';
    toast('Google Drive sync continued:' + driveSkippedNote +
      (failures.length ? '' : ' Your spaces still synced.'));
  }
  if (failures.length) {
    // Some spaces did not upload (quota/unwritable folder): do not commit
    // a manifest claiming them, but persist what did upload and report.
    await saveNow();
    throw failures[0];
  }
  if (!prep.manifest || !manifestSameSemantic(desired.manifest, prep.manifest)) {
    let uploaded;
    const replaceManifest = config.manifestId &&
      prep.manifestFile?.id === config.manifestId && !driveCanEdit(prep.manifestFile);
    try {
      uploaded = await uploadDriveManifest(desired.manifest,
        replaceManifest ? null : config.manifestId);
    } catch (e) {
      if (!config.manifestId || replaceManifest ||
          (e.status !== 404 && !driveUnwritable(e))) {
        await saveNow();   // persist space uploads that already landed
        if ((!config.manifestId || replaceManifest) && driveUnwritable(e)) {
          throw driveFolderReadOnly(e);
        }
        throw e;
      }
      // Unwritable/trashed manifest: a fresh one in the folder becomes the
      // authority (newest manifest wins); the old file is left untouched.
      try {
        uploaded = await uploadDriveManifest(desired.manifest, null);
      } catch (e2) {
        await saveNow();
        if (driveUnwritable(e2)) throw driveFolderReadOnly(e2);
        throw e2;
      }
    }
    config.manifestId = uploaded.id;
    config.manifestMeta = driveMeta({ ...uploaded, name: uploaded.name || DRIVE_MANIFEST_NAME });
    wrote = true;
  } else {
    config.manifestId = prep.manifestFile.id;
    config.manifestMeta = driveMeta(prep.manifestFile);
  }
  config.manifest = JSON.parse(JSON.stringify(desired.manifest));
  config.backupOnly = [...desired.backupOnly];
  config.tombstones = { ...desired.tombstones };
  delete config.snoozed;
  if (config.declined && !Object.keys(config.declined).length) delete config.declined;
  if (config.unwritable && !config.unwritable.length) delete config.unwritable;
  driveFailed = false;
  drivePending = false;
  if (wrote) config.last = store.backup.last = Date.now();
  await saveNow();
  updateBackupStatus();
  startDrivePoll();
  return true;
}

const drivePrint = () => JSON.stringify([store.order, store.spaces, store.folders,
  store.spaceFolders, store.backup.drive || null]);

async function applyDriveAdopt(prep, desired) {
  // Recovery copies first: replaced versions into history, deleted spaces
  // into Recently Deleted, before anything local changes.
  for (const id of prep.deletedIds) {
    if (store.spaces[id]) await archiveSpaceCopy(store.spaces[id], prep.tombstones[id]);
  }
  for (const e of prep.entries) {
    const prior = store.spaces[e.spaceId];
    if (e.space && prior && e.differing) {
      await recordVersion({ ...prior, settings: shareSettings(prior) }, e.space, true);
    }
  }
  await saveNow();
  if (drivePrint() !== prep.print) {
    const error = new Error('changed');
    error.driveChanged = true;
    throw error;
  }
  pendingEdits();
  const currentId = store.currentId;
  const currentReplaced = prep.entries.some(e => e.space && e.differing && e.spaceId === currentId);
  for (const e of prep.entries) {
    if (!e.space) continue;
    const settings = e.space.settings;
    delete e.space.settings;
    store.spaces[e.spaceId] = e.space;
    importSettings(e.spaceId, settings);
    driveWritten.set(e.spaceId, JSON.stringify(SpaceCodec.encode(e.space), null, 1));
  }
  for (const id of prep.deletedIds) {
    delete store.spaces[id];
    delete store.views[id];
    delete store.autoTidy[id];
    delete store.spaceThemes[id];
    delete store.spaceFolders[id];
    driveWritten.delete(id);
  }
  store.order = prep.projected.order.filter(id => store.spaces[id]);
  if (!store.order.length) {
    const s = newSpace('First space');
    store.spaces[s.id] = s;
    store.order.push(s.id);
    desired.active.push(s.id);
    desired.manifest = buildDriveManifest({ active: desired.active,
      folders: desired.manifest.folders, spaceFolders: desired.manifest.spaceFolders,
      tombstones: desired.tombstones, backupOnly: desired.backupOnly, deviceId: prep.deviceId });
  }
  store.folders = prep.projected.folders;
  store.spaceFolders = { ...prep.projected.assignments };
  if (store.collapsedFolders) {
    for (const id of Object.keys(store.collapsedFolders)) {
      if (!store.folders.some(f => f.id === id)) delete store.collapsedFolders[id];
    }
  }
  if (!store.spaces[store.currentId]) store.currentId = store.order[0];
  store.backup = { ...store.backup, drive: buildDriveConfig(prep, desired) };
  driveState = 'on';
  await saveNow();
  if (currentReplaced && store.currentId === currentId) {
    // Refresh in place: loadSpaceView would drop and re-request the editor
    // lock for the same space and leave this tab watching.
    space = store.spaces[store.currentId];
    closePanel(true);
    picked.clear();
    updatePickBar();
    undoStack = []; redoStack = [];
    nameEl.value = space.name;
    document.title = (space.name || 'Untitled') + ' — Arbor';
    applyTheme();
    syncDom();
    syncPositions();
    updateAutoTidySwitch();
  } else if (store.currentId !== currentId) {
    space = store.spaces[store.currentId];
    loadSpaceView();
    // loadSpaceView briefly watches while the editor lock is acquired;
    // wait for it so the upload below is not mistaken for a watching tab.
    for (let i = 0; i < 40 && watching; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (watching) { scheduleBackup(); return; }
  }
  await uploadDriveState(prep, desired);
}

async function applyDrivePrep(prep, choice) {
  const desired = desiredDriveState(prep, choice);
  if (choice === 'adopt') {
    await applyDriveAdopt(prep, desired);
    toast(`Adopted the Google Drive change: ${prep.counts.differingAny} replaced, ` +
      `${prep.counts.newActive} added, ${prep.counts.deleted} moved to Recently Deleted, ` +
      `${prep.counts.localOnly} kept from this device.` +
      (prep.counts.invalid ? ` ${prep.counts.invalid} damaged or oversized cloud file${prep.counts.invalid === 1 ? ' was' : 's were'} skipped.` : '') +
      driveSkippedNote);
  } else {
    await uploadDriveState(prep, desired);
    if (choice === 'reverse') {
      toast('Keeping this device’s save. Google Drive was updated to match it.' +
        driveSkippedNote);
    }
  }
}

function withDriveBackupLock(fn, ifAvailable = false) {
  if (!navigator.locks) return fn(true);
  return navigator.locks.request(STORE_KEY + '.backup',
    ifAvailable ? { ifAvailable: true } : {}, lock => fn(!!lock));
}

async function cancelDriveSync(prep, mode) {
  if (prep.sameFolder && store.backup.drive) {
    store.backup = { ...store.backup,
      drive: { ...store.backup.drive, snoozed: prep.fingerprint } };
    await saveNow();
  }
  drivePending = false;
  pauseDrive();
  if (!driveConfigured()) driveState = 'off';
  updateBackupStatus();
  toast(driveConfigured()
    ? 'Google Drive sync stays paused. Nothing was changed.'
    : 'Google Drive backup is not connected. Nothing was changed.');
}

/* One sync path for connect, the 30-second poll, focus/visibility and
   before-upload checks. Only the tab holding the token prompts; the
   check itself runs under the backup Web Lock (ifAvailable for polls,
   so another tab's backup is never queued behind a poll). */
async function driveSync(mode, lockHeld = false) {
  if (driveSyncBusy || driveDialogOpen) { drivePending = true; return; }
  if (recovery || preview || watching) return;
  if (mode !== 'connect') {
    if (driveState !== 'on') return;
    if (!driveTokenValid()) { pauseDrive(); return; }
    if (document.hidden) { drivePending = true; return; }
  } else if (driveState !== 'connecting') return;
  driveSyncBusy = true;
  try {
    await saveNow();
    pendingEdits();
    if (recovery || preview || watching || !driveTokenValid()) return;
    const print = drivePrint();
    let prep = null, applied = false, lockUnavailable = false;
    const fetchPrep = async () => {
      let folderId = store.backup.drive?.folderId || null;
      if (mode === 'connect') {
        const previous = store.backup.drive || null;
        const query = "mimeType = 'application/vnd.google-apps.folder' and trashed = false " +
          "and appProperties has { key = 'arborBackupFolder' and value = '1' }";
        const found = await driveFetch('/drive/v3/files?' + new URLSearchParams({
          q: query, orderBy: 'createdTime', pageSize: '100', spaces: 'drive',
          fields: 'files(id,name,createdTime,ownedByMe,isAppAuthorized,' +
            'capabilities(canAddChildren,canEdit))',
        }));
        const folders = found.files || [];
        // A tagged folder this account cannot add files to (read-only
        // share) or that this app is not authorized for can never take
        // a backup. Reconnecting after stopping backup must not loop
        // back onto it: skip it and create a fresh folder instead,
        // leaving the read-only folder untouched. A configured folder
        // is never switched silently, though; its write failure is
        // reported with the folder capability checked.
        const usable = folders.filter(f =>
          f.capabilities?.canAddChildren !== false && f.isAppAuthorized !== false);
        if (previous?.folderId && !folders.some(f => f.id === previous.folderId) &&
            !confirm('Your Arbor folder was not found in this Google account. ' +
              'It may be a different account, or the folder was deleted. ' +
              (usable.length
                ? 'Use the Arbor folder found in this account instead?'
                : 'Create a new Arbor folder in this account and upload this device?'))) {
          const error = new Error('Arbor folder not found in this Google account.');
          error.driveFolderMissing = true;
          throw error;
        }
        folderId = folders.some(f => f.id === previous?.folderId)
          ? previous.folderId : usable[0]?.id;
        if (!folderId) {
          const created = await driveFetch('/drive/v3/files?fields=' +
            'id,name,ownedByMe,isAppAuthorized,capabilities(canAddChildren,canEdit)', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Arbor', mimeType: 'application/vnd.google-apps.folder',
              appProperties: { arborBackupFolder: '1' } }),
          });
          folderId = created.id;
          driveWritten.clear();
        }
      }
      if (!folderId) { pauseDrive(); return null; }
      const files = await listDriveFiles(folderId);
      const manifestFiles = files.filter(f => f.appProperties?.arborSyncManifest === '1')
        .sort((a, b) => String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')) ||
          String(b.createdTime || '').localeCompare(String(a.createdTime || '')));
      const manifestFile = manifestFiles[0] || null;
      // A damaged manifest aborts here, before any space is downloaded or
      // anything is overwritten.
      const manifest = manifestFile ? await downloadDriveManifest(manifestFile) : null;
      const previous = store.backup.drive
        ? JSON.parse(JSON.stringify(store.backup.drive)) : null;
      if (mode === 'connect' && previous) delete previous.snoozed;   // explicit reconnect re-asks
      const result = await prepareDriveSync(folderId,
        files.filter(f => f.appProperties?.arborBackupFile === '1'),
        manifestFile, manifest, previous, mode);
      result.print = print;
      return result;
    };
    const checkAndApply = async () => {
      prep = await fetchPrep();
      if (!prep || prep.needsDialog || prep.snoozedBlock) return;
      await saveNow();
      if (drivePrint() !== print) {
        const error = new Error('changed');
        error.driveChanged = true;
        throw error;
      }
      await applyDrivePrep(prep, mode === 'connect' ? 'silent' : 'upload');
      applied = true;
    };
    if (lockHeld) await checkAndApply();
    else {
      await withDriveBackupLock(async lock => {
        if (!lock) { lockUnavailable = true; return; }
        await checkAndApply();
      }, mode === 'poll' || mode === 'focus');
    }
    if (lockUnavailable || applied || !prep) return;
    if (prep.snoozedBlock) { drivePending = false; updateBackupStatus(); return; }
    // Ask outside the backup lock; re-check that nothing changed meanwhile.
    await saveNow();
    if (drivePrint() !== print || preview || watching || recovery || !driveTokenValid()) {
      driveState = 'on';
      scheduleBackup();
      return;
    }
    pendingEdits();
    driveDialogOpen = true;
    let choice;
    try {
      choice = await askDriveConflict(prep);
    } finally {
      driveDialogOpen = false;
    }
    if (choice === 'cancel') { await cancelDriveSync(prep, mode); return; }
    await saveNow();
    if (drivePrint() !== print || preview || watching || recovery || !driveTokenValid()) {
      toast('Spaces changed while choosing. Checking Google Drive again.');
      driveState = 'on';
      scheduleBackup();
      return;
    }
    if (lockHeld) await applyDrivePrep(prep, choice);
    else await withDriveBackupLock(() => applyDrivePrep(prep, choice));
  } catch (e) {
    if (e.driveChanged) {
      // Another tab (or typing here) changed spaces during the check:
      // re-check shortly instead of applying a stale decision.
      if (driveState === 'connecting') driveState = 'on';
      scheduleBackup();
      return;
    }
    drivePending = false;
    if (e.driveFolderMissing) {
      pauseDrive();
      driveState = 'paused';
      updateBackupStatus();
      toast('Google Drive backup paused: your Arbor folder was not found in this Google account. Nothing was changed. Reconnect with the account that has it, or confirm to switch folders.');
    } else if (e.status === 401) {
      pauseDrive();
      driveState = 'paused';
      updateBackupStatus();
      if (mode === 'connect') throw e;
      toast('Google Drive backup paused. Reconnect from Back up.');
    } else if (e.damagedManifest) {
      driveFailed = true;
      pauseDrive();
      driveFailed = true;
      driveState = 'paused';
      updateBackupStatus();
      if (mode === 'connect') throw e;
      toast('Google Drive sync is paused: the Arbor sync manifest in Drive is damaged. Nothing was overwritten.');
    } else {
      driveFailed = true;
      if (driveState === 'connecting') driveState = driveConfigured() ? 'paused' : 'off';
      updateBackupStatus();
      if (mode === 'connect') throw e;
      if (mode === 'upload') toast('Google Drive backup failed' + (e.status ? ' (' + e.status + ')' : '') + ': ' + e.message);
      // Poll/focus failures only show in the status; no toast spam.
    }
  } finally {
    driveSyncBusy = false;
    // Poll whenever Drive is on, not only after a fully successful
    // upload, and retry work that arrived while this sync was busy
    // instead of leaving it pending until the next edit.
    if (driveState === 'on') startDrivePoll();
    if (drivePending && driveState === 'on' && driveTokenValid() && !driveDialogOpen) scheduleBackup();
    updateBackupStatus();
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
  if (!advancedOn()) return;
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
  const estimate = advancedOn() ? storageUsage(JSON.stringify(prepared).length * 2) : null;
  const storageNote = estimate && estimate.fraction >= STORAGE_WARN
    ? ` Restoring would bring browser storage to about ${storageEstimateText(JSON.stringify(prepared).length * 2)} of the typical limit.` : '';
  if (!confirm(`Restore ${prepared.length === 1 ? '1 space' : prepared.length + ' spaces'} (${noteCount} notes) from this backup? Your current spaces stay; changed copies come back as “(from backup)”.${storageNote}`)) {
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
    reactivateDriveSpace(s.id);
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
  items.push('-', { text: 'Download all spaces', run: downloadAllSpaces });
  if (advancedOn()) items.push({ text: 'Download protected backup', run: downloadProtectedBackup });
  showMenu(items, x, y);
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
  // Startup prompt for each destination that is not connected now and
  // was not dismissed. A folder this browser cannot pick is not offered;
  // a configured Drive always starts paused (memory-only token), so it
  // prompts to reconnect until dismissed or connected. Watching is not
  // gated here: loadSpaceView watches briefly while the editor lock is
  // acquired, and refreshConnectPrompt (called from setWatching) keeps
  // the card hidden until this tab can edit.
  if (!preview && !recovery) {
    const dismissed = connectPromptDismissed();
    connectPrompt = new Set();
    if (canPickFolder && backupState !== 'on' && !dismissed.folder) connectPrompt.add('folder');
    if (GOOGLE_DRIVE_CLIENT_ID && driveState !== 'on' && !dismissed.drive) connectPrompt.add('drive');
    if (!connectPrompt.size) connectPrompt = null;
  }
  updateBackupStatus();
  if (backupState === 'on') runBackup();
}
