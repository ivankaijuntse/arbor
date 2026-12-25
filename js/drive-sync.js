// Google Drive two-device sync: manifest, inspecting the cloud state.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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

