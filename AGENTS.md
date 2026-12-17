# Arbor project instructions

Codex and Claude Code share this file. Read [NOTES.md](NOTES.md) first for the code
map, data formats, decisions and recent work. [README.md](README.md) describes the
controls and workflows from the user's perspective.

## Scope

[Arbor](https://ivankaijuntse.github.io/arbor/) is a local-first philosophy notes app.
The application is plain files at the root of this repository: `index.html`
(markup), `style.css`, and `js/*.js` loaded in order by classic script tags.
Keep it dependency-free vanilla JavaScript with no build step. The JS files
share one top-level scope (the old single IIFE, split by section): names must
stay unique across files, load order in `index.html` matters, and top-level
code may only call functions defined in its own or an earlier file. See the
Code map in NOTES.md for which file holds what.
The [homepage](https://github.com/ivankaijuntse/ivankaijuntse.github.io) is a separate
repository. Its project card has a copy of Arbor's tree. Its own favicon is independent.

## Editing rules

- Preserve the decisions in NOTES.md. Resolve routine implementation details yourself.
  If an unresolved product choice materially affects the result, offer a recommendation
  and a few options.
- Use two-space indentation, the existing section banners, CSS variables and brief
  comments for non-obvious decisions. Check the dark theme and the 760px phone breakpoint.
- For edits to a space, guard read-only previews, call `checkpoint()` before mutation
  and `commit()` afterward. Group a gesture and any Auto tidy into one undo step.
  Hide editing controls with `.edit-only`. Never persist a preview as a local space.
- Branches form a directed acyclic graph. The dragged note becomes the child.
  Mutual opposition affects layout but never ancestry. Preserve stable Tidy ordering,
  link-free duplicates, device autocorrect and the stationary canvas when opening notes.
- Maintain compatibility with local storage, previous share links, space files and
  backups. See **Data shapes** and **Backup** in NOTES.md for the versions and keys.
  Version new formats and retain the old readers, emitting the oldest version that
  fits. Protect the IndexedDB backup handle.
- Before implementing a requested change, check current `main` (code, NOTES.md,
  README, tests) to confirm it does not already exist or partially exist. Relayed
  reviews go stale fast in this repo.

## Verification

Run the Chrome regression suite with the [README commands](README.md#regression-tests).
Use disposable data for new tests in `tests/arbor.test.cjs`. Keep test dependencies
under `tests/` and out of the app. The GitHub Actions check is advisory. Inspect
the results for the latest PR commit and investigate failures before merging.

There are no inline scripts or style blocks; the Content Security Policy near
the top of `index.html` allows only same-origin scripts and styles. Follow
**Script policy** in [NOTES.md](NOTES.md), preserve the restrictive policy,
and check the browser console on load.

From the repository root, parse every app script with Node without running it.

```sh
for f in js/*.js; do node --check "$f" || exit 1; done; echo 'All scripts parsed'
```

Serve the folder as described in the README. Use an isolated browser profile with
disposable notes and backup folders. Exercise the changed behavior and check the console,
dark mode, a phone width, undo/redo and opening a share link as a read-only preview.
For layout changes, repeat Tidy and toggle Auto tidy. For persistence changes, round-trip
current data and load older examples. Report any missing coverage.

## After each action

The owner wants Markdown kept current after every project action, including fixes,
reverts, documentation edits and investigations that lead to a decision. This is a
standing rule (confirmed 2026-12-16): **whenever you make a change, add context to
these files for other agents in the same PR** — not just a Recent work entry, but
the reference sections (Features, Code map, Data shapes, Gotchas, Known limits)
so the next agent can use the feature without reading the diff. A change whose
context is only in the commit message or PR description is unfinished.

1. Update [NOTES.md](NOTES.md) as you go. Under **Recent work**, add a dated entry for
   the action, the affected files, why it matters and how you checked it. Mark unfinished
   checks or follow-ups explicitly. Fill in results on the same entry as work progresses.
2. Correct the relevant reference sections too. Update [README.md](README.md) for changes
   to usage or setup, and this file for changes to the workflow or project constraints.
   Keep [CLAUDE.md](CLAUDE.md) importing this file so both assistants follow the same rules.
3. Include the updates in the same pull request as the work. For a change spanning both
   Arbor and the homepage, update each repository's own notes. Keep private data,
   credentials and full shared-space links out of these public files.

## Delivery

- GitHub requires a pull request for `main` with zero required approvals. Force pushes
  and deletion are blocked. Use GitHub's PR merge operation and verify the result.

- Start from current `main`, preserve unrelated work, and keep the branch and pull
  request focused. Exclude local profiles, screenshots and scratch scripts.
- The owner has requested automatic merging of completed work. Unless the current
  request says otherwise, open a PR, check the diff and required checks, then merge
  when clean. Respect branch protections. Leave blocked work open and explain why.
- Merging publishes through GitHub Pages. Check the deployment for the merged commit
  and verify the affected live URLs with a fresh query string. Report the PR, tests,
  skipped checks and any remaining issues. If the browser shows cached assets, try Ctrl+F5.
