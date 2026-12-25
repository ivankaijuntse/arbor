# Arbor: notes for whoever works on this next

Read [AGENTS.md](AGENTS.md) for the shared multi-agent workflow (Codex, Claude Code, and possibly several Muse accounts, each with separate memory and connections; this repo is the shared source of truth).
This file records implementation details, decisions and checks. See
[README.md](README.md) for the user's guide. For coding work, follow
[PONYTAIL.md](PONYTAIL.md) (lazy senior dev mode, default level full).

**Standing rule: update the context files every time you do something.**
After every action — feature, fix, revert, docs edit, or investigation that
leads to a decision — update the context files in the same change, before
calling the work done: a dated Recent work entry in NOTES.md plus the
reference sections it affects (Features, Code map, Data shapes, Gotchas,
Known limits), README.md for usage/setup changes, AGENTS.md for workflow
changes. Not just a log line: write what the next agent needs to use or
maintain the thing without reading your diff. Context that lives only in a
commit message, PR description or one account's memory is unfinished work.


## Recent work

Add the newest entry first. Record each action, its reason, affected files, checks
and any remaining work. Keep the reference sections below current.

- **2026-12-25** — Google Drive resumable uploads for large space
  files (board #568, owner dispatch; review #538 item 2): space files
  over 5 MiB now upload through a Drive resumable session
  (`driveResumableUpload` in `js/drive-upload.js`, rebased onto the
  `js/backup.js` split in board #592 with behavior unchanged) instead of multipart —
  initiate with the same metadata (`uploadType=resumable`,
  `X-Upload-Content-Type/Length`), then PUT 2 MiB chunks (multiple of
  256 KiB) to the `Location` session URI, resuming from the `Range` a
  308 reports; network/429/5xx failures re-query session status
  (`Content-Range: bytes */total`) and retry with bounded backoff, and
  an expired session (404) restarts once. Errors keep the
  status/reason shape, so unwritable-file replacement and
  read-only-folder handling are unchanged; the OAuth app is **not**
  published by this change (owner step, still pending). Files at or
  under 5 MiB and the manifest stay multipart. New mocked-Drive
  regression test uploads a >5 MiB file with a partially-kept first
  chunk and a 500 mid-upload, then a resumable PATCH update, asserting
  byte-identical assembly and no multipart call. Checked: scripts
  parse; the upload logic also exercised in a Node harness against a
  mock session server (partial chunk, 500 retry, expired-session
  restart all reassemble byte-identical); the Chrome suite needs CI
  (no Chrome in the builder workspace), so CI is the check of record.
  Live Drive upload of a >5 MiB space remains untested (needs the
  owner's account). Tier B second review (board #595/#596) then fixed
  the chunk-path 308 handling: a 308 with no `Range` header means
  Drive holds no bytes, so the upload resumes at 0 (not the chunk
  end), and a non-advancing/regressing 308 counts toward the bounded
  failure limit with backoff instead of resetting it. The regression
  test now also covers a zero-kept first chunk resuming from 0 and an
  expired-session 404 restarting once, both byte-identical.
- **2026-12-25** — Node-only unit tests for pure logic (board #572,
  from the #538 codebase review item 6): new `tests/unit.test.cjs`
  loads `js/codec.js`, the pure layout section of `js/store.js`
  (sliced between its section markers: `layoutGraph`, `GAP`/`MIN_EDGE`,
  `layoutSubtree`) and `js/layout.js` into one `node:vm` script with
  `store`/`systemDark`/`space`/`N`/`radius` stubbed (fixed radius 40),
  mirroring the browser's shared top-level scope without a browser or
  new dependencies. It pins codec round-trips and version selection
  (link v5–v8, file v4–v7, binary space/backup payloads, legacy link
  rows, link size limits), `normalizeSpace` (legacy parents, loop
  breaking, hostile-id remapping, flag/coercion rules, tie-description
  migration), and layout math (`layoutSubtree` non-overlap,
  `branchSlots`/`branchDistance`, `tiesCross`/`lineCovers`,
  `layoutScore`/`spaceStats`, canonical `freshTidy` from scrambled
  starts, pins and unconnected notes unmoved). Run it alone with
  `npm --prefix tests run test:unit` for fast feedback; it also runs
  inside `npm --prefix tests test` before the Chrome suite, which
  stays the integration suite in `tests/arbor.test.cjs`. No app code,
  behavior, or save-format change. Checks: CI Chrome regression tests
  on the PR are the check of record (the builder workspace does not
  execute the cloned tree); if the `store.js` layout markers move,
  the harness fails loudly instead of testing nothing.

- **2026-12-25** — Dependabot version updates (board #573, review
  #538 item 8): new `.github/dependabot.yml` (version 2) opens weekly
  update PRs for the repo's only pinned dependencies — the SHA-pinned
  actions in `.github/workflows/` (`github-actions`, directory `/`)
  and the exact-pinned `playwright-core` in `tests/package.json`
  (`npm`, directory `/tests`). The app itself stays dependency-free;
  Dependabot alerts were already enabled (2026-12-14 entry below),
  this adds the missing version-update proposals. Update PRs run the
  normal Chrome regression CI, are exempt from the context-.md
  policy check, and merge through the integrator like any other PR —
  nothing auto-merges. Pinned by `tests/dependabot-config.test.cjs`
  (wired into the `tests/package.json` test script), which asserts
  both ecosystems, directories and the weekly interval. Checked:
  YAML parses, the new test passes locally (1/1); full suite is CI.

- **2026-12-25** — Storage usage meter in Advanced mode (board #569,
  from the #538 review item 3): `storageUsage`/`formatBytes`/
  `storageEstimateText`/`warnStorageFull` in `js/store.js` sum every
  localStorage key+value as UTF-16 against a conservative 5 MiB typical
  limit (browsers cap localStorage around 5–10 MiB; IndexedDB-primary
  stays owner-deferred). Space statistics (already Advanced-only) shows
  a meter bar (`#storageMeter` in `index.html`, styles in `style.css`),
  a Browser storage row and an over-70% warning note; `persistStore`
  (`js/backup.js`) toasts once per session when a save crosses 70%
  (Advanced only, re-arms after dropping below). Pre-import estimates:
  document import (`importDocuments` in `js/spaces.js`) estimates the
  parsed notes' stored size and asks before inserting when the
  projection reaches 70% (cancel imports nothing); backup restore
  (`restoreBackup`) adds the same projection to its confirm. No
  data-shape change. Tests: stats test pins the meter/note, the
  over-70% warning with a filler key, and a cancelled pre-import
  estimate. Checked: CI Chrome regression tests on the PR are the
  check of record (local suite not run this run).

- **2026-12-25** — `js/backup.js` split along its section banners
  (board #570, from the #538 codebase review): the 2,363-line file is now
  seven classic scripts loaded in the same order at the same point in
  `index.html` — `backup.js` (backup state/constants, Recently Deleted,
  version history, local recovery), `folder-backup.js` (computer-folder
  backup, status, startup connect prompt), `drive.js` (Drive sign-in and
  file access), `drive-sync.js` (sync manifest, inspecting cloud state),
  `drive-upload.js` (adopt/reverse choice, desired state, uploading),
  `drive-apply.js` (applying cloud state, `driveSync`), and `restore.js`
  (download/restore, Back up menu, `initBackup`). Move-only: concatenated
  non-blank lines are identical to the old file apart from the standard
  per-file headers, so behavior, formats and the Drive client ID location
  (`js/backup.js`, which tests substitute) are unchanged. New regression
  test asserts no duplicate top-level declarations across all shared-scope
  scripts (concatenated compile catches let/const/class clashes; a
  column-0 scan catches duplicate function/var, which JS would silently
  override). Checked: all scripts parse, the two static tests pass
  locally (including a negative duplicate check); the full Chrome suite
  is CI (no Chrome in the builder workspace), so CI is the check of
  record. Tier B (sync/data-loss area, >300 lines moved).

- **2026-12-25** — Apache 2.0 license added (board #563, owner
  dispatch): new root `LICENSE` with the verbatim Apache License 2.0
  text (GitHub license template, appendix placeholders unchanged) and
  a License section at the end of `README.md` linking to it. No code
  changes. Checked: no prior `LICENSE`/`LICENSE.md` on `main`, no open
  PR touching these files; CI Chrome regression tests on the PR are
  the check of record (docs-only change).

- **2026-12-23** — README rewritten for outside readers (board #351,
  owner dispatch): `README.md` is now a short front door (what Arbor
  is, why, live link, getting started, feature summary, status, tech,
  local run and test commands) with no philosophy framing. The full
  previous README — detailed user guide, controls, sharing/backup/data
  behavior, running locally, regression-test and policy-check detail,
  file table, and tutorial notes — is preserved verbatim (headings
  demoted one level) in the appendix at the end of this file, so no
  content was lost in the move. No code changes. Checked: live site
  link opened and serving Arbor; internal links (`privacy.html`,
  `NOTES.md`, `AGENTS.md`, `assets/icon-180.png`) exist in the repo;
  CI Chrome regression tests on the PR are the check of record for
  the suite (docs-only change).

- **2026-12-23** — Tutorial showcases only non-advanced features
  (board #345, owner dispatch): the showcase drops from ten steps to
  nine — the Collapse/Focus step is removed, Present/statistics leave
  the export step (now just **Export a space**), password protection
  leaves the share step (lock artwork replaced with a link card), and
  Recently Deleted leaves the backup step. Orphaned demo CSS
  (`.demo-focus`, `.demo-badge`, `.demo-lock`, `.demo-arrow`) deleted
  from `style.css`. The features themselves are unchanged and still
  gated by Advanced mode; only tutorial code/copy (`js/tutorial.js`),
  the README Tutorial section and the Advanced-mode reference above
  changed. The tutorial regression test pins the nine-step list and
  asserts no collapse/focus/present/password/Recently
  Deleted/advanced wording in any caption or cue. Checked: scripts
  parse; walked the tutorial end-to-end in headless Chromium at
  1280×800 and 390×844 (9 steps, Done closes, no console errors);
  the full Chrome suite needs CI (no Chrome in the builder
  workspace), so CI is the check of record for the suite.

- **2026-12-23** — Privacy policy contact email filled in (PR #109,
  board #343): the owner replaced the `[owner contact email — to be
  added]` placeholder in `privacy.html`'s Contact section with
  **support.arbornotes@gmail.com**, alongside the existing link to
  GitHub issues. This closes the placeholder step the board #338 entry
  below flagged as required before submitting the page for Google
  OAuth brand verification; it changes no app code, data handling, or
  privacy claims, and does not itself submit anything for
  verification — the Search Console homepage-ownership step and the
  verification submission remain owner-side. The HTML comment above
  the Contact paragraph still tells the owner to replace the
  placeholder and is now stale; remove it in a later touch of
  `privacy.html` (left alone here: docs-only change).

- **2026-12-23** — Privacy policy page for Google OAuth brand verification
  (board #338): new standalone `privacy.html` (no scripts, own restrictive
  CSP, Arbor palette, dark via `prefers-color-scheme`) at
  https://ivankaijuntse.github.io/arbor/privacy.html once merged, linked
  from the Controls help panel in `index.html` and from README. Every claim
  verified against code: only Google scope is `drive.file`
  (`js/backup.js` `DRIVE_SCOPE`), token memory-only ~1h, notes in
  localStorage/IndexedDB, folder backup via `showDirectoryPicker`, no
  analytics/ads/tracking/cookies anywhere in `js/`+`index.html` (only
  network calls are GIS + Drive API, loaded only when Drive backup is
  chosen). Includes Limited Use statement, retention/deletion and
  myaccount.google.com/permissions revocation. Contact email is an owner
  placeholder to fill before submitting for verification (GitHub issues
  linked meanwhile). Homepage-ownership Search Console step is owner-side,
  separate. Pinned by a static regression test (link + load-bearing
  claims). Tier B (auth/data claims) — integrator review.

- **2026-12-22** — UI chrome declutter (board #319), owner dispatch:
  (1) Tidy has no keyboard hotkey — the `t` binding (`js/spaces.js`),
  the help-panel/panel-button/right-click-menu `T` mentions
  (`index.html`, `js/canvas.js`) and README are removed; panel and
  right-click Tidy are unchanged. (2) The Controls help panel starts
  closed on every load (`setHelp(true)` in `js/boot.js`;
  `helpHidden` now defaults true in `js/store.js`, field kept for
  store compatibility) — the **Controls** button opens it for the
  session. (3) **Replay tutorial** (`#tutorialBtn` in the Controls
  panel, wired in `js/boot.js` to `openTutorial`) replaces the
  spaces-menu **Tutorial** item; note the Controls panel is hidden
  at phone widths, so replay is desktop-only unless that changes.
  (4) The spaces menu no longer duplicates **Back up**
  (`backupMenuItems` deleted from `js/backup.js`); the top-bar
  **Back up** button and `openBackupMenu` are unchanged, so backup
  functionality is untouched. Tests: `t`-press tidy cases now click
  `#tidyBtn` (one pins that `t` alone moves nothing), the backup
  helper goes through `#backupStatus` and asserts no spaces-menu
  **Back up**, and the tutorial test asserts Controls start closed,
  no spaces-menu **Tutorial**, and replay from the panel.

- **2026-12-18** — Integrator-policy CI check
  (`tests/integrator-policy.cjs`, run by `npm --prefix tests test` after
  the stale-snapshot guard, reusing its `refs/guard/*` refs; skips outside
  PR CI, `POLICY_HEAD`/`POLICY_BASE` override for tests). Extends the
  guard rather than duplicating it: the guard covers stale copies and
  divergence vs `main`; the policy check fails a PR that changes
  non-Markdown files without updating a context .md (`NOTES.md`,
  `AGENTS.md`, `README.md`, `CLAUDE.md`; `[context-ok]` commit marker or
  dependabot exempt) and warns (does not fail) above 300 changed lines so
  the integrator routes a second review. Diff scope against a task packet
  is not mechanically checkable and stays with the integrator. Pinned by
  `tests/integrator-policy.test.cjs` (5 tests, throwaway git repos).
  Required-check readiness verified the same day: the PR check context is
  exactly `Chrome regression tests`, and the `Protect published main`
  ruleset (id 29515612) has no required-status-checks rule — only PR
  required (0 approvals), deletion and non-fast-forward blocked. Making
  the check required is an owner/admin ruleset edit; exact settings are
  recorded under Known limits. Until then the check is advisory and must
  not be merged past when red.

- **2026-12-18** — Google Drive "not work" hardening, at the owner's
  report after two-device sync landed: the live sign-in leg was verified
  (popup reaches Google with the right client/scope/origin, no config
  error), so the fixes target the silent/stuck failure modes after it.
  Sign-in failures now name the Google error instead of a generic toast
  (`access_denied` explains the Testing/test-user block; a missing
  `drive.file` grant and a blocked popup say so), and a denied attempt
  makes the next connect force the consent prompt instead of silently
  failing again. Connecting can no longer sit on **Connecting** forever
  when the check never ran (tab started watching, preview opened, sync
  busy). Work that arrived while a sync was busy is retried when it
  finishes, and the 30-second poll starts whenever Drive is on, not
  only after a fully successful upload. The Drive folder listing
  follows `nextPageToken` (a first-page-only list could miss the
  manifest in a large folder). Reconnecting when the configured Arbor
  folder is not in this Google account (wrong account or deleted
  folder) now asks before switching/creating a folder instead of
  silently splitting sync across accounts; cancelling pauses with
  nothing changed. Drive failure toasts include the HTTP status.
  Checks: scripts parse; the seven mocked Drive regression tests pass
  locally in sandbox Chromium (new test covers access_denied naming +
  consent retry, paginated listing, folder-switch cancel/accept, and
  fails on the old code; also fixed a poll-timer race in the folders
  test). Live retest still needs the owner: if the toast now says
  `access_denied`, the fix is owner-side (add the account as a test
  user or publish the OAuth app).

- **2026-12-18** — Adding an unattached note under Auto tidy no longer
  moves existing notes, at the owner's report. Root cause: although
  `freshTidy` restored loose notes afterwards, `seedFreshLayout`
  ring-seeded them around the anchor and they acted as obstacles
  (`separateRoots`, `tidyPositions`, `placeGroup`, `reduceCrossings`,
  and the `layoutScore` pass choice), so a new loose note could push a
  connected branch aside. Unconnected notes are now invisible to Auto
  tidy layout (`freshLoose` in `js/layout.js`: not seeded, no root-row
  or separation slot, not obstacles, ignored by the fresh score);
  manual Tidy still steers around them. `createNote` (`js/render.js`)
  shifts only the new note to the nearest clear spot (`clearRoot`) if
  it would overlap an existing note while Auto tidy is on. Regression
  test: six chains of four, add a far unattached note, finish its
  title, then add one overlapping a branch — existing positions
  byte-identical throughout, new note clear; fails on the old code.
- **2026-12-18** — Note context menu reliability and completeness, at the
  owner's request ("right click note to have menu to delete and do other
  actions"): the single-note menu (`nodeMenu` in `js/canvas.js`) already
  had Delete/branch/oppose/pin/color/collapse/tidy/detach but no
  Copy/Duplicate/Focus, touch had no way to open it, and a right-click
  drifting over the 4px drag threshold silently cancelled. Now the menu
  also offers Focus (opens the note with focus tools on), Copy and
  Duplicate (Copy also in read-only previews, with Open/Focus/collapse);
  a touch/pen long-press (500ms, cancelled by moving) on a bubble opens
  the same menu and its release/slide neither opens nor drags the note;
  and a right-click released within 40px on the same bubble opens the
  menu even after drifting, while right-drag onto another bubble still
  connects/opposes. Delete keeps Recently Deleted/undo semantics.
  README controls updated. Checks: new regression test covers menu
  contents, Esc/outside dismissal, drift right-click, Copy+paste, Focus,
  right-drag connect, long-press, and menu Delete with branches moving
  up plus undo; after merging current main (fade7a5, PRs #80/#79) to resolve
  the NOTES.md conflict, full suite 82/82, scripts parse.
- **2026-12-18** — Google Drive two-device sync, at the owner's request
  before publishing the OAuth app: an `Arbor sync.json` manifest in the
  Arbor Drive folder (`appProperties.arborSyncManifest=1`, JSON
  `{format:'arbor-drive-sync',version:1,updatedAt,deviceId,active,
  folders,spaceFolders,tombstones,backupOnly}`) is now the authority for
  active vs backup-only spaces, space order, folders/assignments and
  deletions; space files are tagged `appProperties.arborRole`
  `active|backup` (metadata PATCH on role change). `driveSync` in
  `js/backup.js` is the one path for connect, a 30-second poll while
  connected, focus/visibility, reconnect and before-upload checks: a
  remote change differing from this device pauses uploads and asks
  **Adopt cloud change** / **Reverse it (keep local)** / **Cancel** with
  differing/new-active/deleted/backup-only/local-only/folder-order/
  damaged/local-also-changed counts. Adopt replaces matching spaces
  (history first), adds new active spaces with folders/order, moves
  tombstoned spaces to Recently Deleted (`archiveSpaceCopy`), keeps
  local-only and backup-only local spaces (the latter excluded from
  sync); reverse uploads local spaces/folders/order, turns cloud-only
  active spaces backup-only and tombstones locally deleted ones.
  Backup-only files are never imported or overwritten automatically;
  deleting a space tags its file backup and tombstones it instead of
  deleting the Drive file, restoring re-activates it, and permanently
  deleting from Recently Deleted leaves the backup file. Cancel clears
  the token, pauses and snoozes that remote fingerprint until reconnect.
  A damaged manifest aborts paused with nothing overwritten; damaged
  spaces are counted and skipped. Pre-manifest saves migrate: a
  configured/matching device silently builds the manifest from local
  active/folders/order plus declined/deleted backup-only files, a
  differing one uses the dialog first. Folder create/rename/delete/
  file/unfile, new space and delete space now schedule backup (collapsed
  folders stay local-only); `syncStore` applies a tab's space/folder
  reorder since its baseline so adopted/local order persists across
  tabs. Checks: scripts parse; the six mocked Drive regression tests
  (both destinations, conflict/migration, folders/order adopt +
  folder-only poll + cancel snooze, tombstone adopt/restore/reverse/
  delete-tag, migration + damaged manifest, empty client ID) pass in a
  sandbox-Chromium file harness. The official Chrome suite still needs
  CI (no Chrome in the implementing workspace), and live two-device
  sync still needs the owner's test; the OAuth app is still in Testing
  (test users only) until the owner publishes it.
- **2026-12-18** — Google Drive sync-conflict dialog, before the owner
  publishes the OAuth app: connecting Drive now checks the existing cloud
  save first (`connectDriveAfterSignIn`, `prepareDriveConnect`,
  `askDriveConflict` in `js/backup.js`; `#driveConflictDialog` in
  `index.html`). A differing save from another device (first connect here, a
  different account/folder, or cloud files changed/appeared since this device
  last knew) asks **Use cloud save** / **Keep local save** / **Cancel** with
  counts, before anything is overwritten. Use cloud replaces matching spaces
  (prior local version forced into version history), adds cloud-only spaces
  unfiled, keeps local-only ones and uploads them; Keep local overwrites
  matching cloud files, leaves cloud-only files in Drive, and remembers them
  as declined by metadata so reconnects only re-ask when they change (if a
  later change reopens the dialog, Use cloud then adds them). Cancel changes
  nothing. Per-file `modifiedTime`/`size`/`md5Checksum` are tracked in
  `store.backup.drive.files` (old `{id, name}` entries migrate by one
  download-and-compare); damaged/oversized cloud files are counted and
  skipped, never deleting local spaces. Checks:
  scripts parse; mocked GIS/Drive regression test covers 401 during the
  check, Cancel, Keep local, no re-ask, changed-cloud re-ask, Use cloud
  (replace/add/keep, history retained) and a fresh device choosing cloud.
  The official Chrome suite runs in CI (no Chrome in the implementing
  workspace; the Drive tests passed in a sandbox-Chromium harness). Live
  two-device conflict flow still needs the owner's test; the OAuth app is
  still in Testing (test users only) until the owner publishes it.
- **2026-12-18** — Example space no longer changes when Auto tidy is
  turned on, at the owner's report: `loadExample` (`js/spaces.js`) laid
  the example out with manual `tidyPositions(root)`, while the Auto tidy
  switch runs canonical `freshTidy()`, so toggling rearranged a graph
  that had not changed. The example button only shows in an empty space
  (`#empty` hides once a note exists), so the example now loads with
  `freshTidy()` itself and toggling Auto tidy on is a fixed point.
  Regression test snapshots all 13 example positions, turns Auto tidy
  on, and asserts none move.
- **2026-12-18** — Auto tidy no longer moves unconnected notes (no
  parents, children, or oppositions): `seedFreshLayout` gives them no
  slot in the root row and `freshTidy` restores their positions after
  the pass, so a new loose note stays where the user put it. Connected
  roots still line up canonically. Tests updated to the new semantics.
- **2026-12-18** — Live Google Drive backup verified by the owner after
  publish (PR #67): sign-in first failed with Error 403 `access_denied`
  because the Google OAuth app is in Testing and the owner's account was not
  yet a test user; after adding their account as a test user, connecting
  Google Drive and backing up worked. The OAuth app is still in Testing, so
  only test users can connect until the owner publishes the app (and
  completes any brand verification Google requires); `drive.file` is the
  only scope.
- **2026-12-18** — Stale-snapshot guard CI
  (`tests/stale-snapshot-guard.cjs`, first step of the regression suite),
  at the owner's request after stale-snapshot PRs reverted merged work
  three times (#52 over #51, #61 over #60, #69 dropping #68's notes
  entry). On every PR it fails when (1) a touched file is byte-identical
  to an older version of itself on `main` (last 40 first-parent commits)
  while differing from current `main`, or (2) the branch diverged behind
  `main` and touches files `main` changed since divergence. Intentional
  restores/reverts bypass with `[stale-snapshot-ok]` in a commit message.
  Simulated against the last 25 merged PRs before landing: flags #52,
  #61 (stale) and #53, #64 (intentional restores), passes the other 21;
  it does not catch a partial stale merge whose resulting file is a new
  combination (#69). A red guard means rebase onto current `main`,
  inspect the diff for reverted work, and push only the intended files —
  never merge past it with the marker unless the revert is the point of
  the PR. It runs inside the existing regression workflow rather than
  its own because the agents' GitHub app lacks workflows write
  permission (pushing `.github/workflows/*` returns 403); split it into
  its own workflow if that permission is ever granted. Locally it skips
  (no PR context); `GUARD_HEAD`/`GUARD_BASE` override refs to simulate
  past PRs.
- **2026-12-18** — Auto tidy no longer moves unconnected notes (no
  parents, children, or oppositions): `seedFreshLayout` gives them no
  slot in the root row and `freshTidy` restores their positions after
  the pass, so a new loose note stays where the user put it. Connected
  roots still line up canonically. Tests updated to the new semantics.
- **2026-12-18** — Direct Google Drive backup, at the owner's request, alongside
  the computer folder: one **Back up** button (top bar and spaces menu) opens
  a menu with **Computer folder** and **Google Drive** options plus the two
  downloads; both destinations can run at once (`openBackupMenu`,
  `connectDrive`, `writeDriveBackup` in `js/backup.js`; multi-tab handling in
  `syncStore`, `js/store.js`; CSP in `index.html`). Drive uses Google Identity
  Services loaded on demand, `drive.file` scope only, a memory-only token, and
  an app-created "Arbor" folder in My Drive holding the same per-space
  `.arbor` files. The owner's Google Cloud OAuth web client ID is now set in
  `GOOGLE_DRIVE_CLIENT_ID` in `js/backup.js` (public identifier, safe to
  commit; no secret is used). Live Google sign-in and backup were verified
  by the owner on 2026-12-18 after adding their account as an OAuth test
  user (see the entry above); the OAuth app remains in Testing, so public
  availability is still pending publish. Checks: scripts parse; new
  regression tests mock GIS and the Drive API (no real Google calls) covering
  both destinations together, same-file updates, 401 pause/reconnect,
  stop-Drive, cancelled sign-in and the empty client ID. The official Chrome
  suite runs in CI on the PR (no Chrome in the implementing workspace; an
  equivalent sandbox run passed the backup/CSP tests, with 13 pre-existing
  sandbox-artifact failures reproducing on clean `main`).
- **2026-12-18** — Fixed the union-find `find` from the audit fixes below:
  it was recursive, so a very large import whose last note mentions the
  chain's first note still overflowed the stack (the plain chain never
  searches deep, which is why it looked fixed). `find` is now iterative
  with path halving; a 20,001-note chain test covers it and fails on the
  old code. Also: a long-press that slides off a folder header no longer
  swallows the next tap, and README documents long-press folder menus and
  the one-parent limit above 3,000 imported documents.
- **2026-12-18** — Audit fixes for PRs #60–#64: folder headers are inert
  in read-only previews (`toggleFolder`/`folderMenu` guard `readOnly()`,
  header context menu only when filing is allowed) and long-press opens
  the folder menu on touch; auto-connect title mentions are indexed by
  first word (50k-word text + long title: ~1.5s to ~19ms) and the cycle
  check is iterative with a topological order, switching to one parent
  per note with union-find above 3,000 notes so a 20,000-note mention
  chain completes instead of overflowing the stack. Folder test covers
  the preview guard.
- **2026-12-18** — Restored collapsible folders (PR #60), silently
  reverted by PR #61's stale-snapshot push; cherry-picked onto current
  main, keeping the auto-connect audit fixes and the Auto tidy rework.
- **2026-12-18** — Auto tidy prefers perfectly tidy over not moving
  existing notes, at the owner's request, in regular mode as well as on
  toggle-on: toggling could change a space's shape because the pre-toggle
  positions still seeded choices (root places, drag anchors, group
  relaxation, fan headings). `freshTidy`/`seedFreshLayout` in
  `js/layout.js` now seed canonically from the graph (starting root
  anchored, other roots in a stored-order row, notes ring-seeded
  breadth-first, pins kept), tidy, and repeat while `layoutScore`
  improves, keeping the best pass; `fixedAfterDrag` and the drag anchor
  are deleted (`js/store.js`, `js/canvas.js`, toggle-on in `js/spaces.js`
  calls `freshTidy`). Tests updated to the new semantics: dragged
  branches return to their canonical slot, scrambling then toggling
  settles identically, isolated roots line up in stored order, shared
  branches still uncross and clear with only the starting root fixed.
- **2026-12-18** — Folders in the spaces menu are collapsible, at the
  owner's request: clicking a folder header toggles it (`toggleFolder` in
  `js/search.js`, header in `js/spaces.js`), hiding its spaces behind a
  chevron and count; state persists in `store.collapsedFolders` (validated
  in `decodeStore`, merged across tabs like `spaceFolders`, not in backups).
  Rename/delete moved to right-click on the header (`onContext` in
  `showMenu`, `js/canvas.js`), and the folder menu also offers
  collapse/expand. Folder test extended: collapse hides spaces, survives
  reload, expands again, delete via right-click. Checks: full suite local.
- **2026-12-18** — Auto-connect audit fixes: title mentions also match
  the basename after the last ` / ` (subfolder imports title notes
  `Sub / Name`, but other notes mention just `Name`; without this the
  keyword fallback could link backwards), and candidate generation uses
  an inverted index over distinctive terms instead of comparing every
  pair — 2,000 synthetic notes went from ~8.8s of frozen tab to ~86ms,
  same connections on the test set. Regression test for subfolder
  basename matching.
- **2026-12-18** — Import auto-connect (`suggestImportLinks` in
  `js/spaces.js`, called by `importDocuments`): imported notes are analyzed
  locally — title mentions (multi-word titles strongest; single-word only
  when the word is rare in the set) and TF-IDF cosine over distinctive
  keywords (threshold 0.35, broader note becomes parent). Candidates are
  taken best-first, at most two parents per note, cycles refused, and the
  user confirms before any link is applied (cancel imports unconnected, as
  before). Opposition ties are never guessed; no server or model, text
  never leaves the browser. Root becomes the note with most children when
  connected. Regression test imports related/unrelated Markdown and
  accepts the prompt.
- **2026-12-17** — Import documents, at the owner's request (`importDocuments`
  and the parsers above it in `js/spaces.js`, inputs in `index.html`): the
  spaces menu's **Import documents** (Folder or Files), or dropping a folder /
  document files, creates one new space named after the folder with one
  unconnected note per document in a grid. `.docx`/`.odt` are unzipped locally
  (`unzipEntry`, stored/deflate, 64 MiB expanded cap) and their XML reduced to
  plain text (headings, `•` list items, table rows as `a | b`); `.md`/`.txt`
  pass through, `.html`/`.rtf` are stripped to text, and `.gdoc` shortcuts
  become notes holding the Google Docs link, since the text is not in the
  file. Unsupported/hidden/temp files are skipped and counted in the toast,
  unreadable ones named; subfolder documents are titled `Sub / Name`; totals
  over 8 MiB ask first. No data-shape change. Regression test imports a real
  folder fixture (docx, odt, gdoc, md, html, rtf, skipped pdf) and a dropped
  txt. Checks: scripts parse; the new test passes in local Chromium; CI is
  the full-suite check.
- **2026-12-17** — Audit fixes for recent PRs: a branch dragged with
  Auto tidy on now stays where dropped (`fixedAfterDrag` anchors the
  dragged set itself, as README already claimed; fresh layout was
  snapping it back to its canonical slot); switching Auto tidy on
  checkpoints before discarding a blank fresh note, so one undo reverts
  the whole toggle; the crossing pass's fresh cost is now the change in
  line length, comparable across candidate groups. Regression test for
  the dragged-branch anchor added.
- **2026-12-17** — Auto tidy no longer preserves existing positions, at
  the owner's request (`tidyFresh` in `js/store.js`, set by `autoTidy` in
  `js/layout.js` and by the Auto tidy switch in `js/spaces.js`): siblings take stored order instead of
  their current angular order (`layoutSubtree`, `tidyPositions`), shared
  notes pick the nearer side of their parents instead of the side the
  parents point to (`placeBetweenParents`), fully linked groups orient
  canonically (`placeGroup`), and the crossing pass drops the stay-in-fan
  restriction and tie-breaks on shorter lines instead of smaller movement
  (`reduceCrossings`). Manual Tidy is unchanged. Roots, pins and
  drag-fixed branches stay anchored. New test: scrambled siblings come
  out in stored order and repeat Auto tidy is stable. Checks: scripts
  parse; CI is the suite check (no usable Chrome in this workspace).
- **2026-12-17** — The update-context-every-time standing rule is now
  stated explicitly in NOTES.md, CLAUDE.md and PONYTAIL.md as well as
  AGENTS.md, so whichever context file an agent reads first carries it.
  (First push of this change was based on a stale local copy and would
  have reverted the password-minimum removal below; caught before merge,
  local copy re-synced from `main`, change re-applied.)
- **2026-12-17** — Removed the 12-character minimum password length for
  protected shares (`js/spaces.js`) and protected backups (`js/backup.js`)
  at the owner's request; empty or whitespace-only passwords are still
  refused, and keys still derive from the exact input, so existing protected
  links, files and backups are unaffected. Dialog labels in `index.html`,
  README and the password-validation test updated; the test now proves a
  short password is accepted (it reaches the mismatch and missing-Web-Crypto
  paths). Checks: all app scripts parse with `node --check`; the Chrome
  regression suite could not run in this workspace (no usable Chrome), so
  CI on the PR is the suite check.
- **2026-12-17** — NOTES.md and CLAUDE.md now also point to
  `PONYTAIL.md` directly (AGENTS.md already did), so every entry point an
  agent might read first leads to the lazy senior dev rules.
- **2026-12-17** — Self-check of the ponytail/context/export work: PR
  diffs contain only the intended files, live site serves, minimap
  mentions remain only in historical entries. Fixed: PONYTAIL.md now
  carries the full MIT notice (not just attribution), ponytail debt also
  scans the legacy `ponytail:` marker, AGENTS.md intro paragraph break.
- **2026-12-17** — Added `PONYTAIL.md`, a single-file adaptation of
  DietrichGebert/ponytail (MIT) for Muse and other chatbots: lazy senior
  dev rules, lite/full/ultra levels, plain-language review/audit/debt/gain
  commands, and Arbor specifics (never cut compatibility, tests, context
  updates, delivery). AGENTS.md points to it; default level full for
  coding work in this repo.
- **2026-12-17** — Multi-account context pass: AGENTS.md gained a
  "Working across agents and accounts" section (repo as shared source of
  truth, cold-start reading order, branch/PR coordination, per-account
  GitHub access and approval cards, owner's working style and design
  taste, deferred items, homepage patch status) so a fresh Muse account
  can pick the project up cold. Stale Known-limits entries corrected.
- **2026-12-17** — Spaces menu: the three export items became one
  **Export as** item opening a second menu (Markdown/SVG/PNG), and the
  minimap was removed entirely (menu item, canvas, `drawMinimap`/
  `minimapGo`/`drawMinimapSoon`, CSS; the old `arbor.minimap` localStorage
  key is simply ignored). Tests and README/NOTES reference sections updated.
- **2026-12-16** — Removed privacy mode (owner's request): spaces-menu item,
  `setPrivacy`/`privacyOn`, `body.privacy` CSS, tooltip suppression and the
  description-editing guard are gone; tests and README/NOTES reference
  sections updated. Protected shares/backups are unaffected.
- **2026-12-16** — Split the single `index.html` into `index.html` (markup),
  `style.css`, and `js/*.js` (theme, codec, store, layout, render, panel,
  canvas, search, spaces, backup, boot) at the existing section banners, in
  the same order, still no build step or dependencies. The JS keeps one
  shared top-level scope; CSP moved from inline-script hashes to
  `script-src 'self'` and `tests/update-csp.cjs` was removed. Test/bench
  servers now serve the app files. Trade-off: Arbor is no longer a single
  downloadable file; keep the folder together and serve it. Context files
  (AGENTS.md scope/verification, README local run, this Code map and Script
  policy) updated in the same PR.
- **2026-12-16** — Self-audit fixes: imported IDs that collide with object
  internals or tie-key syntax are remapped in `normalizeSpace`, stamps/coords
  coerced so accepted data always serializes; folders merge per-ID across
  tabs; recovery enforces import caps, payload versions checked, folder IDs
  deduped; restore equality is key-order canonical; folder backups write to
  a temp file and move over the target, filenames hash the whole space ID;
  privacy mode also covers document title, preview bar and minimap and
  blocks prompt-based description editing; pinned descendants shift by the
  pin's snap-back delta instead of re-fanning; folder filing guards stale/
  read-only menus and orphaned assignments stay visible; backup status
  shows a pending state; presentation restores the camera, skips hidden
  notes and refreshes its order; statistics cap by edges too and label
  pairs; SVG/PNG export hardening; minimap clears stale geometry.
- **2026-12-16** — UX fixes from Codex's review: failed folder backups leave
  a persistent top-bar warning (`backupFailed`, cleared only when every file
  completes); privacy mode hides bubble text outright and blurs search,
  presentation, dialogs and toasts, with edge tooltips suppressed; pinned
  notes keep layout links, never move (including roots), and branches fan
  around them; presentation yields to typing/dialogs and ends on space
  switches and fullscreen exit; protected-backup password uses a masked
  dialog and clears the weekly reminder; paste keeps color; pin icon follows
  resizing; Markdown is iterative and references shared notes under every
  parent; floating traversal follows parents; SVG offsets branch/opposition
  pairs like the canvas; statistics separate actual overlaps from crowded
  (under-clearance) pairs and count covered notes distinctly, refusing
  pairwise scoring over 2,000 notes; file expansion is capped at 64 MiB.
- **2026-12-16** — Data-integrity fixes from Codex's review of PRs #32–40:
  tie descriptions are keyed by kind (`b:parent|child`, `o:a|b` sorted) so a
  branch and opposition on one pair keep separate text; legacy unkinded keys
  migrate in `normalizeSpace` (kept on both ties when ambiguous) and stale
  descriptions are pruned on load, cut, delete and before serializing, so
  removed text never leaves in links/files/backups. Format v7/link v8 carry
  the kind, emitted only when descriptions exist. Recovery import now shares
  normal opening (v7 and protected backups unlock). Restore compares root
  and descriptions, no longer refiles unchanged spaces, and reports damaged
  entries before mutating. Undo snapshots copy `tieNotes`; history content
  and Recently Deleted capture/restore descriptions. Tests added.
- **2026-12-16** — Context pass (no behavior change): the reference sections
  below now cover everything shipped 2026-12-15/16 (folders, binary files,
  pins/colors/tie descriptions, exports, minimap, presentation, privacy,
  protected backups, statistics, hardening, benchmarks, CSP updater), the
  format versions they introduced, and known bugs found in QA of PRs #37–#39
  that are not yet fixed. AGENTS.md now states the owner's rule that every
  change updates these context files in the same PR.
- **2026-12-16** — Password-protected backups in `index.html`: sealed payload
  starts with `B` + compression flag + backup payload; opening asks for the
  password then restore confirmation. README/tests updated.
- **2026-12-16** — Hardening in `index.html`: restoring a backup now asks
  first with space/note counts and validates shape/size caps (`CONFIG`);
  deep-tree traversals in `normalizeSpace` and link packing are iterative;
  undo history is capped by approximate bytes as well as entries. Added
  `tests/bench.cjs` (100–5,000 notes) and `tests/update-csp.cjs`
  (`npm --prefix tests run bench|csp`). README/tests updated.
- **2026-12-16** — Minimap (click/drag to navigate, remembered), presentation
  mode (BFS walk, arrows/fullscreen) and privacy blur in `index.html`.
  README/tests updated.
- **2026-12-16** — Export as Markdown/SVG/PNG from the spaces menu in
  `index.html` (`exportMarkdown`, `exportSvg`, `exportPng`; PNG renders the
  SVG through a data URL to stay inside the CSP). README/tests updated.
- **2026-12-16** — Pinned notes, note colors and tie descriptions in
  `index.html`. Node `pinned`/`color` (palette index) and space `tieNotes`
  (`"a|b"` → text; opposition keys sorted) are new format version 6 (space/
  backup) and link v7, emitted only when used; older formats still open and
  plain spaces still emit v4/v5 links. Tidy treats pinned notes as fixed
  obstacles. Right-click bubble/line menus edit them. README/tests updated.
- **2026-12-16** — Added mathematical tidiness scoring (`layoutScore`:
  crossings, overlaps, covered notes, mean line length and optional movement
  folded into 0–100) and a **Space statistics** dialog (`spaceStats`) in
  `index.html`. Crossing reduction and movement-aware tie-breaking in Tidy
  already existed; the score makes layouts comparable. Updated README/tests.
- **2026-12-15** — Folder menu rework in `index.html`: folders are created
  empty (no space needed), spaces drag onto folder headers to file and onto
  **Spaces** to unfile, the folder icon is the tree logo, the duplicate
  per-folder menu line and "(empty)" line are gone, and ellipses were removed
  from top-bar/spaces-menu labels. Updated README and tests.
- **2026-12-15** — Files now save as compact binary in `index.html`
  instead of pretty-printed JSON. Measured on the 13-note example:
  6,465 bytes of JSON vs 1,566 bytes binary. Format: `ARBOR` magic, kind
  byte (`S` space, `B` backup, `P` protected), version 1, flags (deflate),
  then a varint/length-prefixed payload preserving space/note IDs,
  timestamps, exact float positions, child order, settings, folds and
  folders, so backup recognition is unchanged. Share files, folder-backup
  files, all-space backups and protected files are all `.arbor` now;
  protected payloads compress before encryption with a flag byte. Old
  `.arbor.json` space/backup/protected files still open. Updated README
  and tests (downloaded files are read back through `SpaceCodec.readFile`).
- **2026-12-15** — Added folders for organizing spaces in `index.html`.
  `store.folders` (`[{id, name}]`) and `store.spaceFolders`
  (`{spaceId: folderId}`) are local organization, validated in
  `decodeStore` and merged across tabs in `syncStore`. The spaces menu
  lists unfiled spaces first, then each folder with its spaces indented.
  New folder files the current space; a folder submenu moves the current
  space, renames, or deletes the folder (spaces stay unfiled). New spaces
  inherit the current space's folder. Backup files carry folders as
  version 5; restoring merges folders by ID then name without duplicating.
  Updated README and added a Chrome test for grouping, creation,
  persistence, backup round-trip and deletion.
- **2026-12-15** — Backup notifications moved into the top bar in
  `index.html`, Google Docs style: `#backupStatus` shows "Back up…",
  "✓ Backed up", "Backup paused"/"Backup failed", or the weekly
  "Download backup" offer, and clicking it runs the matching action.
  Removed the bottom "Backed up" pill and the toast prompts on open, on
  choosing/resuming a folder, and when backups pause. Folder-gone and
  backup-failed errors still toast. Icon only on phones, hidden in
  previews and recovery. Updated README and added a Chrome test with a
  fake backup folder and a stale-backup seed.
- **2026-12-15** — Opposition now counts as a tie for the dashed
  "floating" bubble border in `index.html`: `syncDom` walks branches and
  opposition ties from the main root, so a note joined to the tree only by
  opposing one of its notes gets a solid border. Notes in a separate group
  that never reaches the tree stay dashed. The example tree now has
  Reliabilism opposing Virtue epistemology. The top-bar brand mark is the
  tree logo from the favicon, themed with CSS variables. Updated README
  (including the stale "opens with an example" line) and added a Chrome
  test in `tests/arbor.test.cjs`.
- **2026-12-15** — Added a local crossing reduction pass to Tidy and Auto
  tidy in `index.html`. Updated the README and added four rendered-line
  tests in `tests/arbor.test.cjs`. Compared the previous and new layouts on
  3,000 generated 12-note spaces and 3,000 generated 20-note spaces with
  radius 32. Crossings fell from 15,796 to 13,717. No space gained crossings
  or overlaps, and repeating Tidy was stable within 0.00001 units. Another
  2,500 mixed-radius layouts also passed those checks. All 53 Chrome tests
  passed locally, plus legacy shares, backups and file fallback. An earlier
  shared layout stayed stable across six Auto tidy cycles and reload.
- **2026-12-15** — Updated the phone toolbar in `index.html` and README so the
  name expands while editing. Moved backup reminders below the toolbar and
  kept the input and Done button in one focus group after Chrome checks
  caught an obscured field and a skipped Tab stop. Added phone rename tests
  in `tests/arbor.test.cjs`. Checked light and dark 320px and 390px layouts
  in Chrome with touch emulation. No physical phones tested. All 49 Chrome
  tests passed locally, plus legacy share, backup and file fallback checks.
- **2026-12-15** — Found that Tidy skipped isolated roots and kept overlapping
  roots locked together. Updated `index.html`, controls and README to separate
  affected roots before arranging branches. Added regression coverage in
  `tests/arbor.test.cjs`. Checked 2,500 generated groups of 20 mixed-size
  roots for clearance, fixed positions and stability on a second pass.
  All 46 local Chrome tests passed, including dark phone layout, indirect
  opposition, manual scope, shared branches, repeated Auto tidy, undo/redo
  and reload. Additional legacy share, backup and file fallback checks passed.
- **2026-12-15** — Updated dragging and Auto tidy in `index.html` so a
  shared branch stays put when a parent stays behind. Updated the controls
  and README and added five tests in `tests/arbor.test.cjs`. All 40 Chrome
  tests passed locally, including nested branches, multi-selection, collapsed
  notes, opposition, a narrow dark layout, undo/redo and reload. Additional
  checks passed for older shares, backups and file-only fallback.
- **2026-12-15** — Added independent resize preferences for the docked and
  floating editor and the phone sheet in `index.html`. Updated the README and
  added three tests in `tests/arbor.test.cjs`. All 35 local Chrome tests passed,
  along with legacy sharing and backup checks. Checked light and dark layouts,
  keyboard controls, cancellation, preview isolation, reload and touch resizing
  in Chrome phone emulation. Physical touch devices were not tested.
  The first CI run caught a transient default width after a phone reload.
  Keep both sizes available to CSS across breakpoints and check storage
  independently of the resize event and the grip’s displayed width.
- **2026-12-15** — Optimized large spaces in `index.html` with viewport checks,
  cached geometry, batched pointer updates, local text updates and adaptive
  motion. Updated README.md and added four tests in `tests/arbor.test.cjs`.
  Focus tests check group membership separately from visibility after Fit.
  All 32 Chrome tests and additional compatibility checks passed locally.
  On a 1,500-note grid at 1200 × 760, a 36-step pan reduced SVG attribute
  changes below the world group from 477,360 to 148. Mean frame interval
  after four warm-up steps went from 33.1 to 12.8 ms in the final run.
  These are local measurements, not a performance guarantee.
- **2026-12-15** — Reproduced a lost edit when the next editor acquired the
  lock before receiving the last save. Added a storage receipt to `index.html`
  and a delayed-delivery case in `tests/arbor.test.cjs`. Updated README guidance.
  All 28 local Chrome tests passed, including the delayed receipt. Additional
  checks passed for three tabs, concurrent spaces and closing the old editor.
- **2026-12-15** — Added optional password protection for single-space links
  and files in `index.html`, documented it in the README and added five Chrome
  tests in `tests/arbor.test.cjs`. Reviewed password entry on desktop and a
  320px dark screen. All 27 Chrome tests passed locally. Additional checks
  passed for legacy shares and backups, size limits and file-only fallback.
  The first CI run exposed a test reading the ordinary link before compression
  finished. The test now waits for Copy link to become available and checks
  the link prefix before switching modes.
- **2026-12-15** — Added persistent branch collapse to `index.html`, including
  counts, shared descendants, previews, history, links, files and backups.
  Updated the README and added four Chrome tests in `tests/arbor.test.cjs`.
  All 22 Chrome tests passed locally. Additional checks covered legacy links,
  files and backups, uncompressed links, Unicode and size limits. Inspected
  desktop and 320px Chrome layouts. No physical phones tested.

- **2026-12-15** — Added adjustable Focus to the note header in `index.html`,
  updated README and added Chrome tests in `tests/arbor.test.cjs`. Kept Focus
  local to the view. Moved the mobile preview banner clear of the controls and
  made Fit use the visible area above the note sheet. All 18 Chrome tests
  passed locally, including opposition cycles, shared descendants, search,
  hidden tie cuts and preview isolation. Inspected light desktop and dark
  320px phone layouts in Chrome. No physical phones tested.

- **2026-12-15** — Added local search across spaces, live canvas highlights,
  keyboard navigation and a current-space filter in `index.html`. Updated the
  README and added four Chrome checks in `tests/arbor.test.cjs`. Tested title
  and body matches, literal punctuation, preview isolation, cross-tab updates,
  editing locks and save failures. Inspected light and dark layouts at desktop
  and 320px widths in Chrome. Physical mobile devices were not tested.

- **2026-12-15** — Rebalanced Tidy and Auto tidy in `index.html` and documented
  the behavior in README. Added Chrome coverage in `tests/arbor.test.cjs` for
  spacing around a triangle, a shared branch between roots and a fixed obstacle.
  Tested 6,000 generated 20-note layouts with one root or two separated roots.
  None showed bubble overlap or movement above 0.00001 units on a second pass.
  All eleven Chrome checks passed locally. Also verified repeated manual and
  Auto tidy, undo/redo, reload and re-sharing on a previously oscillating layout.
  Checked opposition, mixed shapes, five-note stars and cutting ties in Chrome.
  Mobile coverage used an emulated viewport.

- **2026-12-15** — Added advisory Chrome tests under `tests/` and a pull request
  workflow in `.github/workflows/regression.yml`. Updated README and AGENTS with
  local commands and guidance. No change to `index.html` or merge requirements.
  All eight tests passed locally on Windows with Node 24 and Chrome, including
  a simulated quota error, corrupt storage, handoff and both sharing formats.
  The PR check reports the corresponding Linux run.

- **2026-12-15** — Updated history in `index.html` and documented it in the README.
  Native typing undo stays in the browser. Toolbar actions refresh the open editor,
  and focusing a field preserves Redo. Made room for history controls on narrow
  screens. Checked typing, shortcuts, Auto tidy, sharing, recovery, deletion, version
  history and multiple tabs in isolated Chrome. In a Node simulation with 1,000 notes
  and 310 edits to one note, the last 300 entries held 1,299 distinct note objects.
  Verified both toolbar arrows with an open note at 320, 390, 760 and 761 CSS
  pixels in Chrome. No physical mobile devices tested.

- **2026-12-15** — Added 30-day recovery for deleted notes and spaces in
  `index.html` and updated the README. Tested single and grouped restores,
  opposition, promoted branches, existing direct links, undo/redo, whole-space
  history, permanent removal and simulated days 29 and 30 in isolated Chrome.

- **2026-12-15** — Added per-space version history in `index.html` and documented
  it in the README. Simulated nine days of edits in Chrome, including changes at
  14 and 15 minutes. Verified the two retention limits, phone-width layout,
  preview, restore into a distinct space and persistence after reloading.

- **2026-12-15** — Added a persistent save-failure banner in `index.html` and
  documented Retry, emergency downloads and browser prompts in the README.
  Simulated full storage in isolated Chrome. Verified pending text in the backup,
  failed and successful retries, native reload and close prompts, no prompt after
  saving, and the dark layout at 320px. Physical mobile devices were not tested.

- **2026-12-15** — Added recovery in `index.html` and documented it in the README.
  Keep one validated snapshot in IndexedDB. Pause editing and folder backups while
  resolving a missing or unreadable save. Verified cancellation, a raw download,
  successful restore, rejecting an incomplete file, importing both kinds of Arbor
  files, a second tab recovering first and the no-copy case in isolated Chrome
  profiles. The startup test now waits for the IndexedDB check before editing.

- **2026-12-14** — Added one editor per local space in `index.html` and documented
  handoff in the README. Same-space viewers receive live updates and can take over
  editing. Changed the save path to merge edits across independently open spaces.
  Tested in isolated Chrome tabs with example notes, including concurrent renames,
  repeated handoffs, a pending text edit, closing a stale tab, deletion and shared
  previews. Checked mobile width, undo and file round trips. No physical devices
  or real automatic backup folders were used.

- **2026-12-14** — Added a script hash policy, sharing notice, link limits and
  large-file prompt in `index.html`. Updated the README and agent guidance. In
  isolated Chrome sessions, checked both themes, mobile width, undo, preview,
  settings, file and backup round trips, legacy reads, large-file consent,
  cancellation and file download fallback. No real user data or folders used.
- **2026-12-14** — Verified HTTPS enforcement, secret scanning and push protection.
  Enabled Dependabot alerts and GitHub's default CodeQL setup. No eligible languages
  were detected, so setup alone provides no code analysis here. Verified the active
  rules on `main` require a PR with zero approvals and block deletion and force pushes.

- **2026-12-14** — Aligned `AGENTS.md`, `CLAUDE.md`, `README.md` and these notes.
  Removed stale format limits and the old publishing prompt. Claude Code now imports
  the same maintenance and delivery rules that Codex reads. Cross-checked format
  versions against `index.html`. Both scripts parsed in Node. In Chrome, verified
  dark mode, example loading, undo and a share preview that closed at phone width.
  No app files changed. Backup restoration and legacy imports were outside this check.

## What Arbor is

Arbor is a local-first notes app for visualizing notes and how they connect: each note
is a node — a round **bubble** on an endless canvas that shows only its title — and lines
link related notes so the structure is visible at a glance. Clicking a bubble opens a **panel** with the
note's text. Notes branch from other notes, and the lines between them are plain lines, on
purpose (the owner asked for no arrows or curves).

- Live site: https://ivankaijuntse.github.io/arbor/ (GitHub Pages, served from `main`, root folder)
- Repo: https://github.com/ivankaijuntse/arbor
- No build step, no dependencies, no server. Markup is in **`index.html`**, styles in **`style.css`**, and vanilla JS in **`js/*.js`** (classic scripts loaded in order, one shared top-level scope).
- Privacy policy: **`privacy.html`** (standalone, no scripts), linked from the Controls panel; contact is support.arbornotes@gmail.com (PR #109) or GitHub issues. Keep its claims in sync with the `js/backup.js`/`js/drive*.js` data handling (board #338).

## Features (what the user sees)

**Notes and links**
- Click empty space to close the open note or clear a selection. With neither active,
  clicking empty space makes a new note. A new note left blank is removed on close.
- Click a bubble to open its panel, which shows the title, text, "Stems from …" lines, a list
  of branches, and the buttons ＋ Branch, Tidy, Detach and Delete.
- Right-drag (or Alt+drag) note A onto note B to make A a branch of B: **the dragged note
  becomes the child**.
  - Doing it again onto another note gives A **several parents**.
  - Dropping onto a note that's already a parent shows "Already connected".
  - A drop that would make a loop is refused.
- Right-click a bubble or a line for more actions; on touch/pen, long-press
  a bubble (500ms without moving) for the same note menu, and a right-click
  that drifts a little but releases on the same bubble still opens it
  (right-drag onto another bubble still connects). The single-note menu
  (`nodeMenu` in `js/canvas.js`) offers Open, Focus, collapse/expand when
  it has branches, New branch, Oppose, Copy, Duplicate, Tidy, pin, color,
  detach, make-starting-note when applicable, and Delete note (Recently
  Deleted/undo semantics); read-only previews keep Open/Focus/collapse/Copy.
  Esc, an outside click, or choosing an action dismisses it.
  Right-clicking a single line offers "Remove connection".
- **Middle-drag** across branch lines or oppositions to cut them on release. A red trail
  follows the pointer. Crossed lines turn dotted red and stay marked even if crossed again.
  Esc, losing focus or a cancelled pointer clears the preview. Middle-drag still pans
  in a read-only preview.
- **Opposition** is mutual. Hold Ctrl and right-drag one bubble onto another. The dashed
  red preview distinguishes this from making a branch. Ctrl + left drag still makes a branch.
  Alternatively, choose “Oppose…” in the panel or “Oppose another note…” in
  the bubble menu, then click or tap a second bubble. Cancel with Esc, Cancel or a blank
  spot. A dashed red line joins the pair. Select a title in either note's “Opposes” list
  to visit the other note. Use × there or right-click the line to remove the tie.
- A pair can have both a branch and an opposition. The dashed line shifts sideways so
  both lines can be selected. Opposition has no effect on ancestry or subtree dragging.
  Deleting a note removes its ties without passing them to its children.
- The dashed "floating" bubble border marks notes with no tie to the main
  tree. Opposition counts as a tie for this: `syncDom` reaches notes through
  branches and opposition pairs alike. A separate group that only opposes
  itself stays dashed.
- Right-click a bubble to **pin** it in place (📌; Tidy treats pinned notes as
  fixed obstacles — see Known limits for the pinned-root gap) or give it a
  **color** (six-color palette, `NOTE_COLORS`, themed light/dark fills).
- Right-click a line to **describe** the connection or opposition
  (`space.tieNotes`). The description shows in the line menu and as a hover
  tooltip, and travels in links, files, backups and exports. Cutting the line
  via its menu removes the description.
- Detach cuts a note from its parent. With several parents, it becomes "Detach from all
  parents".
- Deleting a note moves its branches up to every one of its parents.
- Dragging a bubble moves only that bubble (or the explicit selection);
  its branches stay put. Shift-drag moves the whole branch, bringing
  descendants only as all their real parents join the drag. A shared note
  can still be dragged directly. Collapsing a branch does not change
  these rules. (`dragIds(id, shift)` in `js/store.js`: plain drag returns
  the note/selection set; Shift expands it.)

**Advanced mode** (board #321, 2026-12-22)
- `store.advanced` (persisted local setting, merged field-scoped in
  `syncStore`, followed across tabs via `applyAdvanced()` in
  `js/spaces.js`; toggle is the spaces-menu **Advanced mode** item with an
  on/off hint). Default: `emptyStore()` starts `advanced: false` (new
  profile off); `decodeStore` treats a missing field as on, so existing
  users keep current behavior. `advancedOn()` lives in `js/store.js`.
- Off gates exactly eight features, entry points only, no data change:
  collapse (`collapsed()` in `js/render.js` returns false while off, so
  branches render expanded and badges vanish but `node.collapsed` is
  untouched; panel/menu collapse actions hidden), middle-drag cut
  (`js/canvas.js` only starts `cut` when on, otherwise middle-drag pans),
  Focus (`#focusBtn`/`#focusTools` hidden by CSS `body:not(.advanced)`,
  `syncFocus` inactive, menu item omitted), Present and Space statistics
  and Recently Deleted (spaces-menu items omitted; `startPresent` /
  `openStats` / `openTrash` guard), Download protected backup (backup-menu
  item omitted; `downloadProtectedBackup` guards), and password-protected
  share (`.protect-option` hidden, `resetShareMode` forces the checkbox
  off, encrypt button guards). Turning off mid-use closes the stats /
  trash / protected-backup dialogs, stops presenting and cutting, and
  exits focus. Opening protected links/files/backups, trash retention
  (`pruneTrash`) and plain share/backup are never gated. Help-card
  collapse/middle-drag lines carry `.advanced-only`.
- Tests: fresh-profile tests of gated features call `enableAdvanced(page)`;
  seeded stores default on. New regression test pins fresh-off defaults,
  all eight gates off/on, collapsed-flag preservation, middle-drag
  pan-vs-cut, and persistence across reload.
- The tutorial showcase (`js/tutorial.js`, board #345) only demonstrates
  non-advanced features: no collapse/focus step, and the export, share
  and backup steps carry no Present/statistics, password-protection or
  Recently Deleted wording or artwork. The tutorial regression test
  pins the nine-step list and asserts no advanced-feature wording in
  any caption or cue.
- Storage meter (board #569): Advanced-only. `storageUsage(extra)` in
  `js/store.js` totals localStorage (UTF-16, 2 bytes/char) against
  `STORAGE_LIMIT` = 5 MiB (conservative end of the ~5–10 MiB browser
  cap); `STORAGE_WARN` = 0.7. Shown in Space statistics (meter bar +
  row + note, `openStats` in `js/backup.js`); `warnStorageFull()` is
  called by `persistStore` and toasts once per session past 70%,
  re-arming below it. Document import and backup restore estimate
  projected usage before mutating and confirm at/above 70% (cancel =
  no import). Estimates are approximate: document import sizes the
  parsed notes JSON plus per-note overhead, restore sizes the prepared
  spaces JSON; neither accounts for spaces the restore would skip as
  unchanged, so restore can overstate. Turning Advanced off hides the
  meter and silences the warning/estimates; storage itself is
  unchanged.

**Layout**
- Notes stay where you put them. Layout is **optional**.
- **Tidy** (panel button or right-click; no keyboard hotkey since 2026-12-22) keeps the selected note fixed.
  It places linked groups first and distributes ordinary branches in the open
  angles. A crowded branch can turn or extend as a unit to clear nearby bubbles.
  A final local pass can move branches or exchange nearby junctions to
  reduce crossings. Root overlaps and opposition to the starting root follow
  the anchoring rules in the Tidy implementation notes below.
- Tidy and Auto tidy treat opposition like a branch for spacing and shapes. A pair with
  both lines counts once. Adding or removing opposition triggers Auto tidy when enabled.
  Manual Tidy can start from a note with only opposition ties.
- A note with two or more parents starts **between its parents**, on one
  side of the line joining them, before group shaping and crossing checks.
- A group of notes that are all linked to one another, hanging from one note, is laid out as a
  **regular shape**: 3 make a triangle and 5 make a pentagon/star. Fully linked groups with
  one anchor use a regular polygon. Other groups use a stress layout in which notes k links
  apart sit about k lengths apart. If the shape would overlap other notes,
  it falls back to placing each note between its parents.
- **Space statistics** (spaces menu) shows counts plus a **tidiness score**
  (`layoutScore`, 0–100): crossings and overlaps dominate, covered notes, mean
  line length and optional movement count for less. Use it to compare layouts
  of the same space before/after Tidy; it is not comparable across spaces.
- **Auto tidy** is a switch in the bottom bar, set **per space** and off by default. While it's
  on, every change re-tidies, and the re-tidy is part of the same undo step.
  Unlike manual Tidy, Auto tidy does not preserve current positions:
  `freshTidy` seeds canonically from the graph alone (`seedFreshLayout`:
  starting root anchored, other roots lined up beside it in stored order,
  other notes ring-seeded breadth-first, pins kept), tidies, and repeats
  while the layout score improves, keeping the best pass. Perfectly tidy
  beats not moving notes in regular Auto tidy too: a dragged branch
  returns to its canonical slot, and toggling off/on or scrambling first
  settles into the identical shape. Only the starting root and pins stay
  anchored, and unconnected notes (no parents, children, or oppositions)
  keep the place the user put them and are invisible to the layout
  (`freshLoose`: not seeded, not obstacles, ignored by the fresh score),
  so adding, dragging or retitling one cannot move existing notes; a
  newly created one that would overlap shifts clear by itself
  (`clearRoot` in `createNote`). Manual Tidy still steers around them.

**Collapsing branches**
- Use the parent note or bubble menu to collapse or expand. The clickable count
  covers distinct hidden descendants. A shared child remains visible through any
  expanded parent path. A zero count means only the outgoing lines were hidden.
- Collapse uses the normal checkpoint and commit path. Coordinates, ancestry
  and opposition pairs are unchanged. Adding or connecting a child opens the
  parent in the same undo step. Read-only exploration uses temporary overrides.

**Selecting several notes**
- Shift + left-drag on empty space draws a box, and Shift+click adds or removes one note.
- Dragging a selected bubble moves only the explicit selection.
  Shift-dragging it moves the selection's branches too: unselected
  single-parent descendants follow, and a shared child follows only when
  all its parents move together, then its eligible descendants. The
  selection itself does not expand.
- A bar at the top right offers Duplicate, Copy, Delete and ×.
- Ctrl+C copies and Ctrl+V pastes at the pointer.
- **Copies keep no links at all**, not even between the copied notes. The owner asked for this.

**Spaces and sharing**

- **Search** (Ctrl+K or ⌘K) looks through titles and bodies in the active
  space first, then the other saved spaces in menu order. This space limits
  the search to the open space. Use ↑/↓ and Enter or click a result. Esc
  dismisses search without closing an open note. Previews search only the
  displayed snapshot. Search never reads the trash or version archives.
- `pendingEdits` requests a browser leave warning while note edits are waiting to
  save. `saveFailed` keeps the warning and shows the banner. `savedLocally` clears
  both after a successful sync. `downloadBackupFile` reads the in-memory store so
  Download backup works even if local writes are blocked. Keep this independent of
  the normal backup reminder and do not treat a download as a successful local save.
- Tabs in the same browser profile coordinate edits by space ID. A viewer can read,
  pan and zoom independently. **Take over editing** hands off after the editor saves.
  A shared link is still a preview. It cannot take over a local space.
- Several **spaces** (separate trees) can be switched and renamed from the top bar.
- **Folders** organize spaces in the spaces menu: unfiled spaces first, then
  each folder as one header line (tree icon, like the brand) with its spaces
  indented; no extra per-folder lines. `＋ New folder` creates an empty folder.
  Drag a space onto a folder header (or a space in it) to file it, and onto
  the **Spaces** label or an unfiled space to unfile it. Clicking a folder
  header collapses/expands it (`store.collapsedFolders`, local UI state,
  chevron + hidden count on the header, `aria-expanded`); right-clicking it
  opens rename/delete (spaces become unfiled, never deleted), which also
  offers collapse/expand.
  Duplicate folder names are refused case-insensitively. A new space inherits
  the current space's folder. Dragging hides in previews/read-only.
- **Import documents** (spaces menu, Folder or Files; or drop a folder /
  document files): one new space named after the folder, one note per
  document (title from the file name, `Sub / Name` in subfolders), grid
  layout. `suggestImportLinks` analyzes the text locally (title mentions,
  TF-IDF keyword cosine ≥ 0.35, broader note as parent, ≤2 parents, no
  cycles, never oppositions) and the user confirms before links apply;
  cancel imports unconnected. `.docx`, `.odt`, `.gdoc`, `.md`,
  `.txt`, `.html`, `.rtf`; plain text only (see Known limits). The imported
  space inherits the current space's folder, like a new space. Hidden,
  unsupported and unreadable files are skipped and reported in the toast;
  nothing is created when no document could be read.
- **Share link:** the whole space travels in the URL after `#s=`, so nothing is uploaded.
  Opening a link shows a read-only **preview** with "Save a copy".
- **Share file:** `<name>.arbor` (binary, see Data shapes) can be downloaded, or opened by
  drag-and-drop or the file picker. Older `<name>.arbor.json` files still open.
  Files and backups over 8 MiB require confirmation before reading.
- Ordinary snapshots are not encrypted. Selecting password protection clears the
  plain outputs. There is no minimum password length; only an empty or
  whitespace-only password is refused. Keys derive from the exact input.
  Opening a protected preview asks for a password.
  Re-sharing that preview starts with protection selected and a new password
  prompt. Saving a local copy and exporting all spaces remain unencrypted.
- Closing Share clears the fields and invalidates pending work. It cannot
  recall an earlier download or change what is already on the clipboard.
- Files and links carry collapsed branches, the displayed theme and Auto tidy.
  Preview uses the shared theme without changing local preferences or rearranging notes.
  “Save a copy” applies both settings to the new ID. The theme button then changes just
  that copy. Older shares use the local default and start with Auto tidy off.

**Backup** (top bar)
- **Version history** keeps the state before the first qualifying edit on each
  of seven local days, plus the ten latest states spaced at least 15 minutes
  apart. Only changed spaces with previous note content qualify. The two lists
  may share a checkpoint. Camera moves and idle time do not advance them.
  `recordVersion` trims both lists in one IndexedDB transaction under
  `history:<spaceId>` after the main save succeeds. History remains outside the
  store and all exported snapshots. Deletion archives a space's history with it.
  `openHistory` uses the existing read-only preview and creates a new ID on restore.
- **Recently Deleted** archives an explicit deletion in IndexedDB before removing
  anything. Store metadata and contents separately under `trash:list:` and
  `trash:data:` keys. Prune expired records on startup and when opening the list.
  A batch is one item. Restore original links unless endpoints are missing or a
  cycle would result. Remove only redundant shortcuts created by the deletion.
  Restoring a whole space also restores its camera, settings and version history.
  Trash is excluded from shares, backups and the main local store. Blank notes
  discarded automatically do not create entries.
- **Recovery** is separate from folder backups. `decodeStore` checks the local
  store before `persistStore` writes it. `rememberStore` updates a single
  `lastGood` entry in IndexedDB (`arbor` / `kv`). Never save the empty placeholder
  or initialize folder backups while `recovery` is set. `replaceDamaged` checks
  that the primary record is unchanged under the store lock and asks for consent
  before replacing it. Keep recovery data local and separate from `backupDir`.
- **Back up** (top bar only; no spaces-menu duplicate since 2026-12-22) opens one menu with two
  independent automatic destinations, either or both at once, plus the two
  downloads below. Each shows its state there (change/resume/stop for the
  computer folder, connect/reconnect/stop for Google Drive).
  - **Computer folder** (Chrome and Edge on a computer, via the File System
    Access API): you pick a folder once, ideally one synced by OneDrive or
    Google Drive. The handle is stored in IndexedDB (`arbor` db, `kv` store,
    key `backupDir`); after a browser restart the browser may ask again.
  - **Google Drive** (any browser): sign in with Google Identity Services,
    loaded only when chosen, with the `drive.file` scope only — Arbor can
    see and change just the folder and files it creates. It finds or creates
    an "Arbor" folder in My Drive (marked `appProperties.arborBackupFolder`,
    oldest match wins, so reconnects and other browsers reuse it) holding
    each space's `.arbor` file (updated by stored Drive file ID, recreated
    if deleted in Drive) plus the sync manifest `Arbor sync.json`
    (`appProperties.arborSyncManifest=1`). The manifest
    `{format:'arbor-drive-sync',version:1,updatedAt,deviceId,active,
    folders,spaceFolders,tombstones,backupOnly}` is the authority for
    which spaces are active vs backup-only, their order, folders and
    assignments, and deletions; space files carry
    `appProperties.arborRole=active|backup` (plus the older
    `arborBackupFile`/`arborSpaceId`), updated by metadata PATCH when a
    role changes. Collapsed folders are local-only and never sync.
    While connected, `driveSync` checks Drive every 30 seconds, on
    focus/visibility, on reconnect and before uploading (never in a
    preview, while watching another tab edit, during recovery, or while
    hidden; the check runs under the backup Web Lock, `ifAvailable` for
    polls, and only the token tab prompts). It fetches the manifest and
    file metadata, compares them with the last known manifest/metas in
    `store.backup.drive`, and downloads only active files it cannot
    account for, validating manifest and spaces before mutating. A remote
    change that differs from this device (content, new active space,
    tombstone deletion, folder/assignment/order, role change) pauses
    uploads and asks **Adopt cloud change** (replace matching spaces —
    prior local version forced into version history — add new active
    spaces with their folders/order, move tombstoned spaces to Recently
    Deleted, keep local-only spaces and upload them, keep backup-only
    local spaces but exclude them from sync), **Reverse it (keep local)**
    (upload local spaces/folders/order/assignments over Drive;
    cloud-only active spaces become backup-only, locally deleted spaces
    become tombstones), or **Cancel** (nothing changes, token cleared,
    sync paused, that remote fingerprint snoozed until reconnect).
    Counts in the dialog cover differing, new active, deleted,
    backup-only, local-only, folder/order changes, damaged files and
    whether this device also changed. Unchanged reconnects/polls are
    silent; local-only changes upload debounced, space files and role
    tags first and the manifest last as the commit point. Backup-only
    files are never imported or overwritten automatically and are counted
    separately. Deleting a space tags its Drive file backup and adds a
    tombstone (the file stays); restoring from Recently Deleted or a
    backup file re-activates it reusing that file; deleting forever from
    Recently Deleted leaves the backup file. A damaged manifest aborts
    cleanly paused with nothing overwritten; damaged/oversized spaces are
    counted and skipped, never deleting local spaces; a 401 pauses.
    Pre-manifest saves migrate: a configured device whose cloud matches
    silently builds the manifest from local active/folders/order plus
    declined/deleted files as backup-only; a differing pre-manifest save
    uses the dialog, then writes the manifest per the choice. Older Arbor
    versions ignore the manifest and role tags and can still overwrite
    space files; the next check here treats that as a remote change and
    asks. The access token is memory-only (never localStorage/IndexedDB)
    and lasts about an hour; there is no backend or refresh token, so on
    expiry, a 401, or in a new tab Drive sync is paused until the user
    reconnects. Sign-in failures name the Google error (`access_denied`
    while the OAuth app is in Testing means the account is not a test
    user; a missing `drive.file` grant and a blocked popup say so) and
    the next connect forces the consent prompt. If the configured Arbor
    folder is not found in the signed-in account (wrong account or
    deleted folder), reconnect asks before switching/creating a folder;
    cancelling pauses with nothing changed. The folder listing follows
    `nextPageToken`. Stopping it clears the token, poll and config; files
    already in Drive stay. Restoring a backup-only space from Drive means
    downloading its `.arbor` file and opening it as usual.
  - Either way Arbor writes every space 3 seconds after a change, as
    `<name> (<hash>).arbor`, in the normal space-file format, skipping
    unchanged spaces. (Folder files written by older versions as
    `.arbor.json` are replaced on the next backup.) Renaming a space renames
    its file; deleted spaces keep their last file (in Drive, tagged
    backup-only with a manifest tombstone). Folder create/rename/delete,
    filing/unfiling, new space and delete space also schedule a backup so
    Drive folders/order/deletions sync; collapsing a folder does not.
    Both destinations write
    under the same Web Lock; a Drive config change in another tab pauses or
    clears this tab's token instead of overwriting the files map.
- **Download all spaces** works in every browser. It saves one binary file,
  `Arbor backup <date>.arbor`, carrying the same
  `{ format: 'arbor-backup', version, created, spaces: [...] }` object.
  Backups with pins/colors/tie descriptions use version 6; with folders
  version 5 (carrying `folders`/`spaceFolders`); with collapsed branches
  version 4, others version 3. Versions 1 and 2 still open. Collapse,
  opposition and shared settings count as changes.
  Restoring merges folders by ID, then by name, and files restored spaces
  (including unchanged ones) accordingly.
- **Download protected backup** (under **Back up**) encrypts the all-space
  backup with a password (same envelope as protected shares; sealed payload
  starts with `B` + compression flag; masked password dialog). Opening it
  asks for the password, then for restore confirmation.
- Opening a backup file with "Open a file" or by dropping it **restores** it.
  Restoring first asks for confirmation with space/note counts and validates
  shape and size caps (`CONFIG.importSpaces`/`importNotes`):
  - Spaces not already present are added.
  - Unchanged ones are skipped.
  - A changed one comes back as "<name> (from backup)".
- Backup state shows quietly in the top bar (`#backupStatus`,
  `updateBackupStatus`), like Google Docs' save status: "Back up" until a
  destination is set up, then "✓ Backed up" (destinations in the tooltip),
  "Backing up", or a warning "Backup paused"/"Backup failed" naming the
  destination. Clicking it opens the Back up menu. Icon only at phone width;
  hidden in previews and during recovery.
- **Startup connect prompt** (`#connectPrompt`, `refreshConnectPrompt` in
  `js/folder-backup.js`, decided once in `initBackup` (`js/restore.js`)): a non-modal card at the
  bottom of the screen offers to connect each destination not connected at
  startup — folder off/paused/error (only where the browser can pick a
  folder; paused offers **Resume**) and Drive off/paused (**Reconnect**;
  a configured Drive always starts paused, memory-only token). Rows drop
  as destinations connect; a mid-session pause/stop never pops the card
  up. **Not now** records a per-destination dismissal timestamp in
  localStorage `arbor.backupPrompt.v1` (device preference, outside the
  store) so it does not nag every load; connecting a destination clears
  its dismissal, so a later disconnect prompts again. Hidden in previews,
  while watching, and during recovery; never blocks the app. This
  supersedes the 2026-12-15 "no prompt on open" decision (owner dispatch
  2026-12-22, board #320); the top-bar status remains as before.
- **Reminder:** with neither automatic destination set up, the top bar
  offers **Download backup** after 7 days without a backup, if there are notes.

**Other**
- **Export as** (spaces menu) opens a second menu to pick the type:
  Markdown outline (note text, tie descriptions,
  oppositions section), SVG (themed, colors/pins/descriptions as tooltips),
  and PNG (the SVG rendered at up to 2× through a data URL to stay inside the
  CSP). `exportMarkdown`/`exportSvg`/`exportPng`.
- **Present** (spaces menu): one-note-at-a-time BFS walk from the roots with
  a bottom bar, arrow keys/space, and fullscreen where allowed.
- **Focus** follows the open note. Choose a link distance or Whole branch
  and dim or hide other bubbles and ties. Fit frames the focused set. Search
  temporarily suspends Focus. Closing the note exits it and loading another
  space resets its controls.
- **Undo/redo:** Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z use native text history in fields.
  Elsewhere they use the same space history as the toolbar arrows.
- **Dark mode:** sun/moon button. It follows the system until it's clicked once, and is set
  early in `<head>` so the page doesn't flash light first.
- **Note panel:** docked on the right by default.
  - Opening or switching notes leaves the canvas still, even when the panel covers
    the selected bubble. Pan, zoom and Fit remain available.
  - Drag its top bar to float it anywhere. The spot is remembered.
  - **Float on the right** next to × (or double-clicking the bar) restores the
    floating size at the right edge. Drag any edge or corner to resize. Moving
    the right edge or dragging the header releases the right alignment.
    **Dock to the right** restores full height and the saved docked width.
  - Drag the docked panel’s left edge or the phone sheet’s top edge to resize.
    Double-click an edge or press Enter on it to reset that mode. Arrow keys
    adjust by 10 px or 40 px with Shift. Escape cancels an active drag.
- **Help card:** at the bottom left, with “Controls” to bring it back.
- **Browser icon and logo:** the inline SVG in `<head>` uses the dark canvas colour (`#1c1916`)
  for the tree and the light canvas colour (`#f5f0e6`) for its background and branches.
  The top-bar brand mark is the same tree, coloured with `--ink` and
  `--paper-2` so it follows the theme.
  The [homepage repository](https://github.com/ivankaijuntse/ivankaijuntse.github.io)
  holds a separate copy in `images/arbor.svg`. When changing the tree, check the card
  for consistency. The homepage favicon is its own monogram, independent of Arbor.
  Downloadable copies live in `assets/`: `icon.svg` is the favicon source
  verbatim, and `icon-512.png` / `icon-192.png` / `icon-180.png` are
  renders of it (cream rounded square, transparent corners) for places
  that need a square PNG, such as an OAuth consent screen. Regenerate
  them from the SVG geometry if the tree ever changes; the app itself
  still uses the inline data-URI favicon, not these files.
- **Example space:** an epistemology tree ("Safety condition" stems from both Reliabilism and
  Virtue epistemology, which oppose each other). It loads with `freshTidy()`
  (the button only shows in an empty space), so turning Auto tidy on
  afterwards does not move its notes.
- **Autocorrect:** Arbor relies on the **device's own autocorrect** (`autocorrect="on"`,
  `autocapitalize="sentences"`, `spellcheck`).
  - An in-app autocorrect was built, then removed at the owner's request; see Decisions.
  - On desktop Chrome/Edge this means misspellings are only underlined.

## Code map

`index.html` holds the markup and loads `style.css` plus the JS files below
in order. The JS used to be one IIFE in a single `index.html`; it is now
split by its existing section banners into classic scripts that share one
top-level scope, so top-level names must stay unique across files and
top-level code may only call functions from its own or an earlier file
(callbacks may reference later files). `js/theme.js` loads in `<head>` to set
`data-theme` before first paint; the rest load at the end of `<body>`:
`codec.js` (data model/codec/normalize), `store.js` (persistence/state/
graph/metrics), `layout.js` (Tidy/Auto tidy), `render.js` (collapse/render/
mutations/undo), `panel.js` (selection/panel/focus/view), `canvas.js`
(gestures/menus/tabs/rename), `search.js` (search/folders/exports/
presentation), `spaces.js` (spaces menu/sharing/opening/document
import/keyboard), then the backup family in order: `backup.js` (backup
state/constants, Recently Deleted, version history, local recovery),
`folder-backup.js` (computer-folder backup, status, startup connect
prompt), `drive.js` (Drive sign-in/file access), `drive-sync.js` (sync
manifest, inspecting cloud state), `drive-upload.js` (adopt/reverse
choice, desired state, uploading), `drive-apply.js` (applying cloud
state, `driveSync`), `restore.js` (download/restore, Back up menu,
`initBackup`), then `tutorial.js` and `boot.js` (theme/toast/boot). A
regression test asserts no duplicate top-level declarations across all
of these shared-scope scripts. Section banners in the code (search for them):

| Section | What's there |
|---|---|
| `<head>` script | sets `data-theme` before first paint |
| CSS | colours are variables on `:root`; dark palette under `:root[data-theme="dark"]`; phone rules in `@media (max-width: 760px)` |
| Phone space name | `#renameField:focus-within` lets the editable `#spaceName` and Done use the existing top bar. Keep the original input for autosave and undo. A blank canvas tap dismisses the editor before starting a gesture. Read-only views retain their toolbar. |
| Data model | `space` shape, `uid`, `SpaceCodec` (files and links), `normalizeSpace` |
| Local persistence | `STORE_KEY = 'arbor.store.v1'`, `loadStore`, `save` (debounced), `saveNow`, `syncStore` |
| Multiple tabs | `enterSpace`, `requestEditor`, `setWatching`, `tabMessage`, `leaveSpace` |
| State | `store`, `space`, `view {x,y,k}`, `selectedId`, `preview`, undo stacks |
| Graph helpers / Bubble measuring | parents/children helpers, bubble radius from the title |
| Tidy | `runTidy`, `layoutGraph`, `tidyPositions`, `arrangeGroups`, `placeGroup`, `branchSlots`, `fitBranch`, `reduceCrossings` |
| Auto tidy | `autoTidyOn`, `autoTidy`, `tidy(id)` |
| Rendering | `syncDom` (SVG structure), `syncBubble` (title and dot), `frame` (motion), `draw` and `drawEdge` (viewport and geometry) |
| Mutations | `checkpoint`/`restore`/`commit` (undo), link/unlink/detach/delete |
| Selecting several notes | box select, `copyNotes`, `pasteNotes`, `duplicateNotes`, `deleteNotes` |
| Panel | `select`, `closePanel`, `fillPanel`, field listeners |
| Collapsed branches | `toggleBranches`, `syncBranches`, `branchBadge`, `foldHidden`, `viewFolds` |
| Focus | `focusNotes`, `syncFocus`, `hiddenByFocus`, `focusedIds` |
| Search | `findNotes`, `moreResults`, `highlightMatch`, `openMatch` |
| Moving and resizing the note panel | `placePanel`, `togglePanelDock`, `startPanelDrag`, `resizedPanel`, `savePanel` |
| View helpers | `visibleWidth`, `zoomAt`, `fit`, `nodeAt` |
| Canvas gestures | `dragIds`, pointer handling, linking, pan and box selection |
| Automatic backup / Drive sync | `chooseBackupFolder`, `runBackup`, `updateBackupStatus` in `js/folder-backup.js`; `connectDrive` in `js/drive.js`; `prepareDriveSync`, `pollDrive` in `js/drive-sync.js`; `desiredDriveState`, `uploadDriveState` in `js/drive-upload.js`; `driveSync` in `js/drive-apply.js`; `openBackupMenu`, `downloadAllSpaces`, `restoreBackup`, `initBackup` in `js/restore.js`; backup constants/state, trash, history, recovery in `js/backup.js` |
| Recovery | `decodeStore`, `rememberStore`, `localCopy`, `showRecovery`, `replaceDamaged` |
| Version history | `recordVersion`, `openHistory`, `historyDialog`, `historyPreview` |
| Recently Deleted | `archiveDeletion`, `deletedGraph`, `restoreNotes`, `openTrash`, `restoreTrashItem`, `pruneTrash` |
| Menus / Spaces / Sharing / Example / Keyboard / Theme / Boot | as named |
| Importing documents | `importDocuments`, `documentText`, `docxText`, `odtText`, `htmlText`, `rtfText`, `unzipEntry`, `droppedEntries` in `js/spaces.js`; `#docFolderInput`/`#docFilesInput` in `index.html` |
| Statistics | `layoutScore`, `spaceStats`, `openStats`, `#statsDialog` |
| Exports | `exportMarkdown`, `exportSvg`, `exportPng`, `downloadBlob`, `exportBase` (defined just before `openSpacesMenu`) |
| Present | `presentOrder`, `startPresent`/`stepPresent`/`stopPresent` |
| Pins / colors / tie descriptions | `NOTE_COLORS`, `nodeFlags`, `hasExtras`, `spaceVersion`, `tieKey`; editing in `nodeMenu`/`edgeMenu`; rendering in `syncBubble`/`syncDom` |
| Limits | `CONFIG` near the link constants: link bytes/notes/ties, undo entries/bytes, import caps |

**Data shapes**

```
space = { id, name, created, updated, rootId, oppositions: [[id, id], ...],
          tieNotes?: { "b:parent|child": text, "o:a|b": text }   // kinded keys; opposition pair sorted
          nodes: { [id]: { id, title, text, parents: [id...], children: [id...], x, y, created,
                           collapsed?: true, pinned?: true, color?: 1..6 } } }
store = { spaces: {id: space}, order: [id], folders: [{id, name}],
          spaceFolders: {spaceId: folderId}, collapsedFolders: {folderId: true},
          currentId, views: {spaceId: {x,y,k}},
          helpHidden, advanced: bool (missing in old stores = true),
          theme: 'dark'|'light'|null, spaceThemes: {spaceId: 'dark'|'light'},
          autoTidy: {spaceId: true}, panelPos: 'right'|{x,y}|null,
          panelSizes: {dock?, width?, height?, top?, sheet?},
          backup: { folder, files: {spaceId: fileName}, last, since,
                    drive?: { folderId, last, deviceId, manifestId, manifestMeta,
                              manifest (last known sync manifest),
                              tombstones: {spaceId: deletedAt}, backupOnly: [spaceId],
                              snoozed?: remote fingerprint string,
                              files: {spaceId: {id, name, modifiedTime, size, md5Checksum, role, hash}},
                              declined?: {fileId: {spaceId, id, modifiedTime, size, md5Checksum, role}} } } }
drive manifest (Arbor sync.json in Drive) =
  { format: 'arbor-drive-sync', version: 1, updatedAt, deviceId,
    active: [spaceId in order], folders: [{id, name}],
    spaceFolders: {spaceId: folderId}, tombstones: {spaceId: deletedAt},
    backupOnly: [spaceId] }
```

- Branches form a DAG. `parents[0]` is the first parent. Each mutual tie is stored once
  in `space.oppositions`. Missing lists default to empty. Normalization drops duplicate
  pairs in either order, self-links and pairs with missing endpoints.
- With oppositions, `runTidy` builds a temporary graph accessed through `T(id)`.
  It visits the chosen note's neighbourhood first, always ranking parents before children.
  If that would put the starting root below the chosen note, reorient the
  temporary graph from the starting root to keep it anchored. Opposition
  pairs point from earlier to later only during layout, so cycles are safe.
  Only positions are copied back. Use `N(id)` for the real graph.
- When several shared groups are ready, `arrangeGroups` breaks ties by the order of
  `space.nodes`. Two groups can compete for the same hub and swap sides on every
  Tidy if their current angles decide which goes first. Ordinary siblings still use
  their angles in manual Tidy so dragging a branch can change its place in
  the fan; Auto tidy (`tidyFresh`) uses stored child order instead.
- `separateRoots` reserves the starting root first, then clear roots in
  stored order. Only actual bubble overlaps trigger movement. Manual Tidy
  checks the selected root's connected cluster of overlaps. Auto tidy checks
  the whole space, including after paste or duplication. Manual Tidy reserves
  other trees' branches as obstacles. Temporary children from opposition follow ordinary branch
  layout.
  `clearRoot` finds the nearest spot with GAP clearance from reserved roots
  using radial projections and circle intersections, with stable tie breaks.
- Auto tidy visits all roots together so shared descendants are placed once.
  `groupPaths` collects shared notes and their ancestors. Measure independent
  branches with `layoutSubtree` before moving the groups. Defer them via
  `fanSkip` until `settlePaths` clears conflicts between groups. `branchSlots`
  divides the remaining angles, then `fitBranch` tries small turns and checks
  the whole branch against fixed and previously placed bubbles. `branchDistance`
  finds the first free distance along each ray. Sort copies of child lists only.
- `reduceCrossings` compares straight connections after placement, counting a
  branch and opposition on one pair once. It checks against the whole space
  but moves only notes in the tidy region, excluding its roots. Each candidate
  shifts a note with its independent descendants or swaps two nearby shared
  junctions with their fans. Keep clearances; manual Tidy also keeps sibling
  order (`staysInFan`), Auto tidy does not. Require fewer total crossings,
  then prefer lower summed squared movement (manual) or shorter total line
  length (Auto tidy). Each moved note
  is locked for the rest of the pass. The fixed comparison budget avoids
  device-dependent results. Keep the detection independent of DOM visibility,
  viewport, animation and middle-drag cutting.
- Old data with a single `parent` is converted by `normalizeSpace`. **Keep old saved data,
  links and files opening.**
- Space files: version 7 when tie descriptions are present (kinded keys),
  version 6 with pins/colors, else version 5 with collapsed branches, else
  version 4. Backups use the highest space version (minimum 3, folders 5).
  Emit the oldest version that fits (`spaceVersion`); never emit v6 for a
  plain space, so older Arbor builds keep opening plain spaces.
  The envelope is `{ format: 'arbor-space', version, space }` with
  `space.settings = { theme, autoTidy }`. Versions 1–3 still open. Only portable
  snapshots and previews keep settings directly on a space. Imported preferences live
  outside undo snapshots in `store.spaceThemes` and `store.autoTidy`.
- Files save that envelope as binary: `ARBOR` magic, kind byte (`S` space,
  `B` backup, `P` protected), format version 1, flags (bit 0: deflate-raw),
  then a payload of varints, length-prefixed UTF-8 and float64 positions
  (`binaryFile`, `writeSpacePayload`/`readSpacePayload`,
  `encodeBackupPayload`/`decodeBackupPayload`). Unlike links, payloads keep
  space/note IDs, timestamps, exact positions and child order. `readFile`
  sniffs the magic and falls back to JSON, so `.arbor.json` files still open.
  Version any payload change and keep old readers.
- Link versions 5 and 6 use `#s=d` + base64url(raw DEFLATE of binary data) or `#s=b` + base64url(bytes)
  when compression is unavailable or doesn't shrink the payload. No data goes to a server.
  - `encodeLink` and `decodeLink` use unsigned base-128 integers and length-prefixed UTF-8.
    The version and flags (dark = 1, Auto tidy = 2) precede the name, root index and note count.
  - Parent-first rows store the parent count, backward index distances, signed integer x/y
    offsets from the first parent or origin, title and text. The final section holds the
    opposition count and pairs of absolute note indexes.
  - Emit v6 only for collapsed branches. Each row encodes twice the parent count
    plus one if collapsed. Decode the count before applying the tie limit. With
    no collapses, keep the original v5 bytes.
  - Link v8 (tie descriptions): like v7, but each tie-note row carries a
    kind (0 branch, 1 opposition) before the text, so IDs remapped on open
    cannot lose or swap descriptions. v7 rows are legacy unkinded keys.
  - Link v7 (pins/colors/tie descriptions): each row encodes
    `parentCount * 32 + nodeFlags` where flags are collapsed 1, pinned 2,
    color index shifted left 2. After the opposition pairs comes a tie-note
    section: count, then (index, index, text) rows. Emit v7 only when
    `hasExtras(space)`. In binary space/backup payloads, version ≥ 6 stores
    the same `nodeFlags` byte per node (older versions store collapsed 0/1)
    and appends the tie-note section after oppositions.
  - Protected backups: `ARBOR` + `P` file whose sealed payload is
    `B` (0x42) + compression flag + backup payload. A protected space payload
    starts with the flag byte (0/1) and legacy JSON with `{`, so the first
    byte distinguishes all three. Keep that invariant.
  - The original `#s=z` and `#s=j` JSON links (v1–4) still open.
- Protected shares use Web Crypto. `#s=e` carries a base64url envelope around
  the ASCII kind byte (`b` or `d`) and binary link payload. Compress before
  encryption. Apply the original link limits after allowing 46 extra bytes.
  Protected files are binary (`ARBOR` + `P`): the raw envelope around a flag
  byte plus the (usually deflated) binary space payload. Older files with a
  `{ format: 'arbor-encrypted', data }` JSON envelope around UTF-8 JSON still
  open; their payload starts with `{` instead of a flag byte. Never use link
  limits for files.
  - Envelope v1 starts with byte 1, 16 random salt bytes and a 12-byte random
    IV, then AES-256-GCM ciphertext with a 16-byte tag. Authenticate the UTF-8
    context `arbor/link/v1` or `arbor/file/v1`. Derive independent nonextractable
    keys using PBKDF2-HMAC-SHA256 with 600,000 iterations. Version any changes.
  - Authenticate before parsing or expanding. Never persist passwords, include
    them in URLs, or fall back to plaintext when encryption fails.
- `normalizeSpace` and link packing traverse iteratively (deep trees must not
  overflow the stack); keep new graph walks iterative too. Undo history is
  capped by entries (`CONFIG.undoEntries`) and approximate bytes
  (`CONFIG.undoBytes`, per-entry `_bytes` estimate; shared unchanged notes
  make it conservative).

**Gotchas**
- `dragIds(id, shift)`: plain drag returns only the note/explicit selection;
  Shift-drag expands to the branch and counts arriving parents once per real branch. Use the growing
  set to handle paths of different depths and move each note once. Keep
  `subtreeIds` unchanged for Focus and reachability. On release with Auto
  tidy on, `freshTidy` re-seeds from the graph, so where a branch was
  dropped does not anchor the result (the starting root's dropped place
  does, as the layout anchor).
- `panelSizes` contains optional pixel preferences for docked width, floating
  width, height and right-aligned top position, and phone sheet height. Merge
  each field separately. The default is an empty object. Only save a completed
  resize. Viewport clamping leaves the preferred size intact. Previews use a
  temporary copy. Keep these UI preferences out of undo, shares and backups.
  `visibleWidth` and the toolbar use the actual docked width. The content
  scrolls independently of the header and handles.
- Pan, zoom, drag and resize share one pending animation frame. Only `movingIds`
  interpolate. Three consecutive frame gaps above 32 ms during active work
  finish easing at the target and suppress shadows and transitions until 350 ms
  of quiet. Keep reduced motion and final layout positions independent of timing.
- `draw` checks a 20-world-unit margin around the screen. Keep SVG groups for
  stacking order, but skip painting off-screen groups and skip unchanged geometry.
  Test lines independently of their endpoints. `e.segment` is reused by cutting,
  so invalidate it on endpoint movement, radius or parallel-offset changes.
  `inView` is separate from Focus and folds. Keep the entire graph available
  to search, Fit, Tidy, history and exports. Only pass a note to `commit(n)`
  for text-only edits. Structural changes still need the full `commit()`.
- `syncBranches` follows child links from all roots until it hits a collapsed note.
  Opposition never establishes visibility. Search can temporarily show hidden
  notes and selecting a hidden match reveals one path without saving a change.
  Exclude hidden lines and notes from cut gestures, drop targets, box selection
  and Fit. Preview and viewer overrides stay out of exported and saved copies.
- Focus is a view filter. Keep it out of storage, undo, sharing and Tidy.
  Link distance uses breadth-first traversal over parents, children and mutual
  oppositions. Whole branch traverses ancestors and descendants separately
  and includes only the selected note's direct opponents. Keep hidden ties
  out of cut gestures and hidden bubbles out of drop targets and box selection.
- Search is transient. Keep previews separate from `store.spaces`, and use
  both space and note IDs for matches because copies can share note IDs.
  Render imported strings as text. Search checks the live model, draws rows
  in batches of 40 and refreshes on storage updates. Wait for a successful
  outgoing save before switching spaces. Use the existing `switchSpace` and
  `select` paths to preserve editing locks and the stationary canvas.
- `restore()` rebuilds node objects. Re-fetch nodes with `N(id)` after an undo; don't hold on
  to old references.
- `preview` (a shared link being viewed) must never be saved. `save()` checks this, and
  `.edit-only` elements are hidden in preview.
- Call `checkpoint()` before a change and `commit()` after it. History keeps up
  to 300 snapshots with shared, immutable copies of unchanged notes and oppositions.
  Update `sameNode` and `snapshot` together when changing the note schema. Never
  give the live graph references to history arrays. `normalizeSpace` copies them
  on restore. `beginFieldEdit` checkpoints on the first input per visit. Keep
  DOM field writes in `fillPanel` conditional to preserve the browser's text undo.
- History snapshots must not share mutable objects with the live graph.
  `snapshot` copies nodes/oppositions; when adding space-level fields (like
  `tieNotes`), copy them there too and extend `sameNode`/`matchesSnapshot`,
  or undo will silently fail to revert them (known bug, see Known limits).
- Pinned notes enter Tidy through the `fixed` set but keep their links in
  `layoutGraph` (drag-fixed branches are isolated instead); `runTidy`
  restores pin coordinates and fans branches around pins, and
  `separateRoots` reserves pinned roots first.
- `draw` records the visible endpoints of each line after clipping and offsetting it.
  `traceCut` tests each piece of the drag against those segments in world coordinates.
  `cutTies` removes all marked lines together and calls Auto tidy once, so the whole
  stroke takes one undo step.

## Decisions and why

- **Plain straight lines** between notes, at the owner's request.
- **The dragged note becomes the child** when linking. This was reversed from the first version
  at the owner's request.
- **Layout is optional.** Automatic layout was removed because it moved notes the owner had
  placed. Tidy is manual, with an opt-in auto tidy per space.
- **Shared notes sit between their parents.** Groups of linked notes form even shapes, as the
  owner wanted for their example (a, n, b, test7, "this one" forming a star).
- **Duplicates have no links.**
- **No in-app autocorrect.**
  - A typo list, and later a dictionary corrector, were built: a 460 KB `words.txt` made from
    wordfreq (CC BY-SA) and Hunspell/SCOWL.
  - The owner then chose the system autocorrect instead, and all of it was removed in
    `7aa8e9f`.
  - In testing, desktop Chromium's built-in autocorrect changed nothing; it only underlines.
- **No cap on the number of parents.** Offered, not requested.
- **Backup goes where the owner picks.** Originally a folder only (no
  server, so no cloud sync), in Chrome and Edge on a computer. On 2026-12-18
  the owner asked for direct Google Drive sign-in as well, behind the same
  single Back up button; both destinations can run together. Drive backup is
  the one feature that uploads notes, and only when turned on.

## Known limits / possible next steps

- The **Chrome regression tests** PR check is not a required status check:
  the `Protect published main` ruleset (id 29515612, verified 2026-12-18)
  requires a pull request (0 approvals) and blocks deletion/force pushes,
  but has no required-status-checks rule, so a red check does not block
  merging. Owner action to close the gap: in the ruleset, add a
  required-status-checks rule requiring `Chrome regression tests`
  (GitHub Actions), with "require branches to be up to date before
  merging" on if strict up-to-date merges are wanted (note: strict mode
  plus every PR touching `NOTES.md` means queued PRs go stale as each
  merges; the stale-snapshot guard already flags that case). Agents
  cannot edit rulesets with their current tokens and must not merge past
  a red check meanwhile.

- Google Drive backup/sync has the owner's OAuth client ID in
  `GOOGLE_DRIVE_CLIENT_ID` (`js/backup.js`); live sign-in and backup were
  verified by the owner on 2026-12-18. The Google OAuth app is still in
  Testing, so only accounts added as test users can connect (others get
  Error 403 `access_denied`) until the owner publishes the app and completes
  any brand verification Google requires; two-device sync (manifest,
  30-second poll, adopt/reverse dialog, tombstones) must be live-tested
  on a second device/browser before publishing. `drive.file` is the only
  scope. The sync check lists the first 1,000 Arbor files in the folder.
  The memory-only token lasts about an hour with no refresh, so Drive sync
  pauses until reconnected, including in every new tab, and only checks
  for remote changes while connected. `drive.file` means Arbor cannot see
  a Drive folder or files it did not create, so restoring a backup-only
  space is download-then-open, and moving the Arbor folder's files
  elsewhere orphans them from Arbor's view. Duplicate Arbor folders (e.g.
  created before appProperties marking) resolve to the oldest; duplicate
  space files resolve to the newest, the rest tagged backup-only. Older
  Arbor versions ignore the manifest/role tags and can overwrite space
  files (the next sync check asks adopt/reverse). Space-file uploads
  are multipart up to 5 MiB and resumable above that (chunked, resumes
  from Drive's reported Range; see Recent work 2026-12-25); the
  manifest stays multipart. A live >5 MiB Drive upload has not been
  tested against a real account yet.

- Document import is plain text only: images, comments, footnotes, headers/
  footers and rich formatting are dropped, and legacy `.doc` and `.pdf` are
  not supported. A `.gdoc` shortcut carries no text, so it imports as a link
  note. Folder picking depends on `webkitdirectory` support; the Files picker
  and drag-and-drop are the fallbacks. Very large imports can exceed
  localStorage even after the over-8-MiB confirmation.

- The local search can leave crossings in crowded or fully connected groups.
  On large graphs it may reach the work limit before considering every pair.
- Remaining from the 2026-12-16 reviews (the rest is fixed; see Recent
  work): Auto tidy requests a whole-space pass rather than a local one, the
  tidiness score's movement term does not guide Tidy's choices, and
  `layoutSubtree` still recurses on extremely deep trees. `layoutScore` is
  refused above 2,000 notes / 4,000 edges rather than freezing.
- Deliberately deferred (owner's call pending): password-encrypted local
  spaces (interacts with multi-tab sync, history, trash, folder backups —
  data-loss risk), IndexedDB as primary storage, background Tidy worker
  (needs CSP `worker-src`), separate hostname/custom domain (needs purchase
  and DNS). Benchmarks (`tests/bench.cjs`) exist to justify the perf items.

## Script policy

The early CSP meta tag allows same-origin scripts plus the Google Identity
Services script (`script-src 'self' https://accounts.google.com/gsi/client`),
same-origin styles plus inline style attributes
(`style-src 'self' 'unsafe-inline'`), data images for the favicon, GIS frames
(`frame-src https://accounts.google.com/gsi/`) and connections to GIS and the
Drive API (`connect-src https://accounts.google.com/gsi/
https://www.googleapis.com`). There are no inline scripts or style blocks.
The GIS script is inserted dynamically only when the user chooses Google
Drive backup — that is the trust boundary: until then nothing third-party
loads and nothing is uploaded. Keep the policy ahead of the theme script and
stylesheet. Note `'self'` covers the whole
`ivankaijuntse.github.io` origin, which the homepage shares; the homepage has
a separate policy that blocks scripts. Both sites share the same browser
storage origin. Never assume URL paths isolate notes or backup handles.

The link codec bounds compressed and expanded data to 8 MiB and checks up to
5,000 notes and 20,000 combined ties. Keep the sender and both legacy and current
readers consistent. Exports still allow files when a link is unavailable. Large
file imports require consent and may still exceed device memory or storage limits.

## Practical checks

The [regression suite](README.md#regression-tests) runs on pull requests.
It uses Node's test runner and Playwright Core with installed Chrome. The server
binds to a random loopback port and serves the checked-out app files. Each test uses
fresh browser storage. The tab handoff test opens two pages in one context.
Use observable app or storage state for waits. Keep tests independent of the
published site, real notes, credentials and the backup folder. Update the
test lockfile with any dependency change. The workflow has read-only access
and cancels superseded runs for the same PR. `npm --prefix tests run bench`
times load/Tidy/statistics/packing at 100–5,000 notes (local measurements,
not a guarantee).

**Multiple tabs.** A Web Lock per space controls editing. Short, separate locks
coordinate updates to the shared store and writes to the backup folder. The local
baseline lets a save distinguish this tab's changes from changes elsewhere. Storage
events refresh other tabs. BroadcastChannel requests handoffs, with storage messages
as a fallback. The outgoing editor sends a temporary `.ready` marker after saving.
It keeps the lock until the requesting tab acknowledges the same ticket via `.seen`.
These temporary keys carry no note content. A missing receipt cancels the transfer.
Without Web Locks the single-tab behavior remains. Use `readOnly()`
for editing guards and `preview` for shared snapshot behavior only.

Test with three tabs in one disposable profile. Open the same note twice, edit it
and hand off before the save timer fires. Check the previous editor cannot mutate it.
Edit different spaces simultaneously, reload and check both. Check switching spaces,
deletion, opening a shared link and closing an older tab after a handoff.

The owner uses Windows and PowerShell. Run `py -m http.server 8765` from the repo root
and open http://localhost:8765/. Use a fresh profile. If using existing test data,
back up `localStorage['arbor.store.v1']` and restore it afterward. Never connect tests
to a real backup folder.

| Change | What to exercise |
|---|---|
| Editing | Type one character at a time to trigger input events. Undo and redo. Switch notes and click empty space to close without creating a note or moving the canvas. |
| Connections | Make a branch and an opposition on the same pair. Cut both, cancel once, then release and undo the whole stroke. |
| Layout | Use a shared child and two competing groups. Repeat Tidy, then toggle Auto tidy twice. Check for alternating layouts and unintended ancestry changes. |
| Branch dragging | Plain-drag a parent (only it moves), Shift-drag one parent, all parents and a common ancestor. Check nested shared notes, collapsed branches, opposition, Auto tidy on release, then Undo and Redo. |
| Sharing | Open a link in a clean profile. Check positions and theme, then Save a copy and verify Auto tidy. Repeat with a file. |
| Protected shares | Try wrong passwords, damaged data, cancel and retry. Verify a large space still offers a protected file. |
| Rendering | Pan a large graph, resize, zoom, cut a line with both ends out of view, undo, then Fit. Check geometry after editing a title and after a slow Tidy animation. |
| Note panel | Resize each mode, switch modes, reload, shrink and expand the window, then reset one mode. Verify the camera stays still and previews leave preferences intact. |
| Backup | Use a disposable folder. Restore twice to check deduplication, then change one note and check the conflict copy. For Drive, never test against a real account in the suite; mock GIS and Drive fetch. |

For a layout test with a shared link, use **Save a copy** before running Tidy.
For delivery and the owner's standing merge preference, follow [AGENTS.md](AGENTS.md).

**Drive unwritable-file handling (2026-12-19).** One unwritable, foreign or
trashed file in the Arbor Drive folder no longer aborts the whole sync
(now `js/drive.js`): `driveFetch` records the Drive error `reason`, and a 403
other than quota/rate limits (`driveUnwritable`) on a space file or the sync
manifest replaces it with a fresh file in the folder, leaving the old file
untouched; a replaced space file is remembered in `backup.drive.declined`
so it is not rediscovered as a remote change, and the newest manifest is
the authority. `listDriveFiles` requests `capabilities(canEdit)` so known
read-only files are replaced (and role-tagging skipped) without a doomed
PATCH; failed role tags (404/403) never abort sync because the manifest is
the active/backup-only authority. An unreadable space download (403/404)
is skipped like a damaged file, preserving local notes; 401/429/5xx still
abort. Per-space upload failures (quota, unwritable folder) let the other
spaces sync, then report the failure without committing a manifest that
claims the missing uploads; space uploads that landed are persisted first.
Regression test: "Drive sync replaces unwritable files and keeps syncing
writable spaces" (mocked Drive, append-only in `tests/arbor.test.cjs`).

**Drive follow-ups (2026-12-19, board #113).** Ported from the superseded
PR #85 after PR #84 merged: if creating a fresh space/manifest file in the
Arbor folder also gets a permission 403, the error now says the Arbor
folder is read-only for this account (ask the owner for edit access or
reconnect to an editable folder; local notes unchanged) instead of the raw
Drive message; quota/rate-limit 403s are unchanged. A skipped role tag on
an unwritable backup/duplicate file is reported once per file by toast
(appended to the adopt/reverse toast when there is one) and remembered in
`backup.drive.unwritable`, pruned when the file leaves the folder, so
later syncs stay quiet. Hardening from the tier B second review: a space
file whose download returns 403 but which reports `canEdit=true` is now
marked unreadable and replaced with a fresh file — never PATCHed over
cloud content this device could not read, and never via an older declined
duplicate (the unreadable primary itself is the replacement target; the
old file stays untouched and declined). Regression test: "Drive
download-403 file is replaced, unwritable tag reported once, read-only
folder named" (mocked Drive, append-only). Owner live retest of Drive
sync against the real folder after PR #84 remains owner-side and pending;
it does not block these code follow-ups.

**Drive false read-only folder (2026-12-19, board #127).** Owner retest:
the 403 "Arbor folder is read-only" error persisted with the same
connected email, a folder Arbor created, and after trashing/deleting
the original folder and letting Arbor create a fresh one. Root cause
class (now in `js/drive.js`): `driveFolderReadOnly()` discarded Drive's
actual 403 reason/message and labelled every non-quota create-file 403
as a read-only folder without ever checking the folder's capabilities,
and connect-time folder selection ignored
`capabilities(canAddChildren)`/`isAppAuthorized`, so reconnecting after
stopping backup could loop back onto a tagged read-only folder instead
of creating a fresh one. Fix: folder listing/creation request
`ownedByMe,isAppAuthorized,capabilities(canAddChildren,canEdit)`;
with no configured folder, candidates that cannot accept children or
are not app-authorized are skipped and a fresh folder is created (the
read-only folder is left untouched; a configured folder is never
switched silently). A create-file 403 now checks the folder itself
(`driveCreateInFolder`): if it reports `canAddChildren`, one bounded
retry covers app-authorization lag on a just-created folder, and a
persistent failure surfaces Drive's actual status, reason (parsed from
`errors[0].reason` or an ErrorInfo detail) and message without falsely
claiming the folder is read-only; the read-only wording is kept only
when capability does not prove the folder writable. Quota/rate-limit
exclusions also cover `sharingRateLimitExceeded`/`RESOURCE_EXHAUSTED`.
Regression test (append-only): "Drive connect skips a read-only tagged
folder and a writable-folder 403 is not called read-only". Local suite
not run in the builder worker (execution-risk restriction on the cloned
tree); CI Chrome regression tests are the check of record. Owner live
retest still needed: if it still fails, the toast now names Drive's
actual 403 reason to act on.

**Drive 403 diagnostics (2026-12-19, board #128, rebased board #136).**
Owner live retest: the read-only-folder 403 persisted for a fresh
Arbor-created folder on the same account, so the generic message alone
was undiagnosable. PR #87 (board #127) landed the capability-aware
`driveFolderReadOnly(cause)` first, so this change keeps only the parts
unique to PR #88: space/manifest download failures go through
`driveHttpError`, which keeps Drive's real message/reason (including an
ErrorInfo detail reason) instead of only the status number, while the
403/404 invalid/unreadable flags on space downloads are unchanged.
Regression test: "Drive 403 creating a file in a fresh app-created
folder surfaces the real reason" (mocked Drive: fresh folder reporting
`canAddChildren`/`canEdit`/`isAppAuthorized`, create 403s with
`insufficientFilePermissions`; toast carries `Drive said 403
insufficientFilePermissions: ...`, local notes unchanged; append-only in
`tests/arbor.test.cjs`).

**Drive fieldNotWritable payload fix (2026-12-19, board #137).** Owner
live retest after PR #87/#88: creating a file in the fresh Arbor folder
403'd `fieldNotWritable` ("resource body includes fields not directly
writable") even though the folder reported `canAddChildren`. Root field:
`trashed: false` in the multipart **create** metadata of
`uploadDriveFile`/`uploadDriveManifest` (now `js/drive-upload.js`) — Drive accepts
`trashed` only on update (untrash), never on create; the folder create
(no `trashed`) succeeded, then the first space-file create failed.
Fix: metadata is now built per operation from the writable allowlist —
create: `name`, `parents`, `mimeType`, `appProperties`; update: `name`,
`trashed: false`, `appProperties` (untrash on update kept). Folder
create and role-tag PATCH already sent only writable fields.
Regression test (append-only): "Drive create/update payloads use only
writable fields (no trashed on create)" — strict mock 403s
`fieldNotWritable` on any non-allowlisted field and asserts the exact
metadata key sets for folder/space/manifest creates and update PATCHes;
the permissive mocks had hidden this. Local suite not run in the
builder worker (execution-risk restriction on the cloned tree); CI
Chrome regression tests are the check of record. Owner live retest
still needed.

**Drive payload audit, remaining paths (2026-12-19, board #138).** After
PR #89 (board #137) dropped `trashed` from create payloads, the audit of
all four Drive write sites (now `js/drive.js`/`js/drive-upload.js`) is: space/manifest create
`{name, parents, mimeType, appProperties}`, space/manifest update
`{name, trashed: false, appProperties}`, folder create
`{name, mimeType, appProperties}`, role-tag PATCH `{appProperties}` only
(spreading existing keys, so unrelated appProperties survive). One gap
remained: `driveUnwritable()` classified a 403 `fieldNotWritable` as an
unwritable file, so a payload bug would trigger replace-file /
folder-read-only handling and mask itself. It is now excluded alongside
quota/rate limits and stays a plain failure carrying Drive's message.
Regression test (append-only): "Drive role-tag and manifest-update
payloads are exact; fieldNotWritable is not unwritable" — asserts the
exact role-PATCH and manifest-update bodies, then that a
`fieldNotWritable` space update creates no replacement and marks nothing
declined/unwritable. No Chrome in the builder workspace; CI Chrome
regression tests are the check of record. Owner live retest still needed.

**Left-click connection menu (2026-12-19, board #156).** A left click (no
drag, no Shift) on a branch/opposition line now opens the same `edgeMenu`
as right-click (`endGesture` in `js/canvas.js`, same read-only gate);
right-click is unchanged, dragging from a line still pans, Shift+click and
bubble click/drag/select are untouched, and the line hit cursor is now
`pointer`. Help text in `index.html` updated. Regression test appended:
"left-clicking a connection opens the same menu as right-clicking it"
(left menu items, right-click identical, drag-from-line pans with no menu,
bubble click still opens the note).

**Walkthrough tutorial on first visit (2026-12-19, board #157).**
`js/tutorial.js` (loaded between `restore.js` and `boot.js`) shows an
eight-step native dialog (`#tutorialDialog` in `index.html`) covering
canvas/notes, branching/connecting, opposition/collapse/focus/pin/color,
Tidy/Auto tidy/selection/undo, spaces/folders/search/import,
Present/Export/statistics, sharing (link/file/password), and
data/backup/Recently Deleted/version history. It auto-shows only when
the browser has neither the `arbor.tutorial.v1` localStorage record nor
a saved store at load (`hasSaved` from `loadStore`): a returning
browser is marked seen instead of interrupted, and shared-link
previews and recovery are never covered. Skip/Done/Esc/backdrop all
record the key; **Replay tutorial** in the Controls panel (`#tutorialBtn`,
`openTutorial`; moved from the spaces menu 2026-12-22) replays it. It touches no notes or store data. Test harness:
`profile(t)` marks the tutorial seen by default so the dialog does not
cover other tests; `{ tutorial: true }` opts out, and the appended
regression test pins first-visit show/walk/dismiss-persist/replay and
the returning-user no-show. Local suite not run in the builder worker
(execution-risk restriction on the cloned tree); CI Chrome regression
tests are the check of record.


**Notes-visualization reframe, no philosophy connotation (2026-12-22, board #270).**
Owner dispatch: Arbor is framed as visualizing notes and how they connect
(notes as nodes, links/branches, structure at a glance), not as a
philosophy app. Wording/example content only — no behavior, sync, or
save-format change; existing user data untouched. Changed: page title
and new meta description, empty-state heading, note placeholder
(`index.html`, `js/panel.js`), tutorial welcome/Present wording
(`js/tutorial.js`), default names for newly created spaces only
("First space"/"New space" in `js/store.js`, `js/spaces.js`,
`js/restore.js`; existing spaces keep their names), the example space
(`js/spaces.js`: same 13-note topology — one shared child of two
opposing notes — now "Plan a community garden"), README headline/
intro/example/Present wording, AGENTS.md scope line, and this file's
"What Arbor is" and Example space reference sections. Tests updated for
the example titles, Markdown export opposition line, default space
name, and the protected-backup plaintext check. "Oppose/opposition"
stays as the generic name for the contrasting-link feature (internal
`oppositions` save field unchanged); branch/bubble/tree logo stay as
the Arbor brand metaphor. Historical Recent work entries above keep
their original wording. Checks: see the PR/board RESULT for CI.

**Interactive feature-showcase tutorial (2026-12-22, board #281).**
`js/tutorial.js` now shows ten short showcase steps instead of eight
text walls: create, branch/connect, oppose, collapse/focus, Tidy/Auto
tidy, spaces/import, search, Present/export/statistics, share, and
backup/history/trash — each major feature exactly once, caption at
most 140 characters, matching the notes-visualization framing (no
philosophy wording). Each step renders an animated sandbox demo scene
(SVG bubbles/lines/cards built from static markup in `TUTORIAL_DEMOS`,
styled in `style.css`, `prefers-reduced-motion` disables animation)
plus a cue chip naming the real control, a progress bar, and clickable
progress dots. Back/Next/Skip, arrow keys, Esc/backdrop, focus on
Next, `aria-live` caption, and the 760px phone layout are preserved;
first-visit auto-show gating (`arbor.tutorial.v1` + `hasSaved`,
preview/recovery excluded) are unchanged; replay later moved to the
Controls panel (2026-12-22). Demos are artwork inside the dialog only: no demo notes
are created and no user notes, store, save, or backup code is touched,
so nothing needs cleanup on finish/skip. The regression test walks
all ten steps (buttons, arrows, dots) asserting feature order/
uniqueness, demo + cue presence, the 140-character cap, no philosophy
wording, and an unchanged store. Local suite not run in the builder
worker (execution-risk restriction on the cloned tree, no real-browser
visual check); CI Chrome regression tests are the check of record and
the integrator should visually check desktop + phone widths.

**Shift-drag moves the whole branch, plain drag only the note (2026-12-22, board #318).**
Owner dispatch inverting the old semantics (was: drag = branch, Shift =
alone). `dragIds(id, shift)` in `js/store.js` now returns just the note —
or the explicit selection when dragging a selected bubble — for a plain
drag, and expands to the whole branch only under Shift, keeping the
all-parents-must-move rule for shared notes (single-parent descendants of
a Shift-dragged selection now follow too). No save-format, sync, or
ancestry change; connections and collapsed branches behave as before.
Help card (`index.html`), gesture comment (`js/panel.js`), README
(shared-branch section + controls table) and the NOTES reference
sections above updated. Regression tests updated to pin both modes:
plain vs Shift on a parent with shared/downstream joins, a collapsed
common ancestor, an explicit selection, and plain-drag line endpoints.
Local suite not run in the builder worker (execution-risk restriction on
the cloned tree); CI Chrome regression tests are the check of record.

**Example tree restored, wording reframe kept (2026-12-22, board #317).**
Undo of the example-content part of board #270 / PR #93 only: the
first-run example in `js/spaces.js` is again the pre-#93 epistemology
tree ("What is knowledge?", 13 notes, Safety condition stemming from
both Reliabilism and Virtue epistemology, which oppose each other),
restored verbatim. All #270 app-facing wording stays: notes-
visualization title/meta/empty-state/placeholder/tutorial/README
headline, "First space"/"New space" default names. Judgment: the
example's topic is sample content the owner asked to have back, not
app framing, so it returns as-is while framing text stays neutral.
README example paragraph, the Example space reference above, and the
three example-dependent tests (opposition titles, Markdown export
line, protected-backup plaintext check) follow the restored example.
No behavior, sync, or save-format change. Checks: see PR/board RESULT.

**Startup backup-connect prompt (2026-12-22, board #320).** Owner dispatch:
on login/startup, prompt to connect the computer folder and Google Drive
when either is not connected. Implemented as the non-modal `#connectPrompt`
card (`index.html`, `style.css`, `js/folder-backup.js`, `js/restore.js`): decided once in
`initBackup` from the destinations missing at startup (folder
off/paused/error where `canPickFolder`, Drive off/paused — a configured
Drive always starts paused because its token is memory-only), one row per
missing destination with Choose folder/Resume or Connect/Reconnect wired
to the existing `chooseBackupFolder`/`resumeBackup`/`connectDrive` flows,
rows dropping as each connects and the card hiding when both are
connected. **Not now** remembers dismissal per destination in localStorage
`arbor.backupPrompt.v1`; connecting clears that destination's dismissal so
a later disconnect prompts again, while a mid-session pause/stop never
pops the card up. Hidden in preview/watching/recovery and never blocks
the app. No sync, save-format, or data-loss path changed: the prompt only
calls the existing connect flows. Tier B (auth/sync-adjacent). Tests:
`profile()` seeds the dismissal by default (like the tutorial) and the new
startup-prompt test covers neither connected, folder-only then
both-connected via the prompt (mocked Drive), dismissed across a reload,
and paused-Drive-only / paused-folder-only rows. README Automatic backup
and the NOTES Backup reference updated; this supersedes the 2026-12-15
no-prompt-on-open note. Checks: `node --check` on all app scripts and the
test file; full Chrome suite is CI (not run in the builder worker), and
the reviewer should visually check the card at desktop + phone widths.

**Connect prompt yields while opposing (2026-12-22, board #333).**
Follow-up to the tier B second review on board #331: `#connectPrompt`
and `#opposePrompt` share the bottom-center anchor and z-index 6, so a
visible startup connect prompt covered the oppose prompt and its Cancel
button. `style.css` now hides `#connectPrompt` while `body.opposing`
(alongside the help card/toggle); the prompt is not dismissed, so it
reappears when opposing ends. Pinned by a regression test that shows the
connect prompt, starts opposing from the example root, and asserts the
oppose prompt is visible, the connect prompt is not, and cancelling
restores it. Checks: see PR/board RESULT.

**Downloadable icon files (2026-12-22, board #323).** Owner dispatch
for a downloadable Arbor icon (likely a Google OAuth consent screen,
which needs a square PNG). Source asset: the existing inline favicon
SVG in `index.html` — no redesign. Added `assets/icon.svg` (that SVG
verbatim) and `assets/icon-512.png`, `assets/icon-192.png`,
`assets/icon-180.png` rendered from its geometry at 2048px and
downscaled (cream `#f5f0e6` rounded square, dark `#1c1916` tree,
transparent corners; dimensions and corner/centre pixels verified,
512 render visually checked). README Files table and the Browser
icon/logo reference above updated. No app behavior change; the inline
favicon is unchanged. Local suite not run in the builder worker
(execution-risk restriction on the cloned tree); CI Chrome regression
tests are the check of record.

**Advanced mode toggle (2026-12-22, board #321).** Spaces-menu
**Advanced mode** on/off item gating collapse, middle-drag cut, focus,
presenting, space statistics, Recently Deleted, protected-backup
download and password-protected share; details in the Features
reference above. Default choice: off for a brand-new profile, on for a
saved store predating the setting (current behavior preserved for
existing users, including their collapsed branches). No save-format,
sync or data change: `store.advanced` is a local UI setting merged
field-scoped across tabs, and toggling never touches collapsed flags,
trash contents or protected files. Local suite not run in the builder
worker (execution-risk restriction on the cloned tree); CI Chrome
regression tests are the check of record.


## Appendix: detailed user guide and operations (moved from README.md, 2026-12-23, board #351)

The text below is the previous `README.md` preserved verbatim (headings
demoted one level) when the README was rewritten as a short front door
for outside readers. It remains the detailed reference for controls,
sharing, backup, data behavior, local running, regression tests, and
the file map.

## Arbor

**Visualize your notes and how they connect.**

Each note is a node — a bubble on an open canvas — and lines link related notes, so you
can see the structure of a project, a plan, or anything else you are working on. A note
can branch from another, and one note can stem from several. The canvas shows only
titles; click a bubble to read and write its text.

**Open it:** https://ivankaijuntse.github.io/arbor/

It runs entirely in your browser. There's no account or sign-up, and nothing is
uploaded unless you turn on Google Drive backup.
See the [privacy policy](privacy.html) for exactly what Arbor accesses,
where it is stored, and how to delete it or revoke Google access.

### Getting started

1. Click empty space to make a note and give it a title.
2. Click a note, then **＋ Branch** to grow a new note from it.
3. To connect notes you already have, **right-drag** one note onto another. The note you drag
   becomes a branch of the one you drop it on. Do it again onto a different note to give it a
   second parent.
4. Press **Tidy** to arrange a note's branches and opposing notes. Notes otherwise stay where you put them.

Tidy places linked groups first, then spreads the remaining branches into the
available gaps. In crowded areas it turns or extends a branch as a unit to keep
its bubbles clear of nearby notes. **Tidy** and **Auto tidy** then look for
small changes that reduce crossings between branches and opposition lines.
When two changes remove the same number of crossings, manual **Tidy** prefers
the one that moves notes less. **Auto tidy** does not try to preserve current
positions at all: it seeds the layout from its structure alone (siblings in
their stored order, other roots lined up beside the starting root) and
prefers the perfectly tidy result over not moving notes, so toggling it off
and on, or dragging a branch, settles into the same shape every time. Only
the starting root's place and pinned notes stay anchored. Some crossings can
remain, especially in dense groups.

A **root** is a note with no parent. If roots overlap, select one and press
**Tidy** to separate that group, even if the notes have no branches.
**Auto tidy** checks the entire space, but leaves unconnected notes where
you put them, and they never push connected notes around: adding an
unattached note moves no existing notes (if the new note would overlap
another, only the new note shifts to the nearest clear spot). The
starting root stays put; other roots line up beside it in stored order with room for their trees. Opposing notes still follow
the same layout rules as linked branches.

#### Move a shared branch

Dragging a bubble moves just that bubble; its branches stay where they are.
**Shift-drag** moves the whole branch — the bubble and everything stemming
from it. If A and B are both parents of C, Shift-dragging A alone leaves C
and its branches in place. Shift-drag a common ancestor of A and B, or
Shift-click both parents and Shift-drag the selection, and C moves with
them. All parents must move together, even when some branches are
collapsed. You can also drag C directly.

A plain drag of a selected bubble moves just the explicit selection. With
**Auto tidy** on, the space re-tidies perfectly at the end of a drag, so a
dropped branch returns to its tidy place; pin a note to keep it put.

#### Show opposition

Hold **Ctrl** and **right-drag** one bubble onto another to draw a dashed red opposition tie.
You can also open a note, choose **Oppose…**, then click or tap another bubble.

**Tidy** and **Auto tidy** count an opposition tie like a branch when arranging notes.
For example, if two branches of a note oppose each other, tidying that note makes a
triangle. Opposition is mutual and doesn't change which notes move together when dragged.
Two notes can share both kinds of line. Tidy counts that pair once.

In either note's **Opposes** list, select a title to open that note or **×** to remove the
tie. You can also right-click the dashed line and choose **Remove opposition**.

A note with no tie to the main tree has a dashed border. An opposition tie counts:
a note joined to the tree only by opposing one of its notes gets a solid border.

#### Cut connections

Hold down the **middle mouse button** (usually the scroll wheel) and drag across one or
more branch lines or opposition ties. Crossed lines turn dotted red. Release to cut them
without deleting the notes. Press **Esc** before releasing to cancel, or **Ctrl+Z** after
releasing to undo the whole stroke.

**Or start from an example** opens an example space you can explore or
delete. Reliabilism and Virtue epistemology oppose each other in it, and the Safety
condition stems from both.

### Controls

| Action | How |
|---|---|
| Close a note | Click empty space, press Esc, or click × |
| New note | Click empty space with no note open or selected |
| Open a note | Click its bubble |
| Search notes | Magnifying glass or Ctrl+K (⌘K on Mac) |
| Focus on a note | Open the note and click **Focus** in its header, or choose **Focus** in its right-click (long-press) menu |
| Collapse or expand branches | Open the parent note or right-click its bubble. Click the count to expand. |
| Make a note a branch of another | Right-drag it onto the other (or Alt+drag) |
| Show mutual opposition | Ctrl + right-drag, or choose **Oppose…** and select another bubble |
| Cut branches or opposition ties | Middle-drag across lines and release. Esc cancels. |
| More actions (unlink, detach, tidy, delete…) | Right-click a bubble or a line; on touch, long-press a bubble |
| Move a note | Drag it (Shift+drag to move it with its branches) |
| Arrange branches and opposition ties or separate overlapping roots | Tidy in the panel or right-click menu |
| Select several notes | Shift+drag on empty space, or Shift+click |
| Copy / paste notes | Ctrl+C / Ctrl+V (pasted at the pointer, without links), or **Copy**/**Duplicate** in a bubble's right-click (long-press) menu |
| Delete | Delete key, Delete in the panel, or **Delete note** in a bubble's right-click (long-press) menu |
| Undo / redo | Ctrl+Z / Ctrl+Y or Ctrl+Shift+Z |
| Pan / zoom | Drag empty space / scroll |
| Float the note panel | Click **Float on the right** next to ×, then drag the top bar anywhere. Click **Dock to the right** to restore full height. |
| Resize the note panel | Drag the left edge when docked, any edge or corner when floating, or the top edge of the phone sheet. |

While typing, the shortcuts use your browser's text history. The toolbar arrows
always undo or redo actions across the space. Editing a title, note body or space
name counts as one step each time you work in that field. For example, if you
change a title and then type a paragraph, the first toolbar Undo removes the
paragraph and the next restores the title. Clicking into a field without typing
keeps Redo available. Outside text fields the shortcuts work like the arrows.

### Resizing the note panel

Arbor remembers the docked width, floating width and height, and phone sheet
height separately in this browser. Resizing leaves your notes in place. If the
window gets smaller, Arbor fits the panel to the available space and restores
your preferred size when there’s room. Changes in shared previews are temporary.

Double-click an edge to reset the current mode. Press **Esc** during a drag to
cancel. You can also Tab to an edge and use the arrow keys to move it. Hold
**Shift** for larger steps or press **Enter** to reset.

### Moving around large spaces

Arbor draws bubbles and ties in and near the visible area. A tie that crosses
the screen still works even if both ends are out of view. Search still finds
off-screen notes. Use **Fit** to see the whole layout or your focused group.

If movement gets choppy, Arbor temporarily drops bubble shadows and finishes
layout animations immediately. The normal appearance returns when movement stops.
Your layout, connections and saved notes stay the same.

### Search across spaces

Click the magnifying glass or press **Ctrl+K** (**⌘K** on Mac). Type part of
a title or note body. Search ignores capitalization and treats punctuation
literally. Matching bubbles stand out on the canvas as you type.

Results show the space name and list the current space first. Choose **This
space** to narrow the list. Use **↑** and **↓** to move through matches, then
**Enter** to open one, or click a result. **Esc** closes search. Opening a
result in another space saves your edits before switching. If another tab is
editing that space, you can read the result or take over editing.

Search runs locally. It skips Recently Deleted and saved versions. While
previewing a link, file or earlier version, you can search only that preview.

### Focus on connections

Open a note and click **Focus**. The default **Direct links** view emphasizes
its parents, children and opponents. The counter shows how many notes are in
focus out of the total in the space.

- Choose **Within 2 links** or a greater available distance to follow connections
  in either direction. Each branch or opposition counts as one step.
- Choose **Whole branch** to see all ancestors, all descendants and the open
  note's direct opponents. This leaves unrelated sibling branches outside the view.
- Check **Hide others** to hide the dimmed notes and ties. **Fit** frames the
  focused notes. Turning Focus on by itself leaves the canvas still.

Focus follows the note you open. Search temporarily reveals the whole space.
Click **Focus** again or close the note to exit. Focus also works in read-only
previews. It only changes your view, so shares still include the entire space.

### Collapse branches

Open a parent note and click **Collapse branches**, or right-click its bubble
and choose the same action. The count on the bubble shows how many notes are
hidden below it. Click the count or choose **Expand branches** to reopen it.
Inner branches remember their own collapsed state.

A shared note stays visible if another expanded path reaches it. A **+0** badge
means every child is still reachable elsewhere. Opposition ties do not count
as parent paths. Search can reveal a hidden note while you read it. Close the
note to return to the collapsed view.

Arbor saves collapsed branches with the space. Undo and Redo also work for
collapse and expand. Opening or closing branches in a read-only preview is
temporary. **Save a copy** keeps the original shared state.

### Advanced mode

**Advanced mode** in the spaces menu gates the less everyday features:
collapsing a note's branches, middle-drag cutting, Focus, Present, Space
statistics, Recently Deleted, downloading a password-protected backup, and
protecting a share with a password. It is off in a new browser profile and
on if your saved spaces predate the setting, so nothing you already use
disappears. Turning it off only hides those entry points: collapsed
branches render expanded but stay collapsed in your data, deleted items
stay in Recently Deleted, and protected links, files and backups still
open. Turn it back on and everything returns as it was. The choice is
saved in this browser.

### More features

- **Spaces** let you keep separate trees. Use the top bar to switch between them or
  rename the current space. On phones, tap the name to expand it across the bar.
  Edits save as you type. Tap **Done**, press Enter or tap empty canvas to bring
  back the toolbar. That first tap on the canvas won't create a note.
- **Folders** organize spaces in the spaces menu, marked with a small tree.
  **＋ New folder** creates an empty one; drag a space onto a folder to file it,
  or onto **Spaces** to unfile it. Click a folder to collapse or expand it
  (the count shows how many spaces it hides); right-click it (or long-press
  on touch) to rename or delete it (its spaces stay, just unfiled). A new space made while you are in a filed space
  joins the same folder. Folders travel in backup files.
- **Import documents** in the spaces menu turns a folder of documents (or
  several chosen files) into a new space named after the folder: one note per
  document, laid out in a grid. Arbor analyzes the text locally and, when it
  finds likely connections (a note mentioning another's title, or notes
  sharing distinctive keywords), asks whether to connect them; cancel imports
  them unconnected. No text leaves your browser, and opposition ties are
  never guessed. Very large imports (over 3,000 documents) connect each
  note to at most one parent, so they stay fast.
  Dropping a folder or document files onto Arbor does the same. Supported:
  `.docx`, `.odt`, `.gdoc`, `.md`, `.txt`, `.html` and `.rtf`. Text is read
  locally in your browser and reduced to plain text, keeping headings, list
  items and table rows as lines; images and other formatting are not imported.
  A `.gdoc` file is only a shortcut to Google Docs, so it becomes a note
  holding the link — export the document from Google Docs as `.docx` to import
  its text. Unsupported files in the folder are skipped and reported, and
  documents in subfolders get the subfolder name in their title.
- **Pin, color, describe:** right-click (or long-press) a bubble to pin it in place (Tidy
  arranges around it) or give it a color. Right-click a line to describe why
  the notes are connected or opposed; the description shows on hover and in
  exports. Pins, colors and descriptions travel in links, files and backups.
- **Present** in the spaces menu: a one-note-at-a-time walk through your
  notes (arrow keys).
- **Export as** in the spaces menu opens a second menu: Markdown (an outline with note text,
  tie descriptions and oppositions), SVG, or PNG (twice size, themed, with
  colors and pins).
- **Space statistics** in the spaces menu counts notes, branches, oppositions,
  depth and words, and gives the layout a tidiness score out of 100 (crossing
  lines and overlaps lower it; Tidy raises it).
- **Auto tidy:** a switch in the bottom bar, set separately for each space. While it's on, the
  space re-arranges itself after every change.
- **Notes with several parents** start between their parents. Tidy can adjust their positions
  to avoid overlaps and reduce crossings. Fully linked groups form shapes such as triangles or stars.
- **Dark mode:** follows your system setting until you click the sun/moon button.
- **Phones and tablets:** the note panel becomes a sheet at the bottom, and your device's own
  autocorrect works in notes.

### Sharing

Click **Share** in the top bar. By default, anyone with the link or file can read
and copy the entire space. You can’t revoke a snapshot after sending it.

- **Copy link:** the whole space is packed into the link itself, so it isn't stored on any
  server. Whoever opens it sees a read-only preview and can save their own copy.
- **Download file** saves the space as `<name>.arbor`, a compact binary file
  (about a quarter of the size of the old JSON format, which still opens).
  Drop it onto Arbor or use **Open a file** in the spaces menu. Files and
  backups over 8 MiB ask for confirmation.

#### Protect a link or file

1. Select **Protect with a password**. Enter and confirm a unique passphrase.
   A longer phrase of random words is a good choice.
2. Choose **Create protected share**, then **Copy link** or **Download file**.
   The file is named `Protected.arbor` to keep the space name private.
3. Send the password separately, ideally through a different channel. The
   recipient enters it to unlock a read-only preview. **Arbor can’t recover
   lost passwords.** If you still have the original, create a new share.

Encryption happens in the browser. Use the [HTTPS site](https://ivankaijuntse.github.io/arbor/)
in a modern browser. Anyone who obtains the snapshot can try guessing the password
offline. Protection applies only to the link or file you create. Earlier shares,
local spaces, **Save a copy** and all-space backups remain unencrypted.

#### What the recipient sees

Both options include your layout, collapsed branches, theme and **Auto tidy** setting.
**Recipients can expand collapsed branches and read every hidden note.**
**Save a copy** carries the shared layout and settings into the new space.
Changing the theme there leaves the recipient's other spaces alone.

Arbor compresses links in your browser. Their length still depends on how much you write.
Links support up to 8 MiB of expanded data, 5,000 notes and 20,000 connections.
Use **Download file** for larger spaces or when a messaging app cuts off a link.

### Your data

**Recently Deleted** — Open the spaces menu and choose **Recently Deleted**
to recover notes and whole spaces for 30 days. Notes deleted together return as
a group. Arbor reconnects them where possible, skipping missing notes and loops.
Restoring a whole space brings back its settings and version history.

Deleted items stay in this browser. They are excluded from shares and downloaded
backups. **Delete forever** removes an item from Recently Deleted immediately.
Existing backups and earlier versions can still contain those notes. If Arbor
cannot store a recovery copy, it cancels the deletion.

**Version history** — Open the spaces menu and choose **Version history**. Pick
**15 minutes** for the ten most recent checkpoints or **Daily** for up to seven
days with edits. Choose **Preview** to inspect a version, then **Restore copy** to
open it as a separate space. The current version stays intact.

Arbor records the previous contents just before a change, at most once per local
day for Daily and at least 15 minutes apart for recent versions. Leaving Arbor idle
uses no slots. History is local to this browser and is excluded from shares and
backup files. When you delete a space, its history moves to Recently Deleted with it.

**Changes not saved** — If a save fails, keep this tab open. Choose **Download backup**
to save a file containing your latest edits, then **Retry** when browser storage is
available again. The banner stays until your changes are saved locally. Downloading
a backup alone does not clear the warning.

Arbor asks the browser to warn you before closing or reloading with pending edits.
The browser controls the prompt and may skip it, especially on phones.

**Recovery** — Arbor keeps one readable copy of your saved spaces in this browser
when IndexedDB is available. If the main save becomes unreadable, Arbor pauses
editing and automatic backups. Download the unreadable data first if you want to
keep it. You can restore the local copy or import an Arbor backup or single space
file. Arbor asks before replacing the damaged save.

The recovery copy lives on this device and can be lost when site data is cleared.
Keep a separate file backup for important notes. The copy refreshes with successful
saves and does not provide a history of deleted notes or earlier edits.

**Working in several tabs** — Open a space in two tabs of the same browser profile.
The first tab edits it. The other shows live updates, including the text of an open
note. Click **Take over editing** there to save the changes in the first tab and
switch which tab can edit. Arbor waits for the new tab to confirm delivery before
it enables editing. If the switch times out, check the original tab and retry.
Each tab keeps its own view. Different spaces can be
edited at the same time. A shared link still opens as a separate read-only preview.

Use the hosted site or localhost in a browser with Web Locks for one-editor protection.
On older browsers without Web Locks, use a single tab. Refresh any tabs running older
versions of Arbor before working across tabs.

Notes are saved in your browser's local storage on this device. Anyone using your
browser profile can read them. Use a private backup folder. Backup files are readable
by anyone with access to them, including through a synced folder or the Arbor
folder in your Google Drive.

- Clearing your browser's site data deletes them.
- They don't sync between devices or browsers unless you turn on Google
  Drive backup below, which also syncs spaces, folders and deletions
  between devices signed in to the same Google account.
- **Automatic backup:** click **Back up** in the top bar and choose a destination. Both can run at once. When Arbor
  starts, a small card also offers to connect each destination that is not
  connected yet (including a paused one); **Not now** dismisses it and Arbor
  remembers that choice, and the card never blocks using the app.
  - **Computer folder** (Chrome or Edge on a computer): pick a folder. A folder
    inside OneDrive or Google Drive also syncs it to the cloud.
  - **Google Drive:** sign in to Google and Arbor saves every space to an
    **Arbor** folder in My Drive, no desktop app needed, and keeps your
    devices in sync. Arbor asks only for the `drive.file` permission, so
    it can see and change just the folder and files it creates, never the
    rest of your Drive. The sign-in token is kept in memory only and lasts
    about an hour; after that, or when you reopen Arbor, the top bar shows
    **Backup paused** until you reconnect from **Back up**. Stopping Drive
    backup leaves the files in Drive where they are. While connected,
    Arbor checks Drive every 30 seconds (and when you return to the tab)
    for changes from another device — edited, new or deleted spaces,
    folders, filing and space order. If Drive differs from this device,
    Arbor asks before overwriting anything: **Adopt cloud change**
    replaces matching spaces (the replaced version stays in version
    history), adds new spaces with their folders, moves spaces deleted
    on the other device to Recently Deleted, and keeps spaces that are
    only on this device; **Reverse it (keep local)** uploads this device
    over Drive and leaves Drive-only spaces in Drive as backup-only
    copies; **Cancel** changes nothing and pauses sync until you
    reconnect. Backup-only copies are never brought back or overwritten
    automatically — download the space's `.arbor` file from Drive and open
    it if you want one back. Deleting a space keeps its Drive file as a
    backup-only copy; restoring it from Recently Deleted makes it active
    again. Reconnecting with an unchanged Drive save does not ask again.
    If sign-in fails, Arbor names Google's error: `access_denied` means
    this Google account can't use Arbor yet (while the app is in Testing,
    the owner must add it as a test user or publish the app). If your
    Arbor folder isn't in the account you signed in with, Arbor asks
    before using or creating a different folder, so devices don't
    silently sync to separate accounts.
  Arbor saves every space to each destination a few seconds after each change,
  and the top bar quietly shows **✓ Backed up**, like Google Docs' save status.
  If a destination needs permission again, it shows **Backup paused** there;
  click it for the options.
- **Any browser:** **Download all spaces** under **Back up** saves one backup
  file. If no automatic backup is set up and you haven't backed up for a week,
  **Download backup** appears in the top bar.
- **Download protected backup** under **Back up** encrypts the all-space
  backup with a password (same encryption as protected shares). Opening it
  asks for the password, then for restore confirmation.
- **Restoring:** open a backup file and confirm the restore with **Open a file**, or drop it onto Arbor. Spaces that
  aren't already there are added back. To restore from Google Drive, download
  the space's `.arbor` file from the Arbor folder in Drive and open it the
  same way.

### Running it locally

Arbor is plain HTML, CSS and JavaScript files (`index.html`, `style.css`,
`js/*.js`) with no dependencies or build step. Keep the files together and
serve the folder — sharing links work best that way:

```sh
python -m http.server 8765
```

Then open http://localhost:8765/.

### Regression tests

Opening or updating a pull request runs **Chrome regression tests** on GitHub
(the exact status-check name). Open the check to see which scenarios passed
or failed. Before the browser suite it runs two policy checks: the
stale-snapshot guard and the integrator-policy check (non-Markdown changes
must update a context .md; very large diffs warn for a second review). The
check is advisory until the owner adds it as a required status check in the
`Protect published main` ruleset.

To run the same suite locally, install Node.js 24 with npm and Google Chrome.
From the repository root, run

```sh
npm --prefix tests ci --ignore-scripts
npm --prefix tests test
```

The first command installs Playwright Core for testing only. The suite starts
a temporary local server and uses isolated browser storage with disposable
notes. It checks editing, search, focus, branch collapse, layout, viewport rendering,
adaptive motion, panel resizing, saving, recovery,
tab handoff, ordinary and password-protected shares, version history, Recently
Deleted and both backup destinations (Google Drive is mocked, never real). Running Arbor itself still needs only a browser.

### Files

| File | What it is |
|---|---|
| `index.html` | Markup and script/style loading |
| `privacy.html` | Standalone privacy policy page (linked from the Controls panel) |
| `assets/` | Downloadable Arbor icon (`icon.svg`, `icon-512.png`, `icon-192.png`, `icon-180.png`) |
| `style.css` | All styles |
| `js/*.js` | The app, split by section and loaded in order (see NOTES.md) |
| [tests/](tests/) | Chrome regression tests and their dependencies |
| [regression.yml](.github/workflows/regression.yml) | Pull request checks |
| `NOTES.md` | Detailed notes for developers: code layout, data formats, past decisions |
| [AGENTS.md](AGENTS.md) | Shared editing, testing and delivery instructions for Codex and Claude Code |
| [CLAUDE.md](CLAUDE.md) | Claude Code entry point that imports the shared instructions |

Before contributing, read [NOTES.md](NOTES.md) for the code map and decisions.
Record each project action there and update any affected guides in the same PR.

Click a connection or opposition line to open its menu (describe or remove
it); right-clicking the line opens the same menu.

### Tutorial

The first time you open Arbor in a browser, a short animated showcase
demonstrates the everyday features in turn — creating and branching
notes, opposition, Tidy and Auto tidy, spaces and import, search,
export, sharing, and backup — one short caption per demo scene.
Advanced-mode features are not showcased. The demos are artwork inside the dialog; they never
touch your notes. Skip it, step through it with Back/Next, the arrow
keys or the progress dots, and it will not appear again on its own.
Open **Controls** (bottom left; it starts closed) and choose **Replay tutorial**
to replay it any time.

**GitHub repo link top-right (2026-12-23, board #360).** `#repoLink`
in `index.html` is a fixed top-right card link ("GitHub" + external
icon) to https://github.com/ivankaijuntse/arbor, `target="_blank"
rel="noopener"`. It shifts left of the docked note panel on desktop
(like `#viewbar`), yields its corner to `#pickBar` while picking and
hides while opposing, and on phones the topbar (including the rename
field) shrinks to leave the corner clear — at ≤480px there is no
room beside the topbar, so the link drops below it (still top-right)
and the topbar keeps its full width. Theme colours come from
the existing variables, so dark mode follows. No app behavior, data
or save change. Pinned by an appended regression test (href/target/
rel, top-right geometry, clear of topbar and docked panel, phone
width). Checked in headless Chromium at 1280×800 and 390×844/360×740,
light and dark, panel open and closed, no console errors; full
Chrome suite is CI (no Chrome in the builder workspace).
