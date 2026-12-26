# Arbor

<img src="assets/icon-180.png" width="72" height="72" alt="Arbor icon: a tree with roots and branches">

**Visualize your notes and how they connect.**

Arbor is a local-first notes app that puts your notes on an open canvas
instead of in a list. Each note is a bubble; lines link related notes, so
the structure of a project, a plan, or anything else you are working on
is visible at a glance. A note can branch from another note, and one note
can stem from several parents at once. The canvas shows only titles —
click a bubble to read and write its text.

**[Open Arbor in your browser](https://ivankaijuntse.github.io/arbor/)** —
no account, no sign-up, nothing to install. A short animated tutorial
runs the first time you open it, and **Or start from an example** opens a
ready-made space you can explore or delete.

## Why Arbor

Most notes tools show you one note at a time and hide how notes relate.
Arbor is for the opposite moment: when you want to see the shape of what
you are thinking about — what branches from what, what opposes what, and
where the gaps are — and rearrange it by dragging bubbles around.

## Getting started

1. Click empty space to make a note and give it a title.
2. Click a note, then **＋ Branch** to grow a new note from it.
3. To connect notes you already have, **right-drag** one note onto
   another. The note you drag becomes a branch of the one you drop it
   on; do it again onto a different note to give it a second parent.
4. Press **Tidy** to arrange a note's branches and opposing notes, or
   turn on **Auto tidy** to keep the whole space arranged after every
   change. Notes otherwise stay where you put them.

Hold **Ctrl** and **right-drag** between two bubbles to draw a dashed
red opposition tie between notes that disagree. Right-click (or
long-press) a bubble or a line for more actions: pin, color, describe a
connection, unlink, delete, and more.

## Features

- **Canvas notes** — branch notes from each other, give a note several
  parents, collapse branches, pin notes in place, color them, and
  describe why two notes are connected or opposed.
- **Tidy and Auto tidy** — automatic layout that arranges branches and
  opposition ties and works to reduce crossing lines; Auto tidy
  re-arranges the space after every change.
- **Spaces and folders** — keep separate trees for separate topics,
  organize them into folders, and search across all of them with
  **Ctrl+K** (⌘K on Mac).
- **Focus and Present** — emphasize one note's neighborhood at a chosen
  distance, or walk through a space one note at a time.
- **Import documents** — turn a folder of documents (`.docx`, `.odt`,
  `.md`, `.txt`, `.html`, `.rtf`, and more) into a space of notes, with
  optional suggested connections analyzed locally in your browser.
- **Share and export** — send a whole space as a link (packed into the
  link itself, stored on no server) or as a compact `.arbor` file,
  optionally password-protected; export as Markdown, SVG, or PNG.
- **Your data stays yours** — notes are saved in your browser on your
  device (in IndexedDB, so large spaces are not capped by the much
  smaller localStorage limit). Optional automatic backup to a folder on your computer or to
  your own Google Drive (which also syncs between your devices),
  version history, and a Recently Deleted bin that keeps deleted notes
  and spaces recoverable for 30 days.
- **Everyday comforts** — dark mode, undo/redo, copy/paste, a resizable
  note panel, and a phone/tablet layout with a bottom sheet.

Some less everyday features (collapsing branches, Focus, Present,
statistics — including a browser-storage usage meter that warns past
70% of the browser quota — Recently Deleted, password protection) sit
behind **Advanced mode** in the spaces menu.

See the [privacy policy](privacy.html) for exactly what Arbor accesses,
where it is stored, and how to delete it or revoke Google access. The
full user guide — every control, sharing and backup detail, and data
behavior — is kept in [NOTES-archive.md](NOTES-archive.md).

## Status

Arbor is a personal project under active development and is live on
GitHub Pages. It works entirely in a modern browser; Google Drive
backup is the only feature that talks to a server, and only when you
turn it on.

## Tech

Plain HTML, CSS, and vanilla JavaScript (`index.html`, `style.css`,
`js/*.js`) with no dependencies and no build step, hosted on GitHub
Pages.

## Running it locally

Keep the files together and serve the folder — sharing links work best
that way:

```sh
python -m http.server 8765
```

Then open http://localhost:8765/.

## Regression tests

Opening or updating a pull request runs the **Chrome regression tests**
check on GitHub. To run the same suite locally, install Node.js 24 with
npm and Google Chrome, then from the repository root:

```sh
npm --prefix tests ci --ignore-scripts
npm --prefix tests test
```

Running Arbor itself still needs only a browser. Test details and the
policy checks that run before the suite are documented in
[NOTES.md](NOTES.md).

## Documentation

- [NOTES.md](NOTES.md) — code map, data formats, past decisions and
  recent work.
- [NOTES-archive.md](NOTES-archive.md) — the detailed user guide and
  archived recent work.
- [AGENTS.md](AGENTS.md) — shared editing, testing, and delivery
  instructions for AI coding assistants working on Arbor.

## License

Arbor is licensed under the [Apache License 2.0](LICENSE).
