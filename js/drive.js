// Google Drive backup: sign-in, Drive file access, uploads of single files.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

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
