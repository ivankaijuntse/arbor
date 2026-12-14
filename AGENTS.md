# Instructions for coding agents (ChatGPT Codex and others)

**Read [NOTES.md](NOTES.md) before changing anything.** It describes every feature, the code
layout, the data formats, past decisions and the owner's preferences. This file holds the rules
you need even if you read nothing else.

## The project in brief

Arbor is a philosophy notes app shaped like a tree: notes are bubbles on an SVG canvas, linked
to parent notes by plain lines. The whole app is **one file, `index.html`** (HTML + CSS +
vanilla JS, no dependencies, no build step, no package.json). It is served by **GitHub Pages
from the `main` branch**: whatever lands on `main` is live at
https://ivankaijuntse.github.io/arbor/ a minute later.

## Rules

- Keep it a single dependency-free `index.html`. Don't add frameworks, bundlers, npm packages
  or CDN scripts unless the owner asks for them.
- **Old data must keep working**: spaces saved in browsers (`localStorage['arbor.store.v1']`),
  share links (`#s=…`, link versions 1–3) and `.arbor.json` files (versions 1–2). If you change
  a format, bump its version and keep reading the old ones.
- Keep backups working: backup files (`arbor-backup` v1, see NOTES.md "Backup") must stay
  restorable, and the backup folder handle lives in IndexedDB (`arbor`/`kv`/`backupDir`).
- Don't reverse decisions recorded in NOTES.md without the owner asking. For example:
  - lines stay plain;
  - the dragged note becomes the child;
  - layout only changes on Tidy or Auto tidy;
  - duplicates keep no links;
  - autocorrect is the device's own.
- When a feature has a choice the owner didn't specify, ask: give 2–3 options and recommend
  one. Decide small technical matters yourself.
- Make every change undoable: call `checkpoint()` before changing a space and `commit()` after
  it.
- Never save while `preview` is true (a shared link being viewed). Hide editing controls in
  preview with the `edit-only` class.
- Match the existing style: 2-space indent, section banners, short comments explaining *why*.
  Colours are CSS variables, with dark mode under `:root[data-theme="dark"]`. Phone layout is
  in `@media (max-width: 760px)`.

## Checking a change

There is no test suite. Before finishing:

1. **Syntax check** both `<script>` blocks (Node and Python are in Codex's default image):

   ```sh
   python3 -c "import re;h=open('index.html',encoding='utf-8').read();[open(f'/tmp/arbor{i}.js','w',encoding='utf-8').write(s) for i,s in enumerate(re.findall(r'<script>(.*?)</script>',h,re.S))]" && for f in /tmp/arbor*.js; do node --check "$f" || exit 1; done && echo OK
   ```

2. **Run it**, if you can use a browser:
   - Start a server with `python3 -m http.server 8765` and open http://localhost:8765/.
   - Try the feature and check the console for errors.
   - Check dark mode, a narrow (phone) window, undo, and that a share link still opens.
3. In your summary, **say what you tested and what you couldn't**.
   - Something not checked in a real browser has to be named as such.

## Git and delivery

- Work on a branch and open a pull request. Merging into `main` publishes the site, so never
  push to `main` unless the owner says so.
- Keep each PR to one feature or fix. Describe the change in plain language: what the user
  sees, what was tested, and any limits.
- Update NOTES.md in the same PR when you add a feature, change a format, or make a decision
  the next person should know about.
- Commit only source files: no generated files, screenshots or scratch scripts.
