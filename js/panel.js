// Selection, note panel, focus, panel movement, view helpers.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Selecting several notes ----------
   Shift+drag on empty space draws a box; Shift+click adds or removes
   one bubble. Selected notes can be dragged together, deleted, or copied
   and pasted (Ctrl+C, Ctrl+V). Copies are new, unconnected notes: no
   lines are copied, not even between the copied notes themselves. The
   clipboard lives in this tab, so notes can be pasted into another space. */
const picked = new Set();
let clipboard = null;           // { notes: [{ title, text, dx, dy }] }, offsets from the copied group's centre
let lastPaste = null;           // { x, y, n }: repeated pastes at one spot step down and right
const pointer = { x: innerWidth / 2, y: innerHeight / 2 };   // last pointer position over the canvas

function setPicked(ids) {
  picked.clear();
  for (const id of ids) if (N(id)) picked.add(id);
  syncDom();
  updatePickBar();
}
function togglePicked(id) {
  if (selectedId && selectedId !== id && !picked.size) picked.add(selectedId);   // extend from the open note
  if (selectedId) closePanel(true);
  picked.has(id) ? picked.delete(id) : picked.add(id);
  syncDom();
  updatePickBar();
}
function updatePickBar() {
  for (const id of [...picked]) if (!N(id)) picked.delete(id);
  const n = picked.size;
  $('#pickCount').textContent = n === 1 ? '1 note selected' : n + ' notes selected';
  document.body.classList.toggle('picking', n > 0);
}
/** The notes Ctrl+C or Delete act on: the selection, else the open note. */
const actingOn = () => picked.size ? [...picked] : selectedId && N(selectedId) ? [selectedId] : [];

function copyNotes(ids) {
  ids = ids.filter(id => N(id));
  if (!ids.length) return false;
  const cx = ids.reduce((a, id) => a + N(id).x, 0) / ids.length, cy = ids.reduce((a, id) => a + N(id).y, 0) / ids.length;
  clipboard = { notes: ids.map(id => ({ title: N(id).title, text: N(id).text, color: N(id).color, dx: N(id).x - cx, dy: N(id).y - cy })) };
  lastPaste = null;
  return true;
}
/** Add copies of the clipboard's notes, centred on (x, y), and select them. */
function placeCopies(x, y, verb = 'Pasted') {
  if (!clipboard || !editable()) return;
  discardFreshIfBlank();
  closePanel(true);
  checkpoint();
  const ids = [];
  for (const c of clipboard.notes) {
    const n = { id: uid(), title: c.title, text: c.text, parents: [], children: [], x: x + c.dx, y: y + c.dy, created: Date.now() };
    if (c.color) n.color = c.color;   // copies keep color, never links or pins
    space.nodes[n.id] = n;
    disp.set(n.id, { x: n.x, y: n.y });
    ids.push(n.id);
  }
  if (!space.rootId || !N(space.rootId)) space.rootId = ids[0];
  autoTidy();
  commit();
  setPicked(ids);
  toast(ids.length === 1 ? verb + ' a copy of the note.' : `${verb} copies of ${ids.length} notes.`);
}
/** Paste at the pointer; pasting again without moving steps each batch down and to the right. */
function paste() {
  if (!clipboard) { toast('Nothing copied yet. Select notes and press Ctrl+C.'); return; }
  const w = toWorld(pointer.x, pointer.y);
  if (lastPaste && Math.hypot(lastPaste.x - w.x, lastPaste.y - w.y) < 1) lastPaste.n++;
  else lastPaste = { x: w.x, y: w.y, n: 0 };
  const step = 36 * lastPaste.n;
  placeCopies(w.x + step, w.y + step);
}
/** Copy notes and put the copies just to the right of the originals. */
function duplicateNotes(ids) {
  ids = ids.filter(id => N(id));
  if (!ids.length || !editable()) return;
  const left = Math.min(...ids.map(id => N(id).x - radius(id))), right = Math.max(...ids.map(id => N(id).x + radius(id)));
  const cx = ids.reduce((a, id) => a + N(id).x, 0) / ids.length, cy = ids.reduce((a, id) => a + N(id).y, 0) / ids.length;
  const saved = clipboard;
  copyNotes(ids);
  placeCopies(cx + (right - left) + 40, cy, 'Made');
  clipboard = saved;   // duplicating leaves the clipboard as it was
}

function makeStartingNote(id) {
  if (!editable()) return;
  checkpoint();
  space.rootId = id;
  commit();
}

