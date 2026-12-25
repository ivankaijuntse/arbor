// Google Drive sync: adopt/reverse choice, desired state, uploading.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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
        // No Range header means Drive holds no bytes yet: resume at 0,
        // not at the chunk end (same reading as resync above).
        const range = response.headers.get('Range');
        const next = range ? Number(range.split('-')[1]) + 1 : 0;
        const advanced = next > offset;
        offset = next;
        if (advanced) failures = 0;
        else {
          // A 308 that does not advance (or regresses) counts toward
          // the failure bound, so it cannot loop forever.
          if (++failures > 5) {
            throw new Error('Google Drive resumable upload made no progress.');
          }
          await pause(1000 * 2 ** (failures - 1));
        }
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

