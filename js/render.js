// Collapsed branches, rendering, mutations and undo.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

/* ---------- Collapsible branches ---------- */
// Read-only tabs and previews can explore a fold without editing the snapshot.
const viewFolds = new Map();
const collapsed = id => advancedOn() && (viewFolds.get(id) ?? !!N(id).collapsed);
const foldHidden = new Set();

function toggleBranches(id) {
  if (!advancedOn() || !N(id)?.children.length || recovery || starting) return;
  const close = !collapsed(id);
  if (close && selectedId && selectedId !== id && isAncestor(id, selectedId)) closePanel();
  if (!N(id)?.children.length) return;
  if (readOnly()) {
    viewFolds.set(id, close);
    syncDom();
    refreshPanel();
    return;
  }
  checkpoint();
  if (close) N(id).collapsed = true;
  else delete N(id).collapsed;
  commit();
}

function branchBadge(id, e, count) {
  if (count === null) {
    e.badge?.remove();
    e.badge = null;
    return;
  }
  if (!e.badge) {
    e.badge = el('g', { class: 'branch-count', role: 'button', tabindex: 0 }, e.g);
    e.pill = el('rect', { y: -11, height: 22, rx: 11 }, e.badge);
    e.count = el('text', { y: 1 }, e.badge);
    e.tip = el('title', {}, e.badge);
    e.badge.onclick = () => toggleBranches(id);
    e.badge.onkeydown = ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      toggleBranches(id);
    };
  }
  const width = 22 + String(count).length * 8;
  e.badge.setAttribute('transform', 'translate(0,' + (radius(id) + 3) + ')');
  e.pill.setAttribute('x', -width / 2);
  e.pill.setAttribute('width', width);
  e.count.textContent = '+' + count;
  e.tip.textContent = 'Expand branches (' + count + ' hidden)';
  e.badge.setAttribute('aria-label', e.tip.textContent);
}

function syncBranches() {
  // Start at every root. Reaching a child through any open parent is enough.
  const visible = new Set(), path = new Set(), pickedBefore = picked.size;
  foldHidden.clear();
  for (const id of els.keys()) if (!N(id).parents.length) visible.add(id);
  for (const id of visible) if (!collapsed(id)) {
    for (const child of N(id).children) visible.add(child);
  }
  // Opening a hidden result exposes one route to it while the note is open.
  // Leave the saved folds intact, including folds inside this branch.
  for (let k = selectedId; k && N(k) && !visible.has(k); k = N(k).parents[0]) path.add(k);
  for (const [id, e] of els) {
    const hidden = !visible.has(id) && !path.has(id);
    if (hidden) { foldHidden.add(id); picked.delete(id); e.g.classList.remove('picked'); }
    e.g.classList.toggle('fold-away', hidden);
    let count = null;
    if (!hidden && collapsed(id)) {
      const descendants = new Set([id]);
      count = 0;
      for (const k of descendants) for (const child of N(k).children) {
        if (visible.has(child) || descendants.has(child)) continue;
        descendants.add(child);
        if (!path.has(child)) count++;
      }
    }
    branchBadge(id, e, count);
  }
  if (picked.size !== pickedBefore) updatePickBar();
  for (const { p, c, g, opposition } of edgeEls.values()) {
    const closed = !opposition && collapsed(p) && !(path.has(c) && N(c).parents[0] === p);
    g.classList.toggle('fold-away', closed || foldHidden.has(p) || foldHidden.has(c));
  }
}

