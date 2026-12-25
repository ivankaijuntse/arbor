# Arbor project instructions

Codex, Claude Code and Muse (possibly several Muse accounts) share this file. Read [NOTES.md](NOTES.md) first for the code
map, data formats, decisions and recent work. [README.md](README.md) describes the
controls and workflows from the user's perspective.

For coding work, follow [PONYTAIL.md](PONYTAIL.md) (lazy senior dev mode,
default level full): the smallest complete change, deletion over addition,
no unrequested features or dependencies. It sits under this file and
NOTES.md — laziness never cuts compatibility, tests, context updates or
delivery checks.

## Scope

[Arbor](https://ivankaijuntse.github.io/arbor/) is a local-first notes app for visualizing notes and how they connect (notes as nodes, links and branches between them, structure at a glance).
The application is plain files at the root of this repository: `index.html`
(markup), `style.css`, and `js/*.js` loaded in order by classic script tags.
Keep it dependency-free vanilla JavaScript with no build step. The JS files
share one top-level scope (the old single IIFE, split by section): names must
stay unique across files, load order in `index.html` matters, and top-level
code may only call functions defined in its own or an earlier file. See the
Code map in NOTES.md for which file holds what.
The [homepage](https://github.com/ivankaijuntse/ivankaijuntse.github.io) is a separate
repository. Its project card has a copy of Arbor's tree. Its own favicon is independent.

## Working across agents and accounts

The owner works with several agents, and may use more than one Muse account.
Each Muse account has its own memory, workspace files and service
connections; none of that is shared between accounts. **This repository is
the shared source of truth.** Anything another agent needs must be written
here (this file, NOTES.md, README.md), not left in one account's memory or
local workspace.

- Cold start: read this file, then NOTES.md (Recent work first, then the
  reference sections), then check current `main`, open pull requests and
  recent merges before starting. Relayed reviews and lists go stale fast;
  verify each item against current code before implementing it.
- Coordinate through branches and pull requests. Start from current `main`,
  keep branches focused, and check for another agent's open PR touching the
  same files before editing them. If `main` moved under you, re-check your
  change against the new code rather than forcing the old diff through.
  Never push a whole local tree snapshot: stale files in it silently revert
  merged work (#52 over #51, #61 over #60). The stale-snapshot guard
  (`tests/stale-snapshot-guard.cjs`, run by CI) fails PRs whose touched
  files match older versions on `main` or that diverged behind `main`
  into files `main` changed; a red guard means rebase and inspect the
  diff, not bypass — the `[stale-snapshot-ok]` commit-message marker is
  only for PRs whose point is an intentional restore/revert. Before
  merging any PR, read its diff for files outside the task scope.
- GitHub access is per account: each Muse account must connect GitHub and
  select this repository (and the homepage repository, if working there)
  itself. Verify the connected account and repository access before
  promising to push; a 403 usually means the repository was not selected
  for that account's connection. Runtime approval cards are also per
  account and outside the agent's control.
- The owner communicates tersely and expects execution, not discussion:
  short directives and lists are work orders. Do not ask for permission in
  chat for work already authorized ("dont ask for permission anymore",
  2026-12-16), including auto-merging clean PRs. Ask only for a genuinely
  consequential choice or something only the owner can do (granting
  repository access, buying a domain, approving a risky refactor they have
  not called). Report after the work: what shipped with PR links, test
  counts, live verification, and what was already done or deliberately
  skipped and why. State what was checked and what remains open; do not
  claim completion beyond the verification actually done.
- Design taste: minimal, direct manipulation (drag to file/unfile rather
  than menu items for it), no redundant lines in a dropdown, no ellipses
  on toolbar/menu labels, thematic icons over generic ones. The owner will
  cut a feature outright rather than keep polishing it; remove cleanly when
  told, without defending it.
- After a substantial batch of features or fixes, audit your own shipped
  work for regressions before declaring it done; a green suite has missed
  real bugs here before.
- Deferred pending the owner's call — do not start unprompted:
  password-encrypted local spaces, a background Tidy worker, a
  separate hostname/custom domain. (IndexedDB as primary storage was
  on this list until the owner dispatched it on 2026-12-25, board
  #612; see NOTES.md.) Touch
  (long-press) drag for filing spaces was offered and not requested.
- Homepage: `ivankaijuntse/ivankaijuntse.github.io` is a separate
  repository with its own AGENTS.md/NOTES.md; read those before working
  there. Homepage improvements (monogram favicon, intro, Arbor preview
  screenshot, social previews, skip link/focus styles, link-check workflow,
  custom 404, writing section) were prepared in one Muse account's
  workspace as a patch but not pushed, because that account's GitHub
  connection lacked access to the homepage repository. Another account
  will not have that patch: check whether the changes have landed, and if
  not, ask the owner whether to recreate them or grant access rather than
  silently redoing or assuming them.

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
under `tests/` and out of the app. The GitHub Actions check is named
**Chrome regression tests** (job name in `.github/workflows/regression.yml`;
that exact name is the status-check context). It runs the stale-snapshot
guard, the integrator-policy check (`tests/integrator-policy.cjs`: a PR
changing non-Markdown files must also update a context .md, `[context-ok]`
commit marker or dependabot exempt; >300 changed lines warns tier B for a
second review), then the suite. As of 2026-12-18 the `Protect published
main` ruleset does **not** require this check (it only requires a PR, blocks
deletion and force pushes), so the check is advisory until the owner adds
`Chrome regression tests` as a required status check in the ruleset —
agents must not merge past a red check in the meantime. Inspect the results
for the latest PR commit and investigate failures before merging.

There are no inline scripts or style blocks; the Content Security Policy near
the top of `index.html` allows same-origin scripts and styles, plus the
Google Identity Services script, frame and connections and the Google Drive
API connection that direct Google Drive backup needs. That script loads only
when the user chooses Google Drive backup; Arbor otherwise uploads nothing.
Follow **Script policy** in [NOTES.md](NOTES.md), preserve the restrictive
policy, and check the browser console on load.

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