const label = id => (N(id).title.trim() || 'Untitled');

/* =====================================================================
   Panel
   ===================================================================== */
const titleEl = $('#noteTitle'), textEl = $('#noteText');

/* Focus changes only the view. Search temporarily reveals the full graph. */
const focusTools = $('#focusTools'), focusRange = $('#focusRange'), focusHide = $('#focusHide');
let focusedIds = null;
const hiddenByFocus = id => focusedIds && focusHide.checked && !focusedIds.has(id);

function focusNotes(id) {
  // Walk links in both directions. A shared child or an opposition cycle
  // can lead back to a visited note, so record each shortest distance once.
  const opponents = new Map();
  for (const [a, b] of space.oppositions) {
    if (!opponents.has(a)) opponents.set(a, []);
    if (!opponents.has(b)) opponents.set(b, []);
    opponents.get(a).push(b);
    opponents.get(b).push(a);
  }
  const distances = new Map([[id, 0]]);
  let maxDepth = 1;
  for (const [k, depth] of distances) {
    const n = N(k);
    for (const other of [...n.parents, ...n.children, ...(opponents.get(k) || [])]) {
      if (distances.has(other)) continue;
      distances.set(other, depth + 1);
      maxDepth = depth + 1;
    }
  }
  // Keep a chosen depth when moving to a shorter branch and back.
  const range = focusRange.value;
  const limit = Math.max(maxDepth, Number(range) || 1);
  if (focusRange.options.length !== limit + 1) {
    const options = [new Option('Direct links', '1')];
    for (let i = 2; i <= limit; i++) options.push(new Option('Within ' + i + ' links', i));
    options.push(new Option('Whole branch', 'branch'));
    focusRange.replaceChildren(...options);
    focusRange.value = range;
  }
  if (range === 'branch') {
    // Walk up and down separately so shared descendants don't pull in
    // their other parents, and ancestors don't bring in sibling branches.
    const ancestors = new Set([id]);
    for (const k of ancestors) for (const p of N(k).parents) ancestors.add(p);
    return new Set([...ancestors, ...subtreeIds(id), ...(opponents.get(id) || [])]);
  }
  const notes = new Set();
  for (const [k, depth] of distances) if (depth <= Number(range)) notes.add(k);
  return notes;
}

function syncFocus() {
  if (!selectedId || !N(selectedId)) focusTools.hidden = true;
  const active = advancedOn() && !focusTools.hidden && searchPanel.hidden;
  $('#focusBtn').setAttribute('aria-pressed', String(!focusTools.hidden));
  if (!active && !focusedIds) return;
  focusedIds = active ? focusNotes(selectedId) : null;
  if (active) for (const id of foldHidden) focusedIds.delete(id);
  svg.classList.toggle('hide-others', active && focusHide.checked);
  for (const [id, e] of els) e.g.classList.toggle('outside-focus', active && !focusedIds.has(id));
  for (const { p, c, g } of edgeEls.values()) {
    g.classList.toggle('outside-focus', active && (!focusedIds.has(p) || !focusedIds.has(c)));
  }
  $('#focusCount').textContent = active ? focusedIds.size + ' of ' + els.size : '';
  $('#fitBtn').title = active ? 'Fit focused notes (F)' : 'Fit everything in view (F)';
}
$('#focusBtn').onclick = () => {
  if (!advancedOn()) return;
  focusTools.hidden = !focusTools.hidden;
  syncFocus();
};
focusRange.onchange = focusHide.onchange = syncFocus;

