// Computer-folder backup, backup status, startup connect prompt.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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

