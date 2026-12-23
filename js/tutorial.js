// Interactive feature-showcase tutorial, replayable from the spaces menu.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* Shown once, only to a browser with no saved Arbor store yet (a new
   login): returning users, shared-link previews and recovery never see
   it unprompted. Dismissing it (Skip, Done, Esc, backdrop) records
   TUTORIAL_KEY so it stays dismissed; the spaces menu replays it.
   Each step is a short caption over an animated demo scene drawn
   inside the dialog — sandbox artwork only. It creates no demo
   notes and touches no user notes or store data, so there is
   nothing to clean up on finish or skip. */
const TUTORIAL_KEY = 'arbor.tutorial.v1';
const TUTORIAL_STEPS = [
  { feature: 'create', title: 'Notes are bubbles', demo: 'create', cue: 'Click empty canvas',
    text: 'Click empty canvas to add a note bubble. Click a bubble to write in the panel. Drag to pan, scroll to zoom.' },
  { feature: 'branch-connect', title: 'Branch and connect', demo: 'branch', cue: '＋ Branch · right-drag',
    text: 'Use ＋ Branch, or right-drag one bubble onto another. Repeat to give a note several parents.' },
  { feature: 'oppose', title: 'Show opposition', demo: 'oppose', cue: 'Ctrl + right-drag',
    text: 'Ctrl + right-drag draws a dashed red opposition tie. Click any line to describe or remove it.' },
  { feature: 'collapse-focus', title: 'Collapse and focus', demo: 'collapse', cue: 'Collapse · Focus',
    text: 'In Advanced mode (spaces menu), collapse hides branches behind a count and Focus spotlights connections.' },
  { feature: 'tidy', title: 'Tidy, automatically', demo: 'tidy', cue: 'Tidy · Auto tidy switch',
    text: 'Tidy arranges branches neatly. Turn on Auto tidy and the layout settles after every change.' },
  { feature: 'spaces-import', title: 'Spaces and import', demo: 'spaces', cue: 'Spaces menu',
    text: 'Spaces keep separate trees, filed in folders. Import documents to turn files into notes.' },
  { feature: 'search', title: 'Search everything', demo: 'search', cue: 'Ctrl+K',
    text: 'Press Ctrl+K to search titles and text across every space, then jump straight to a match.' },
  { feature: 'present-export', title: 'Present and export', demo: 'present', cue: 'Present · Export as',
    text: 'In Advanced mode, Present walks notes one by one and statistics score tidiness. Export as Markdown, SVG or PNG.' },
  { feature: 'share', title: 'Share a space', demo: 'share', cue: 'Share, top bar',
    text: 'Share packs a space into a link or file — password protection in Advanced mode, never server-stored.' },
  { feature: 'backup', title: 'Your data stays yours', demo: 'backup', cue: 'Back up · History',
    text: 'Notes save in this browser. Back up to a folder or Google Drive; restore from history or Recently Deleted (Advanced mode).' },
];
let tutorialStep = 0;

/* Animated sandbox scenes (static markup, no user data). Bubbles are
   ellipses + labels like the real canvas; CSS animates pop/draw/pulse. */