function select(id, focusTitle = false) {
  if (selectedId !== id) editingField = null;
  if (selectedId !== id && freshId && freshId !== id) discardFreshIfBlank();
  selectedId = id;
  document.body.classList.add('panel-open');
  syncDom();
  fillPanel();
  if (focusTitle) titleEl.focus({ preventScroll: true });
}
function closePanel(skipDiscard) {
  cancelPanelDrag?.();
  if (!skipDiscard) discardFreshIfBlank();
  selectedId = null;
  document.body.classList.remove('panel-open');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  syncDom();
}
function fillPanel() {
  const n = N(selectedId);
  if (!n) return;
  if (titleEl.value !== n.title) titleEl.value = n.title;
  if (textEl.value !== n.text) textEl.value = n.text;
  titleEl.readOnly = textEl.readOnly = readOnly();
  textEl.placeholder = readOnly() ? 'No text.' : 'Write your note…';
  autosize(titleEl);
  refreshPanel();
}
function refreshPanel() {
  const n = selectedId && N(selectedId);
  if (!n) return;
  const opponents = opposedTo(n.id);
  const main = mainRootId();
  // lineage
  const lin = $('#lineage');
  lin.textContent = '';
  if (n.parents.length) {
    // One line per parent, each traced back to the top through first parents.
    n.parents.forEach((pid, k) => {
      const chain = [];
      for (let p = pid; p && !chain.includes(p); p = N(p).parents[0]) chain.unshift(p);
      const line = document.createElement('div');
      line.append(k === 0 ? 'Stems from ' : 'and from ');
      chain.forEach((p, i) => {
        if (i) { const s = document.createElement('span'); s.className = 'sep'; s.textContent = '›'; line.append(s); }
        const a = document.createElement('a');
        a.textContent = label(p);
        a.onclick = () => select(p);
        line.append(a);
      });
      lin.append(line);
    });
  } else {
    const s = document.createElement('span');
    s.className = 'note';
    s.textContent = n.id === main ? 'The starting note of this space.'
      : opponents.length ? 'This note has no parent.'
      : 'Not connected yet — right-drag this bubble onto another to make it a branch of that one.';
    lin.append(s);
  }
  $('#noteKind').textContent = n.id === main ? 'Starting note' : (n.parents.length > 1 ? 'Note · ' + n.parents.length + ' parents' : n.parents.length || opponents.length ? 'Note' : 'Unconnected note');
  // branches
  const br = $('#branches');
  br.textContent = '';
  if (n.children.length) {
    const h = document.createElement('div'), heading = document.createElement('span');
    h.className = 'branch-heading';
    heading.className = 'eyebrow';
    heading.textContent = n.children.length === 1 ? '1 branch' : n.children.length + ' branches';
    const toggle = document.createElement('button');
    toggle.id = 'collapseBtn';
    toggle.className = 'btn';
    toggle.textContent = collapsed(n.id) ? 'Expand branches' : 'Collapse branches';
    toggle.setAttribute('aria-expanded', String(!collapsed(n.id)));
    toggle.onclick = () => toggleBranches(n.id);
    h.append(heading, ...(advancedOn() ? [toggle] : []));
    const ul = document.createElement('ul');
    ul.hidden = collapsed(n.id);
    for (const c of n.children) {
      const li = document.createElement('li');
      li.textContent = label(c);
      if (!N(c).title.trim()) li.className = 'untitled';
      li.onclick = () => select(c);
      ul.append(li);
    }
    br.append(h, ul);
  }
  if (opponents.length) {
    const h = document.createElement('div'), ul = document.createElement('ul');
    h.className = 'eyebrow';
    h.textContent = 'Opposes';
    ul.className = 'opposed';
    for (const id of opponents) {
      const li = document.createElement('li'), open = document.createElement('button');
      open.className = 'btn open-note';
      open.textContent = label(id);
      open.onclick = () => select(id);
      li.append(open);
      if (!readOnly()) {
        const remove = document.createElement('button');
        remove.className = 'btn icon edit-only';
        remove.textContent = '×';
        remove.title = 'Remove opposition with ' + label(id);
        remove.setAttribute('aria-label', remove.title);
        remove.onclick = () => setOpposition(n.id, id, false);
        li.append(remove);
      }
      ul.append(li);
    }
    br.prepend(h, ul);
  }
  $('#opposeBtn').disabled = Object.keys(space.nodes).length < 2;
  $('#detachBtn').disabled = !n.parents.length;
  $('#detachBtn').title = n.parents.length > 1 ? 'Cut this note (and its branches) from all of its parents'
                                               : 'Cut this note (and its branches) from its parent';
  $('#tidyBtn').disabled = !canTidy(n.id);
  $('#meta').textContent = 'Created ' + new Date(n.created).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
function autosize(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }

// Keep native typing history. Capture the model before the first input of
// each visit so simply focusing a field leaves Redo intact.
function beginFieldEdit(field) {
  if (editingField === field) return;
  checkpoint();
  editingField = field;
}
function endFieldEdit() { editingField = null; }
titleEl.addEventListener('blur', endFieldEdit);
textEl.addEventListener('blur', endFieldEdit);
titleEl.addEventListener('input', () => {
  if (readOnly()) return;
  const n = N(selectedId); if (!n) return;
  beginFieldEdit(titleEl);
  n.title = titleEl.value.replace(/\n/g, ' ');
  autosize(titleEl);
  commit(n);
});
titleEl.addEventListener('change', () => {   // a finished title can change the bubble's size
  if (autoTidyOn() && N(selectedId)) { autoTidy(); commit(); }
});
titleEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); textEl.focus(); }
});
textEl.addEventListener('input', () => {
  if (readOnly()) return;
  const n = N(selectedId); if (!n) return;
  beginFieldEdit(textEl);
  n.text = textEl.value;
  commit(n);
});
$('#panelClose').onclick = () => closePanel();
$('#pickDuplicate').onclick = () => duplicateNotes([...picked]);
$('#pickCopy').onclick = () => { const k = picked.size; copyNotes([...picked]); toast((k === 1 ? 'Copied the note.' : `Copied ${k} notes.`) + ' Paste with Ctrl+V where the pointer is.'); };
$('#pickDelete').onclick = () => deleteNotes([...picked]);
$('#pickClear').onclick = () => setPicked([]);
$('#addBranch').onclick = () => selectedId && createNote(0, 0, selectedId);
$('#opposeBtn').onclick = () => chooseOpposition(selectedId);
$('#cancelOppose').onclick = () => chooseOpposition(null);
$('#detachBtn').onclick = () => selectedId && detach(selectedId);
$('#tidyBtn').onclick = () => selectedId && tidy(selectedId);
$('#deleteBtn').onclick = () => selectedId && deleteNote(selectedId);