function syncBubble(n, e) {
  if (e.key !== n.title) {
    const m = metrics(n.title);
    e.key = n.title;
    e.r = m.r;
    e.text.textContent = '';
    e.text.setAttribute('class', m.untitled ? 'untitled' : '');
    m.lines.forEach((line, i) => {
      const ts = el('tspan', { x: 0, y: (i - (m.lines.length - 1) / 2) * LINE_H }, e.text);
      ts.textContent = line;
    });
    e.body.setAttribute('r', m.r);
    e.halo.setAttribute('r', m.r + 7);
    if (e.pin) { e.pin.setAttribute('x', m.r - 4); e.pin.setAttribute('y', -m.r + 6); }
    e.dot.setAttribute('cy', m.r - 9);
    if (e.badge) e.badge.setAttribute('transform', 'translate(0,' + (m.r + 3) + ')');
  }
  const hasText = !!n.text.trim();
  if (e.hasText !== hasText) {
    e.hasText = hasText;
    e.dot.style.display = hasText ? '' : 'none';
  }
  const colorKey = (n.color || 0) + ':' + document.documentElement.dataset.theme + ':' + !!n.pinned;
  if (e.colorKey !== colorKey) {
    e.colorKey = colorKey;
    const c = NOTE_COLORS[(n.color || 0) - 1];
    e.body.style.fill = c ? c[document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'] : '';
    if (e.pin) {
      e.pin.textContent = n.pinned ? '📌' : '';
      e.pin.setAttribute('x', e.r - 4);
      e.pin.setAttribute('y', -e.r + 6);
    }
  }
}

function syncDom() {
  for (const [id, e] of els) if (!N(id)) { e.g.remove(); els.delete(id); }
  const stale = new Set(edgeEls.keys());
  function edge(p, c, opposition = false) {
    const key = JSON.stringify([opposition, p, c]);
    stale.delete(key);
    let e = edgeEls.get(key);
    if (!e) {
      const g = el('g', { class: opposition ? 'edge opposition' : 'edge', 'data-p': p, 'data-c': c }, edgesG);
      if (opposition) el('title', {}, g).textContent = 'Mutual opposition';
      e = { p, c, opposition, g, vis: el('line', { class: 'vis' }, g), hit: el('line', { class: 'hit' }, g) };
      edgeEls.set(key, e);
    }
    // Give a branch and a tie between the same notes separate hit targets.
    const offset = opposition && (N(p).parents.includes(c) || N(c).parents.includes(p)) ? 12 : 0;
    if (e.offset !== offset) { e.offset = offset; e.segment = null; }
    const note = space.tieNotes?.[tieKey(p, c, opposition)];
    const titleText = note || (opposition ? 'Mutual opposition' : '');
    if (e.titleText !== titleText) {
      e.titleText = titleText;
      let title = e.g.querySelector('title');
      if (!title && titleText) title = el('title', {}, e.g);
      if (title) title.textContent = titleText;
    }
  }
  const main = mainRootId();
  // A note tied to the main tree only by opposition is still attached:
  // the dashed "floating" border is for notes with no tie to it at all.
  const attached = new Set();
  if (main) {
    const opponents = new Map();
    for (const [a, b] of space.oppositions) {
      if (!opponents.has(a)) opponents.set(a, []);
      if (!opponents.has(b)) opponents.set(b, []);
      opponents.get(a).push(b);
      opponents.get(b).push(a);
    }
    const queue = [main];
    attached.add(main);
    while (queue.length) {
      const id = queue.pop();
      for (const next of [...N(id).children, ...N(id).parents, ...(opponents.get(id) || [])]) {
        if (!attached.has(next)) { attached.add(next); queue.push(next); }
      }
    }
  }
  for (const n of Object.values(space.nodes)) {
    let e = els.get(n.id);
    if (!e) {
      const g = el('g', { class: 'node', 'data-id': n.id }, nodesG);
      e = { g, halo: el('circle', { class: 'halo' }, g), body: el('circle', { class: 'body' }, g),
            text: el('text', {}, g), dot: el('circle', { class: 'has-text', r: 2.6 }, g), pin: el('text', { class: 'pin' }, g), key: null };
      els.set(n.id, e);
    }
    syncBubble(n, e);
    e.g.classList.toggle('root', n.id === main);
    e.g.classList.toggle('floating', !attached.has(n.id));
    e.g.classList.toggle('selected', n.id === selectedId);
    e.g.classList.toggle('picked', picked.has(n.id));

    for (const p of n.parents) edge(p, n.id);
  }
  for (const [a, b] of space.oppositions) edge(a, b, true);
  for (const key of stale) { edgeEls.get(key).g.remove(); edgeEls.delete(key); }
  $('#empty').style.display = Object.keys(space.nodes).length ? 'none' : '';
  $('#shareBtn').disabled = !Object.keys(space.nodes).length;
  syncBranches();
  syncFocus();
  updateUndoButtons();
}

// Keep SVG groups in their original stacking order. Only change display when
// crossing the viewport boundary, independently of focus, search and folds.
function showInView(e, visible) {
  if (e.inView === visible) return;
  e.inView = visible;
  e.g.style.display = visible ? '' : 'none';
}

// Test the rectangle axes first, then the segment normal. A line may cross
// the screen even when both of its notes are outside it.
function crossesView(x1, y1, x2, y2, box) {
  const { left, right, top, bottom } = box;
  if ((x1 < left && x2 < left) || (x1 > right && x2 > right) ||
      (y1 < top && y2 < top) || (y1 > bottom && y2 > bottom)) return false;
  const dx = x2 - x1, dy = y2 - y1;
  return Math.abs(dx * (box.cy - y1) - dy * (box.cx - x1)) <=
    Math.abs(dx) * box.ry + Math.abs(dy) * box.rx;
}

function drawEdge(e, a, b, box) {
  if (a.changed || b.changed) e.segment = null;
  if (e.segment) {
    const { x1, y1, x2, y2 } = e.segment;
    showInView(e, crossesView(x1, y1, x2, y2, box));
    return;
  }
  // The viewport margin covers the 12-unit offset of a parallel opposition.
  if (!crossesView(a.x, a.y, b.x, b.y, box)) return showInView(e, false);
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const h = e.offset, ox = -dy / len * h, oy = dx / len * h;
  const ra = Math.sqrt(a.r ** 2 - h ** 2), rb = Math.sqrt(b.r ** 2 - h ** 2);
  if (len <= ra + rb) return showInView(e, false);
  const x1 = a.x + ox + dx / len * ra, y1 = a.y + oy + dy / len * ra;
  const x2 = b.x + ox - dx / len * rb, y2 = b.y + oy - dy / len * rb;
  if (!crossesView(x1, y1, x2, y2, box)) return showInView(e, false);
  e.segment = { x1, y1, x2, y2 };
  for (const line of [e.vis, e.hit]) {
    line.setAttribute('x1', x1); line.setAttribute('y1', y1);
    line.setAttribute('x2', x2); line.setAttribute('y2', y2);
  }
  showInView(e, true);
}

let drawnView = {};
function draw() {
  const { x, y, k } = view;
  if (drawnView.k !== k) {
    let g = 24 * k;
    while (g < 14) g *= 4;
    svg.style.backgroundSize = `${g}px ${g}px`;
    $('#zoomLabel').textContent = Math.round(k * 100) + '%';
  }
  if (drawnView.x !== x || drawnView.y !== y || drawnView.k !== k) {
    world.setAttribute('transform', `translate(${x},${y}) scale(${k})`);
    svg.style.backgroundPosition = `${x}px ${y}px`;
    drawnView = { x, y, k };
  }
  // Pad for halos, branch badges, shadows and the transparent line hit area.
  const pad = 20, cx = (innerWidth / 2 - x) / k, cy = (innerHeight / 2 - y) / k;
  const rx = innerWidth / (2 * k) + pad, ry = innerHeight / (2 * k) + pad;
  const box = { cx, cy, rx, ry, left: cx - rx, right: cx + rx, top: cy - ry, bottom: cy + ry };
  for (const [id, e] of els) {
    const d = disp.get(id);
    if (!d) continue;
    e.changed = e.x !== d.x || e.y !== d.y || e.lastRadius !== e.r;
    e.x = d.x; e.y = d.y; e.lastRadius = e.r;
    const visible = Math.abs(e.x - cx) <= rx + e.r && Math.abs(e.y - cy) <= ry + e.r;
    if (visible && (e.changed || !e.inView)) e.g.setAttribute('transform', `translate(${e.x},${e.y})`);
    showInView(e, visible);
  }
  for (const e of edgeEls.values()) drawEdge(e, els.get(e.p), els.get(e.c), box);
}

/* =====================================================================
   Mutations
   ===================================================================== */
// Share unchanged notes between history entries, never with the live graph.
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
function sameNode(n, old) {
  return old && n.title === old.title && n.text === old.text && n.created === old.created && n.collapsed === old.collapsed && n.pinned === old.pinned && n.color === old.color &&
    n.x === old.x && n.y === old.y && sameList(n.parents, old.parents) && sameList(n.children, old.children);
}
function sameOppositions(old) {
  return space.oppositions.length === old.length && space.oppositions.every((pair, i) => sameList(pair, old[i]));
}
function snapshot(previous) {
  const nodes = Object.create(null);
  for (const n of Object.values(space.nodes)) {
    const old = previous?.nodes[n.id];
    nodes[n.id] = sameNode(n, old) ? old : { ...n, parents: [...n.parents], children: [...n.children] };
  }
  const oppositions = previous && sameOppositions(previous.oppositions)
    ? previous.oppositions : space.oppositions.map(pair => [...pair]);
  return { ...space, nodes, oppositions, tieNotes: space.tieNotes ? { ...space.tieNotes } : undefined };
}
function matchesSnapshot(s) {
  // A native text undo can restore the original content with a newer timestamp.
  if (!s || space.name !== s.name || space.rootId !== s.rootId) return false;
  // Check the active note first to avoid scanning the graph on each keystroke.
  if (selectedId && N(selectedId) && !sameNode(N(selectedId), s.nodes[selectedId])) return false;
  return sameList(Object.keys(space.nodes), Object.keys(s.nodes)) &&
    Object.values(space.nodes).every(n => sameNode(n, s.nodes[n.id])) && sameOppositions(s.oppositions) && JSON.stringify(space.tieNotes || {}) === JSON.stringify(s.tieNotes || {});
}
function checkpoint() {
  if (readOnly()) return;
  editingField = null;
  const previous = undoStack.at(-1);
  if (!matchesSnapshot(previous)) {
    const entry = snapshot(previous || redoStack.at(-1));
    entry._bytes = JSON.stringify(entry.nodes).length;
    undoStack.push(entry);
    // Cap history by entries and by approximate bytes, so large spaces
    // cannot grow undo memory without bound. Shared unchanged notes make
    // the byte estimate conservative.
    let bytes = 0;
    for (let i = undoStack.length - 1; i >= 0; i--) {
      bytes += undoStack[i]._bytes || 0;
      if (bytes > CONFIG.undoBytes && undoStack.length - i > 20) { undoStack.splice(0, i + 1); break; }
    }
    while (undoStack.length > CONFIG.undoEntries) undoStack.shift();
  }
  redoStack = [];
}
function restore(entry) {
  editingField = null;
  chooseOpposition(null);
  const s = normalizeSpace(entry);
  store.spaces[s.id] = s;
  space = s;
  freshId = null;
  nameEl.value = s.name;
  document.title = (s.name || 'Untitled') + ' — Arbor';
  if (selectedId && !N(selectedId)) closePanel(true);
  else if (selectedId) fillPanel();
  commit();
}
function undo() {
  if (readOnly()) return;
  editingField = null;
  while (undoStack.length) {
    const s = undoStack.pop();
    if (!matchesSnapshot(s)) { redoStack.push(snapshot(s)); restore(s); return; }
  }
  updateUndoButtons();
}
function redo() {
  if (readOnly()) return;
  const s = redoStack.pop();
  if (!s) return;
  undoStack.push(snapshot(s));
  restore(s);
}
function updateUndoButtons() {
  $('#undoBtn').disabled = readOnly() || !undoStack.length || (undoStack.length === 1 && matchesSnapshot(undoStack[0]));
  $('#redoBtn').disabled = readOnly() || !redoStack.length;
}

function commit(editedNote = null) {
  space.updated = Date.now();
  if (editedNote) {
    // Typing changes a single bubble. A new radius also changes its line ends.
    const e = els.get(editedNote.id), oldRadius = e.r;
    syncBubble(editedNote, e);
    if (oldRadius !== e.r) requestFrame();
    updateUndoButtons();
  } else {
    for (const n of Object.values(space.nodes)) if (n.collapsed && !n.children.length) delete n.collapsed;
    syncDom();
    syncPositions();
    refreshPanel();
    updatePickBar();   // undo can remove selected notes
  }
  save(true);
}

function editable() {
  if (!readOnly()) return true;
  toast(watching ? 'Take over editing to change this space.' : 'This shared space is read-only. Use “Save a copy” to edit it.');
  return false;
}

function createNote(x, y, parentId = null) {
  if (!editable()) return;
  discardFreshIfBlank();
  checkpoint();
  const n = { id: uid(), title: '', text: '', parents: [], children: [], x, y, created: Date.now() };
  space.nodes[n.id] = n;
  if (!space.rootId || !N(space.rootId)) space.rootId = n.id;
  if (parentId) {
    const spot = branchSpot(parentId);   // before adding, so the new note doesn't count itself
    n.x = spot.x; n.y = spot.y;
    n.parents.push(parentId);
    delete N(parentId).collapsed;
    N(parentId).children.push(n.id);
    const pd = disp.get(parentId);
    disp.set(n.id, { x: pd.x, y: pd.y });   // grows out of its parent
  } else {
    // An unattached note never moves existing notes under Auto tidy; if it
    // would overlap one, only the new note shifts to the nearest clear spot.
    if (autoTidyOn()) clearRoot(layoutCircle(n),
      Object.values(space.nodes).filter(o => o !== n).map(layoutCircle));
    disp.set(n.id, { x: n.x, y: n.y });
  }
  freshId = n.id;
  autoTidy();
  commit();
  select(n.id, true);
}

/** Remove the single link parent -> child (no undo or saving). */
function cutLink(p, c) {
  N(p).children = N(p).children.filter(k => k !== c);
  N(c).parents = N(c).parents.filter(k => k !== p);
  if (space.tieNotes) delete space.tieNotes[tieKey(p, c, false)];
}

/** Commit a whole stroke at once so Auto tidy can't move uncut lines mid-drag. */
function cutTies(edges) {
  if (!edges.size || !editable()) return;
  checkpoint();
  const opposed = new Set();
  for (const { p, c, opposition } of edges) {
    if (opposition) opposed.add(JSON.stringify([p, c]));
    else cutLink(p, c);
  }
  if (opposed.size) {
    space.oppositions = space.oppositions.filter(pair => !opposed.has(JSON.stringify(pair)));
    for (const pair of opposed) { const [a, b] = JSON.parse(pair); if (space.tieNotes) delete space.tieNotes[tieKey(a, b, true)]; }
  }
  autoTidy();
  commit();
}

function discardFreshIfBlank() {
  if (!freshId) return;
  const id = freshId; freshId = null;
  const n = N(id);
  if (!n || n.title.trim() || n.text.trim() || n.children.length || opposedTo(id).length) return;
  for (const p of [...n.parents]) cutLink(p, id);
  delete space.nodes[id];
  pruneTieNotes(space);
  disp.delete(id);
  if (space.rootId === id) space.rootId = Object.keys(space.nodes)[0] || null;
  if (selectedId === id) { selectedId = null; document.body.classList.remove('panel-open'); }
  autoTidy();
  commit();
}

/** Make childId stem from parentId too. Any parents it already has are kept. */
function connect(parentId, childId) {
  if (parentId === childId || !editable()) return;
  const c = N(childId);
  if (c.parents.includes(parentId)) { toast('Already connected.'); return; }
  if (isAncestor(childId, parentId)) {
    toast('That would make a loop — “' + label(parentId) + '” already stems from “' + label(childId) + '”.');
    return;
  }
  checkpoint();
  c.parents.push(parentId);
  delete N(parentId).collapsed;
  N(parentId).children.push(childId);
  if (freshId === childId || freshId === parentId) freshId = null;
  autoTidy();
  commit();
  if (c.parents.length > 1) toast('“' + label(childId) + '” now stems from ' + c.parents.length + ' notes.');
}

/** Opposition affects Tidy, but never changes ancestry or which notes drag together. */
function setOpposition(a, b, on) {
  if (!editable() || !N(a) || !N(b) || a === b) return;
  const i = space.oppositions.findIndex(pair => pair.includes(a) && pair.includes(b));
  if (on && i >= 0) { toast('These notes already oppose each other.'); return; }
  if (!on && i < 0) return;
  checkpoint();
  if (on) space.oppositions.push([a, b]);
  else { space.oppositions.splice(i, 1); if (space.tieNotes) delete space.tieNotes[tieKey(a, b, true)]; }
  autoTidy();
  commit();
}

/** Remove one line: childId no longer stems from parentId. */
function unlink(parentId, childId) {
  if (!editable() || !N(parentId) || !N(childId) || !N(childId).parents.includes(parentId)) return;
  checkpoint();
  cutLink(parentId, childId);
  autoTidy();
  commit();
}

/** Cut a note (and its branches) from all of its parents. */
function detach(id) {
  if (!editable()) return;
  const n = N(id);
  if (!n.parents.length) return;
  checkpoint();
  for (const p of [...n.parents]) cutLink(p, id);
  autoTidy();
  commit();
}

/** Remove a note (no undo or saving); its branches move up to stem from each of its parents. */
function removeNote(id) {
  space.oppositions = space.oppositions.filter(pair => !pair.includes(id));
  const n = N(id);
  if (!n) return;
  for (const c of n.children) {
    const k = N(c);
    const at = k.parents.indexOf(id);
    const add = n.parents.filter(p => !k.parents.includes(p));
    k.parents.splice(at, 1, ...add);
  }
  for (const pid of n.parents) {
    const p = N(pid);
    const add = n.children.filter(c => !p.children.includes(c));
    p.children.splice(p.children.indexOf(id), 1, ...add);
  }
  if (space.rootId === id) {
    space.rootId = n.parents.length ? topAncestor(n.parents[0]) : (n.children[0] || null);
  }
  delete space.nodes[id];
  disp.delete(id);
  picked.delete(id);
  if (!space.rootId || !N(space.rootId)) space.rootId = Object.keys(space.nodes)[0] || null;
  if (freshId === id) freshId = null;
  if (selectedId === id) closePanel(true);
}
/** Delete notes as one undo step. */
async function deleteNotes(ids) {
  ids = [...new Set(ids)].filter(id => N(id));
  if (!editable() || !ids.length) return;
  if (!await archiveDeletion(ids)) return;
  checkpoint();
  for (const id of ids) removeNote(id);
  autoTidy();
  commit();
  updatePickBar();
  toast(ids.length === 1 ? 'Note moved to Recently Deleted.' : `Moved ${ids.length} notes to Recently Deleted.`);
}
const deleteNote = id => deleteNotes([id]);
