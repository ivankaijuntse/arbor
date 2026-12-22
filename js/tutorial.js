// First-visit walkthrough tutorial, replayable from the spaces menu.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* Shown once, only to a browser with no saved Arbor store yet (a new
   login): returning users, shared-link previews and recovery never see
   it unprompted. Dismissing it (Skip, Done, Esc, backdrop) records
   TUTORIAL_KEY so it stays dismissed; the spaces menu replays it.
   It touches no notes and no store data. */
const TUTORIAL_KEY = 'arbor.tutorial.v1';
const TUTORIAL_STEPS = [
  ['Welcome to Arbor',
   'Arbor visualizes your notes and how they connect: each note is a bubble (a node) on an open canvas that shows only its title, and lines link related notes so you can see the structure. Click empty space to add a note, click a bubble to read and write its text in the panel, or start from the example space. Drag empty space to pan, scroll to zoom, and use Fit to see everything.'],
  ['Branch and connect',
   'Open a note and choose \uFF0B Branch to grow a new note from it. To connect notes you already have, right-drag (or Alt+drag) one bubble onto another \u2014 the dragged note becomes a branch of the other, and doing it again gives it several parents. Middle-drag across lines to cut them, and right-click (long-press on touch) a bubble or line for more actions.'],
  ['Oppose, collapse, focus',
   'Ctrl + right-drag between bubbles (or Oppose\u2026 in a note) draws a dashed red opposition tie. Collapse hides a note\u2019s branches behind a count you can click to expand. Focus emphasizes a note and its connections. Right-click a bubble to pin it in place or give it a color, and right-click a line to describe why the notes are connected or opposed.'],
  ['Tidy and arrange',
   'Tidy (in the panel, the right-click menu, or T) arranges branches and opposing notes and separates overlapping roots. The Auto tidy switch in the bottom bar re-tidies after every change; unconnected notes stay where you put them. Drag a bubble to move it with its branches (Shift moves just the bubble), Shift+drag to select several, Ctrl+C / Ctrl+V to copy and paste, and Ctrl+Z to undo.'],
  ['Spaces, search, import',
   'Spaces keep separate trees: switch, rename, create and file them into folders from the menu by the space name. Search (magnifying glass or Ctrl+K) finds titles and text across spaces. Import documents in that menu turns a folder of documents into a new space, one note per document, analyzed locally in your browser.'],
  ['Present and export',
   'Present, in the spaces menu, walks through your notes one at a time with the arrow keys. Export as saves the space as a Markdown outline, an SVG, or a PNG. Space statistics counts notes, branches, oppositions, depth and words, with a tidiness score.'],
  ['Share a space',
   'Share, in the top bar, packs the whole space into a link or a file \u2014 nothing is stored on a server. Whoever opens it sees a read-only preview and can save their own copy. You can protect a link or file with a password; send the password separately, because Arbor can\u2019t recover it.'],
  ['Your data stays yours',
   'Notes save in this browser as you type; there is no account. Back up (top bar or spaces menu) can keep a copy in a computer folder or Google Drive, download all spaces as one file, or download a password-protected backup. Recently Deleted recovers notes and spaces for 30 days, and Version history can restore an earlier copy. Replay this tutorial any time from the spaces menu, and see the Controls card for every shortcut.'],
];
let tutorialStep = 0;

function tutorialSeen() {
  try { return localStorage.getItem(TUTORIAL_KEY) !== null; }
  catch { return true; }   // storage unavailable: never nag on every load
}
function markTutorialSeen() {
  try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* replay still works */ }
}
function renderTutorial() {
  const [title, text] = TUTORIAL_STEPS[tutorialStep];
  $('#tutorialCount').textContent = 'Tutorial \u00B7 ' + (tutorialStep + 1) + ' of ' + TUTORIAL_STEPS.length;
  $('#tutorialTitle').textContent = title;
  $('#tutorialText').textContent = text;
  $('#tutorialBack').disabled = tutorialStep === 0;
  $('#tutorialSkip').hidden = tutorialStep === TUTORIAL_STEPS.length - 1;
  $('#tutorialNext').textContent = tutorialStep === TUTORIAL_STEPS.length - 1 ? 'Done' : 'Next';
}
function openTutorial() {
  tutorialStep = 0;
  renderTutorial();
  const dialog = $('#tutorialDialog');
  if (!dialog.open) dialog.showModal();
  $('#tutorialNext').focus();
}
function closeTutorial() {
  markTutorialSeen();
  $('#tutorialDialog').close();
}
$('#tutorialNext').onclick = () => {
  if (tutorialStep === TUTORIAL_STEPS.length - 1) closeTutorial();
  else { tutorialStep++; renderTutorial(); }
};
$('#tutorialBack').onclick = () => { if (tutorialStep > 0) { tutorialStep--; renderTutorial(); } };
$('#tutorialSkip').onclick = closeTutorial;
$('#tutorialDialog').addEventListener('close', markTutorialSeen);   // Esc and backdrop too
$('#tutorialDialog').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeTutorial();
});
$('#tutorialDialog').addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') $('#tutorialNext').click();
  else if (e.key === 'ArrowLeft') $('#tutorialBack').click();
});

/* Auto-show only on a genuine first visit: no tutorial record and no
   saved store when the page loaded (hasSaved, set by loadStore). A
   returning browser is marked seen instead of being interrupted; a
   shared link or recovery is left alone so neither is covered. Wait
   for boot to finish (it inerts the body) before opening. */
if (!tutorialSeen()) {
  if (hasSaved) markTutorialSeen();
  else if (!recovery && !location.hash.startsWith(SpaceCodec.LINK_PREFIX)) {
    const waitForBoot = setInterval(() => {
      if (starting || document.body.inert) return;
      clearInterval(waitForBoot);
      if (!recovery && !preview) openTutorial();
    }, 100);
  }
}
