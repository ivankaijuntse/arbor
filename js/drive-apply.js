// Google Drive sync: applying the cloud state, the one sync path.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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