/* ---------- Moving and resizing the note panel ----------
   panelPos is null when docked, 'right' to follow the right edge, or
   {x,y} after a drag. Moving the panel leaves the canvas where it is. */
const panelEl = $('#panel'), panelHead = $('#panel .panel-head');
let previewPanel = null, cancelPanelDrag = null;
const panelPrefs = () => previewPanel || store;
const panelMode = () => innerWidth <= 760 ? 'sheet' : panelPrefs().panelPos ? 'float' : 'dock';
const panelClamp = (n, min, max) => Math.min(Math.max(min, n), max);
const sheetMax = () => Math.max(120, innerHeight - (preview || watching ? 188 : 142));
const dockMax = () => innerWidth - 375;
const grips = new Map();

function placePanel({ panelPos, panelSizes: sizes } = panelPrefs()) {
  const phone = innerWidth <= 760, floating = !phone && !!panelPos;
  const body = document.body, css = body.style;
  body.classList.toggle('panel-floating', floating);
  const dockLabel = floating ? 'Dock to the right' : 'Float on the right';
  $('#panelDock').title = dockLabel;
  $('#panelDock').setAttribute('aria-label', dockLabel);
  panelEl.style.left = panelEl.style.top = '';
  // Media queries can change before the window resize event. Keep both
  // preferences available so the first frame already uses the right size.
  const sheet = panelClamp(sizes.sheet ?? innerHeight * 0.62, 220, sheetMax());
  const dock = Math.max(310, sizes.dock ?? 386);
  css.setProperty('--sheet-height', sheet + 'px');
  css.setProperty('--dock-width', `min(${dock}px, 100vw - 375px)`);
  if (phone) {
    gripRange('n', sheet, 220, sheetMax());
  } else if (!floating) {
    const width = Math.min(dock, dockMax());
    body.classList.toggle('narrow-dock', innerWidth - width <= 814);
    body.classList.toggle('compact-dock', innerWidth - width <= 574);
    gripRange('w', width, 310, dockMax());
  } else {
    const right = panelPos === 'right';
    const width = panelClamp(sizes.width ?? 386, 310, innerWidth - (right ? 22 : 16));
    const bottom = innerHeight - (right ? 70 : 8);
    const height = panelClamp(sizes.height ?? Math.min(600, innerHeight - 84), 240, Math.max(80, bottom - 8));
    const x = right ? innerWidth - width - 14 : panelClamp(panelPos.x, 8, innerWidth - width - 8);
    const y = panelClamp(right ? sizes.top ?? (innerHeight - height) / 2 : panelPos.y, 8, bottom - height);
    css.setProperty('--float-width', width + 'px');
    css.setProperty('--float-height', height + 'px');
    panelEl.style.left = x + 'px';
    panelEl.style.top = y + 'px';
    gripRange('w', width, 310, x + width - 8);
    gripRange('n', height, 240, y + height - 8);
    gripRange('e', width, 310, innerWidth - x - 8);
    gripRange('s', height, 240, bottom - y);
  }
}

