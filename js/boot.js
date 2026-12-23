// Theme, toast, boot.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Theme ----------
   Local spaces share the system or chosen default. Imported spaces keep
   their own choice. A preview never changes saved preferences. */
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const { theme } = shareSettings(space);
  document.documentElement.dataset.theme = theme;
  const label = 'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' mode';
  $('#themeBtn').title = label;
  $('#themeBtn').setAttribute('aria-label', label);
  if (typeof space !== 'undefined' && space) syncDom();
}
systemDark.addEventListener('change', applyTheme);
$('#themeBtn').onclick = () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  if (preview) space.settings = { ...shareSettings(space), theme };
  else if (store.spaceThemes[space.id]) store.spaceThemes[space.id] = theme;
  else store.theme = theme;
  applyTheme();
  if (!preview) { saveNow(); scheduleBackup(); }
};

$('#helpClose').onclick = () => setHelp(true);
$('#helpToggle').onclick = () => setHelp(false);
$('#tutorialBtn').onclick = openTutorial;

let toastTimer;
function toast(msg, action) {   // action: { label, run } adds a button and keeps the message up longer
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('has-action', !!action);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show'); action.run(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 12000 : 3200);
}

/* ---------- Boot ---------- */
async function boot() {
  document.body.inert = true;
  applyTheme();
  if (!recovery) {
    let text;
    try {
      if (!hasSaved) {
        const copy = await localCopy().catch(() => null);
        text = localStorage.getItem(STORE_KEY);
        if (copy && text === null) recovery = { text, copy };
      } else text = localStorage.getItem(STORE_KEY);
      if (text !== null) {
        // Another tab may have initialized storage while we checked IndexedDB.
        store = decodeStore(text);
        baseline = JSON.stringify(store);
        space = store.spaces[store.currentId];
        hasSaved = true;
        rememberStore(text);
      }
    } catch (e) { recovery = { text }; }
  }
  starting = false;
  document.body.inert = false;
  if (recovery) return showRecovery();
  pruneTrash().catch(() => {});
  setHelp(true);   // controls start closed on every load; the Controls button opens them
  applyAdvanced(false);
  if (location.hash.startsWith(SpaceCodec.LINK_PREFIX)) {
    openSharedLink(location.hash).then(ok => { if (!ok) loadSpaceView(); });
  } else {
    loadSpaceView();
  }
  initBackup();
}
boot();

// Exposed for future sharing work and for debugging.
window.Arbor = { SpaceCodec, layoutScore, spaceStats, get space() { return space; } };