function demoBubble(x, y, label, cls) {
  return '<g class="demo-bubble ' + (cls || '') + '"><ellipse cx="' + x + '" cy="' + y +
    '" rx="46" ry="20"/><text x="' + x + '" y="' + y + '">' + label + '</text></g>';
}
function demoLine(x1, y1, x2, y2, cls) {
  return '<line class="demo-line ' + (cls || '') + '" x1="' + x1 + '" y1="' + y1 +
    '" x2="' + x2 + '" y2="' + y2 + '"/>';
}
const TUTORIAL_DEMOS = {
  create: '<circle class="demo-ring" cx="150" cy="70" r="14"/>' +
    demoBubble(150, 70, 'New note', 'demo-pop demo-root') +
    '<g class="demo-panel"><rect x="250" y="34" width="130" height="82" rx="8"/>' +
    '<line x1="264" y1="56" x2="350" y2="56"/><line x1="264" y1="76" x2="366" y2="76"/>' +
    '<line x1="264" y1="94" x2="330" y2="94"/></g>',
  branch: demoLine(210, 52, 120, 108, 'demo-draw') + demoLine(210, 52, 300, 108, 'demo-draw') +
    demoLine(120, 108, 300, 108, 'demo-draw demo-second') +
    demoBubble(210, 44, 'Plan', 'demo-root') + demoBubble(120, 116, 'Ideas', 'demo-pop') +
    demoBubble(300, 116, 'Shared', 'demo-pop'),
  oppose: demoLine(130, 75, 290, 75, 'demo-opposition demo-draw') +
    demoBubble(118, 75, 'For yield', 'demo-root') + demoBubble(302, 75, 'For wildlife', 'demo-pop'),
  collapse: demoLine(170, 60, 300, 38, 'demo-faded') + demoLine(170, 75, 300, 112, 'demo-faded') +
    '<circle class="demo-focus" cx="150" cy="68" r="58"/>' + demoBubble(150, 68, 'Garden', 'demo-root') +
    '<g class="demo-badge"><circle cx="192" cy="50" r="13"/><text x="192" y="50">+3</text></g>' +
    demoBubble(330, 38, 'Beds', 'demo-faded') + demoBubble(330, 112, 'Water', 'demo-faded'),
  tidy: demoLine(210, 40, 130, 108, 'demo-draw') + demoLine(210, 40, 290, 108, 'demo-draw') +
    demoBubble(210, 36, 'Plan', 'demo-root') +
    demoBubble(130, 116, 'Beds', 'demo-tidy-a') + demoBubble(290, 116, 'Water', 'demo-tidy-b'),
  spaces: '<g class="demo-card demo-pop"><rect x="52" y="38" width="96" height="76" rx="8"/><text x="100" y="70">Work</text></g>' +
    '<g class="demo-card demo-pop"><rect x="162" y="38" width="96" height="76" rx="8"/><text x="210" y="70">Garden</text></g>' +
    '<g class="demo-card demo-pop"><rect x="272" y="38" width="96" height="76" rx="8"/><text x="320" y="70">Import</text></g>',
  search: demoBubble(120, 52, 'Tomatoes', 'demo-faded') + demoBubble(300, 52, 'Watering', 'demo-match') +
    demoBubble(210, 116, 'Compost', 'demo-faded') +
    '<g class="demo-search"><circle cx="338" cy="44" r="17"/><line x1="350" y1="57" x2="366" y2="74"/></g>',
  present: demoBubble(210, 62, 'Planting plan', 'demo-root demo-pop') +
    '<text class="demo-arrow" x="92" y="68">←</text><text class="demo-arrow" x="318" y="68">→</text>' +
    '<g class="demo-chips"><text x="150" y="126">.md</text><text x="210" y="126">.svg</text><text x="270" y="126">.png</text></g>',
  share: demoBubble(120, 75, 'My space', 'demo-root') + demoLine(168, 75, 252, 75, 'demo-draw') +
    '<g class="demo-lock"><rect x="268" y="62" width="44" height="36" rx="6"/>' +
    '<path d="M278 62v-8a12 12 0 0 1 24 0v8"/><circle cx="290" cy="80" r="4"/></g>' +
    '<text class="demo-link" x="210" y="122">arbor link</text>',
  backup: demoBubble(120, 75, 'My notes', 'demo-root') + demoLine(168, 75, 248, 75, 'demo-draw') +
    '<g class="demo-cloud"><path d="M262 92a18 18 0 0 1 2-36 24 24 0 0 1 44-6 17 17 0 0 1 6 42z"/>' +
    '<path class="demo-check" d="M282 72l8 8 14-16"/></g>',
};

function tutorialSeen() {
  try { return localStorage.getItem(TUTORIAL_KEY) !== null; }
  catch { return true; }   // storage unavailable: never nag on every load
}
function markTutorialSeen() {
  try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch { /* replay still works */ }
}
function renderTutorial() {
  const step = TUTORIAL_STEPS[tutorialStep];
  $('#tutorialCount').textContent = 'Tutorial · ' + (tutorialStep + 1) + ' of ' + TUTORIAL_STEPS.length;
  $('#tutorialTitle').textContent = step.title;
  $('#tutorialText').textContent = step.text;
  $('#tutorialCue').textContent = step.cue;
  $('#tutorialStage').innerHTML =
    '<svg viewBox="0 0 420 150" aria-hidden="true" focusable="false">' + TUTORIAL_DEMOS[step.demo] + '</svg>';
  $('#tutorialStage').dataset.feature = step.feature;
  $('#tutorialDots').innerHTML = TUTORIAL_STEPS.map((s, i) =>
    '<button type="button" class="tutorial-dot' + (i === tutorialStep ? ' current' : '') +
    '" data-step="' + i + '" aria-label="Go to step ' + (i + 1) + ': ' + s.title + '"' +
    (i === tutorialStep ? ' aria-current="step"' : '') + '></button>').join('');
  $('#tutorialProgress').style.width = ((tutorialStep + 1) / TUTORIAL_STEPS.length * 100) + '%';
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
$('#tutorialDots').onclick = e => {
  const dot = e.target.closest('[data-step]');
  if (dot) { tutorialStep = Number(dot.dataset.step); renderTutorial(); }
};
$('#tutorialDialog').addEventListener('close', markTutorialSeen);   // Esc and backdrop too
$('#tutorialDialog').addEventListener('click', e => {
  if (e.target === e.currentTarget) closeTutorial();
});
$('#tutorialDialog').addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') { e.preventDefault(); $('#tutorialNext').click(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); $('#tutorialBack').click(); }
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
