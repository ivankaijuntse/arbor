# Arbor notes archive

Older material moved out of [NOTES.md](NOTES.md) on 2026-12-25 (board
#571, from the #538 codebase review item 5) so the file every PR touches
stays small. [NOTES.md](NOTES.md) is the current reference: Recent work
from 2026-12-18 on, Features, Code map, Decisions, Known limits and
Practical checks. This file is history and the detailed user guide;
entries below are preserved verbatim from NOTES.md, so file names,
line references and "current" claims in them describe the time they
were written, not necessarily today. When Recent work in NOTES.md
grows again, move its oldest entries here the same way.

## Recent work archive (2026-12-14 to 2026-12-17)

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