function gripRange(edge, value, min, max) {
  const grip = grips.get(edge);
  grip.setAttribute('aria-valuemin', Math.round(Math.min(min, max)));
  grip.setAttribute('aria-valuemax', Math.round(max));
  grip.setAttribute('aria-valuenow', Math.round(value));
  grip.setAttribute('aria-valuetext', Math.round(value) + ' pixels');
}

// Commit only on release. A cancelled drag or a small window must never replace
// a saved size. Previews use a disposable copy of the browser preferences.
function savePanel(prefs) {
  Object.assign(panelPrefs(), prefs);
  placePanel();
  if (!preview) saveNow();
}
function togglePanelDock() {
  if (panelMode() === 'sheet') return;
  savePanel({ panelPos: panelMode() === 'float' ? null : 'right' });
}
function resetPanelSize() {
  const mode = panelMode(), panelSizes = { ...panelPrefs().panelSizes };
  if (mode === 'float') {
    delete panelSizes.width;
    delete panelSizes.height;
    delete panelSizes.top;
  } else delete panelSizes[mode];
  savePanel({ panelSizes });
}

function resizedPanel(edge, rect, dx, dy) {
  const mode = panelMode(), prefs = panelPrefs();
  const sizes = { ...prefs.panelSizes };
  let panelPos = prefs.panelPos;
  if (mode === 'sheet') sizes.sheet = panelClamp(rect.height - dy, 220, sheetMax());
  else if (mode === 'dock') sizes.dock = panelClamp(rect.width - dx, 310, dockMax());
  else {
    // Keep the opposite edges fixed, even at the minimum size.
    let x = rect.left, y = rect.top;
    if (edge.includes('w')) {
      sizes.width = panelClamp(rect.width - dx, 310, rect.right - 8);
      x = rect.right - sizes.width;
    } else if (edge.includes('e')) {
      sizes.width = panelClamp(rect.width + dx, 310, innerWidth - x - 8);
      if (sizes.width !== rect.width) panelPos = { x, y };
    }
    if (edge.includes('n')) {
      sizes.height = panelClamp(rect.height - dy, 240, rect.bottom - 8);
      y = rect.bottom - sizes.height;
    } else if (edge.includes('s')) {
      sizes.height = panelClamp(rect.height + dy, 240, innerHeight - y - (panelPos === 'right' ? 70 : 8));
    }
    if (panelPos !== 'right') panelPos = { x, y };
    else if (edge.includes('n') || edge.includes('s')) sizes.top = y;
  }
  return { panelPos, panelSizes: sizes };
}

function startPanelDrag(e) {
  const handle = e.currentTarget, edge = handle.dataset.edge;
  if (e.button !== 0 || cancelPanelDrag || e.target.closest('button') || (!edge && panelMode() === 'sheet')) return;
  e.preventDefault();
  const rect = panelEl.getBoundingClientRect();
  const prefs = panelPrefs(), width = panelClamp(prefs.panelSizes.width ?? 386, 310, innerWidth - 16);
  const offset = panelMode() === 'dock' ? (e.clientX - rect.left) * width / rect.width : e.clientX - rect.left;
  let draft;
  function move(ev) {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
    const distance = edge === 'w' || edge === 'e' ? Math.abs(dx)
      : edge === 'n' || edge === 's' ? Math.abs(dy) : Math.hypot(dx, dy);
    if (!draft && distance < 3) return;
    document.body.classList.add(edge ? 'panel-resizing' : 'panel-dragging');
    draft = edge ? resizedPanel(edge, rect, dx, dy) : {
      panelPos: { x: ev.clientX - offset, y: rect.top + dy }, panelSizes: prefs.panelSizes
    };
    placePanel(draft);
  }
  function finish(ev) {
    if (ev && ev.pointerId !== e.pointerId) return;
    cancelPanelDrag = null;
    document.body.classList.remove('panel-resizing', 'panel-dragging');
    handle.removeEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.removeEventListener(type, finish);
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    if (!draft || ev?.type !== 'pointerup') return placePanel();
    if (!edge) draft.panelPos = { x: parseFloat(panelEl.style.left), y: parseFloat(panelEl.style.top) };
    savePanel(draft);
  }
  handle.setPointerCapture(e.pointerId);
  cancelPanelDrag = () => finish();
  handle.addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, finish);
}

