// Downloading and restoring backups, the Back up menu, backup startup.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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
