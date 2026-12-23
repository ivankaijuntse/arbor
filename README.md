# Arbor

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

## Getting started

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

### Move a shared branch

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

### Show opposition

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

### Cut connections

Hold down the **middle mouse button** (usually the scroll wheel) and drag across one or
more branch lines or opposition ties. Crossed lines turn dotted red. Release to cut them
without deleting the notes. Press **Esc** before releasing to cancel, or **Ctrl+Z** after
releasing to undo the whole stroke.

**Or start from an example** opens an example space you can explore or
delete. Reliabilism and Virtue epistemology oppose each other in it, and the Safety
condition stems from both.

## Controls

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

## Resizing the note panel

Arbor remembers the docked width, floating width and height, and phone sheet
height separately in this browser. Resizing leaves your notes in place. If the
window gets smaller, Arbor fits the panel to the available space and restores
your preferred size when there’s room. Changes in shared previews are temporary.

Double-click an edge to reset the current mode. Press **Esc** during a drag to
cancel. You can also Tab to an edge and use the arrow keys to move it. Hold
**Shift** for larger steps or press **Enter** to reset.

## Moving around large spaces

Arbor draws bubbles and ties in and near the visible area. A tie that crosses
the screen still works even if both ends are out of view. Search still finds
off-screen notes. Use **Fit** to see the whole layout or your focused group.

If movement gets choppy, Arbor temporarily drops bubble shadows and finishes
layout animations immediately. The normal appearance returns when movement stops.
Your layout, connections and saved notes stay the same.

## Search across spaces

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

## Focus on connections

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

## Collapse branches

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

## Advanced mode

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

## More features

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

## Sharing

Click **Share** in the top bar. By default, anyone with the link or file can read
and copy the entire space. You can’t revoke a snapshot after sending it.

- **Copy link:** the whole space is packed into the link itself, so it isn't stored on any
  server. Whoever opens it sees a read-only preview and can save their own copy.
- **Download file** saves the space as `<name>.arbor`, a compact binary file
  (about a quarter of the size of the old JSON format, which still opens).
  Drop it onto Arbor or use **Open a file** in the spaces menu. Files and
  backups over 8 MiB ask for confirmation.

### Protect a link or file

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

### What the recipient sees

Both options include your layout, collapsed branches, theme and **Auto tidy** setting.
**Recipients can expand collapsed branches and read every hidden note.**
**Save a copy** carries the shared layout and settings into the new space.
Changing the theme there leaves the recipient's other spaces alone.

Arbor compresses links in your browser. Their length still depends on how much you write.
Links support up to 8 MiB of expanded data, 5,000 notes and 20,000 connections.
Use **Download file** for larger spaces or when a messaging app cuts off a link.

## Your data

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

## Running it locally

Arbor is plain HTML, CSS and JavaScript files (`index.html`, `style.css`,
`js/*.js`) with no dependencies or build step. Keep the files together and
serve the folder — sharing links work best that way:

```sh
python -m http.server 8765
```

Then open http://localhost:8765/.

## Regression tests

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

## Files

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

## Tutorial

The first time you open Arbor in a browser, a short animated showcase
demonstrates the everyday features in turn — creating and branching
notes, opposition, Tidy and Auto tidy, spaces and import, search,
export, sharing, and backup — one short caption per demo scene.
Advanced-mode features are not showcased. The demos are artwork inside the dialog; they never
touch your notes. Skip it, step through it with Back/Next, the arrow
keys or the progress dots, and it will not appear again on its own.
Open **Controls** (bottom left; it starts closed) and choose **Replay tutorial**
to replay it any time.