for (const edge of ['w', 'e', 'n', 's', 'nw', 'ne', 'sw', 'se']) {
  const grip = document.createElement('div');
  grip.dataset.edge = edge;
  grip.className = 'panel-grip' + (edge.length === 2 ? ' corner' : '');
  grip.title = 'Drag to resize · Double-click to reset';
  grip.onpointerdown = startPanelDrag;
  grip.ondblclick = resetPanelSize;
  if (edge.length === 1) {
    const vertical = edge === 'w' || edge === 'e';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-controls', 'panel');
    grip.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    grip.setAttribute('aria-label', 'Resize note panel ' + (vertical ? 'width' : 'height'));
    grip.onkeydown = ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); resetPanelSize(); return; }
      const step = ev.shiftKey ? 40 : 10;
      const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
      const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
      if (!(vertical ? dx : dy)) return;
      ev.preventDefault();
      savePanel(resizedPanel(edge, panelEl.getBoundingClientRect(), dx, dy));
    };
  }
  grips.set(edge, grip);
  panelEl.append(grip);
}
$('#panelDock').onclick = togglePanelDock;
panelHead.addEventListener('dblclick', e => { if (!e.target.closest('button')) togglePanelDock(); });
panelHead.addEventListener('pointerdown', startPanelDrag);
addEventListener('blur', () => cancelPanelDrag?.());
addEventListener('resize', () => { cancelPanelDrag?.(); placePanel(); });
let titleWidth = 0;
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === titleWidth) return;
  titleWidth = entry.contentRect.width;
  if (selectedId) autosize(titleEl);
}).observe(titleEl);
placePanel();

/* =====================================================================
   View helpers
   ===================================================================== */
const toWorld = (sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k });
function visibleWidth() {
  const docked = document.body.classList.contains('panel-open') && !document.body.classList.contains('panel-floating');
  return innerWidth - (docked && innerWidth > 760 ? panelEl.offsetWidth + 28 : 0);
}
function zoomAt(sx, sy, factor) {
  const k = Math.min(3, Math.max(0.12, view.k * factor));
  const w = toWorld(sx, sy);
  view.k = k;
  view.x = sx - w.x * k;
  view.y = sy - w.y * k;
  requestFrame(); save();
}
function fit() {
  const ids = focusedIds ? [...focusedIds] : [...targets.keys()].filter(id => !foldHidden.has(id));
  if (!ids.length) { view.x = visibleWidth() / 2; view.y = innerHeight / 2; view.k = 1; draw(); return; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of ids) {
    const t = targets.get(id), r = radius(id);
    x0 = Math.min(x0, t.x - r); y0 = Math.min(y0, t.y - r);
    x1 = Math.max(x1, t.x + r); y1 = Math.max(y1, t.y + r);
  }
  // On phones fit the visible graph between the top controls and the note sheet.
  const compact = selectedId && innerWidth <= 760;
  const top = compact ? Math.max(...['#topbar', '#previewBar', '#tabBar'].map(s => $(s).getBoundingClientRect().bottom)) : 0;
  const W = visibleWidth(), H = compact ? Math.max(1, $('#viewbar').getBoundingClientRect().top - top) : innerHeight;
  const pad = compact ? 10 : 90;
  view.k = Math.min(1.4, Math.max(0.12, Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0))));
  view.x = W / 2 - (x0 + x1) / 2 * view.k;
  view.y = top + H / 2 - (y0 + y1) / 2 * view.k;
  draw(); save();
}
function nodeAt(wx, wy) {
  let best = null, bestD = Infinity;
  for (const [id, e] of els) {
    if (!e.inView || foldHidden.has(id) || hiddenByFocus(id)) continue;
    const d = disp.get(id);
    if (!d) continue;
    const dist = Math.hypot(d.x - wx, d.y - wy);
    if (dist < e.r && dist < bestD) { best = id; bestD = dist; }
  }
  return best;
}

$('#zoomIn').onclick = () => zoomAt(visibleWidth() / 2, innerHeight / 2, 1.25);
$('#zoomOut').onclick = () => zoomAt(visibleWidth() / 2, innerHeight / 2, 0.8);
$('#fitBtn').onclick = fit;
$('#undoBtn').onclick = undo;
$('#redoBtn').onclick = redo;

/* =====================================================================
   Canvas gestures
   left click empty -> close or create   left click bubble -> open
   left drag empty  -> pan             left drag bubble  -> move only it (Shift: with its branches;
   Shift+drag empty -> select (box)                          a selected bubble: the whole selection)
   Shift+click bubble -> add to / remove from the selection
   right drag bubble -> connect        Ctrl + right drag -> oppose
   middle drag across lines -> cut on release
   right click bubble/line -> menu
   ===================================================================== */
