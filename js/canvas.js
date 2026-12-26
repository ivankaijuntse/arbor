// Canvas gestures, menus, multiple tabs, space renaming.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

let gesture = null, tempLine = null, dropTarget = null;

function chooseOpposition(id) {
  if (opposeSource) els.get(opposeSource)?.g.classList.remove('oppose-source');
  if (id) {
    if (!editable() || !N(id)) return;
    if (picked.size) setPicked([]);
    closePanel(true);   // expose every possible target, including on phones
    els.get(id).g.classList.add('oppose-source');
  }
  opposeSource = id;
  document.body.classList.toggle('opposing', !!id);
}

svg.addEventListener('contextmenu', e => e.preventDefault());
svg.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });

svg.addEventListener('pointerdown', e => {
  if (gesture?.mode === 'cut') return;
  if (e.button === 0 && e.target.closest('.branch-count')) return;
  if (!searchPanel.hidden && !e.target.closest('.node')) return;   // dismiss without creating a note
  if (e.button === 0 && phoneRenaming() && !e.target.closest('.node')) {
    document.activeElement.blur();
    return;
  }
  hideMenu();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  const nodeEl = e.target.closest('.node'), edgeEl = e.target.closest('.edge');
  let button = e.button;
  if (button === 0 && (e.altKey || e.ctrlKey)) button = 2;   // trackpad-friendly connect
  if (button > 2) return;
  try { svg.setPointerCapture(e.pointerId); } catch (_) { /* synthetic or stale pointer */ }
  gesture = {
    pointerId: e.pointerId,
    oppose: e.button === 2 && e.ctrlKey,   // Ctrl + left drag remains a trackpad branch gesture
    button, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, shift: e.shiftKey,
    id: nodeEl ? nodeEl.dataset.id : null,
    edge: edgeEl ? { p: edgeEl.dataset.p, c: edgeEl.dataset.c, opposition: edgeEl.classList.contains('opposition') } : null,
  };
  if (button === 1 && advancedOn() && !readOnly()) {
    gesture.mode = 'cut';
    gesture.cuts = new Set();
    gesture.last = toWorld(e.clientX, e.clientY);
  }
  // Touch/pen long-press on a bubble opens the same menu as right-click;
  // moving past the drag threshold cancels it (see pointermove).
  if (e.pointerType !== 'mouse' && button === 0 && gesture.id && !gesture.shift && !opposeSource) {
    const g = gesture;
    g.pressTimer = setTimeout(() => {
      if (gesture === g && N(g.id)) { g.longPressed = true; nodeMenu(g.id, g.sx, g.sy); }
    }, 500);
  }
  e.preventDefault();
});

svg.addEventListener('pointermove', e => {
  if (!gesture || gesture.pointerId !== e.pointerId) return;
  const g = gesture;
  if (g.mode === 'cut') { traceCut(g, e); return; }
  if (g.longPressed) return;   // menu is open; sliding must not drag the note under it
  if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 4) {
    g.moved = true;
    clearTimeout(g.pressTimer);
    // In a read-only preview every drag pans.
    if (opposeSource) { g.mode = 'pan'; svg.classList.add('panning'); }
    else if (g.button === 2 && g.id && !readOnly()) { g.mode = 'connect'; startConnect(g.oppose); }
    else if (g.button === 0 && !g.id && g.shift) {
      g.mode = 'box';
      g.base = new Set(picked);
      g.visible = focusHide.checked ? focusedIds : null;   // closing the panel clears focus
      if (selectedId) { if (!picked.size) g.base.add(selectedId); closePanel(true); }
      g.box = el('rect', { class: 'box' }, tempG);
    }
    else if (g.button === 0 && g.id && !readOnly()) {
      g.mode = 'move';
      checkpoint();
      g.moving = dragIds(g.id, g.shift);
      els.get(g.id).g.classList.add('dragging');
    }
    else { g.mode = 'pan'; svg.classList.add('panning'); }
  }
  if (!g.moved) return;
  const dx = e.clientX - g.lx, dy = e.clientY - g.ly;
  g.lx = e.clientX; g.ly = e.clientY;

  if (g.mode === 'connect') {
    const w = toWorld(e.clientX, e.clientY);
    const s = disp.get(g.id), len = Math.hypot(w.x - s.x, w.y - s.y) || 1, r = radius(g.id);
    tempLine.setAttribute('x1', s.x + (w.x - s.x) / len * r);
    tempLine.setAttribute('y1', s.y + (w.y - s.y) / len * r);
    tempLine.setAttribute('x2', w.x); tempLine.setAttribute('y2', w.y);
    const t = nodeAt(w.x, w.y);
    setDropTarget(t && t !== g.id ? t : null, g.id, g.oppose);
  } else if (g.mode === 'box') {
    const a = toWorld(g.sx, g.sy), b = toWorld(e.clientX, e.clientY);
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y), x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    g.box.setAttribute('x', x0); g.box.setAttribute('y', y0);
    g.box.setAttribute('width', x1 - x0); g.box.setAttribute('height', y1 - y0);
    // Every bubble the box touches.
    picked.clear();
    for (const id of g.base) picked.add(id);
    for (const [id, d] of disp) {
      if (!N(id) || foldHidden.has(id) || (g.visible && !g.visible.has(id))) continue;
      const nx = Math.max(x0, Math.min(d.x, x1)), ny = Math.max(y0, Math.min(d.y, y1));
      if (Math.hypot(d.x - nx, d.y - ny) <= radius(id)) picked.add(id);
    }
    for (const [id, e2] of els) e2.g.classList.toggle('picked', picked.has(id));
    updatePickBar();
  } else if (g.mode === 'move') {
    const wdx = dx / view.k, wdy = dy / view.k;
    for (const id of g.moving) {
      const n = N(id), t = targets.get(id), d = disp.get(id);
      n.x += wdx; n.y += wdy;
      if (t) { t.x = n.x; t.y = n.y; }
      if (d) { d.x = n.x; d.y = n.y; }
    }
    requestFrame();
  } else {
    view.x += dx; view.y += dy;
    requestFrame();
  }
});

function endGesture(e, cancelled) {
  if (!gesture || gesture.pointerId !== e.pointerId) return;
  const g = gesture;
  gesture = null;
  if (g.mode === 'cut') {
    if (!cancelled) traceCut(g, e);
    g.trail?.remove();
    for (const edge of g.cuts) edge.g.classList.remove('cutting');
    if (!cancelled) cutTies(g.cuts);
    return;
  }
  svg.classList.remove('panning');
  if (g.box) { g.box.remove(); g.box = null; }
  clearTimeout(g.pressTimer);
  if (g.longPressed) return;   // menu is open; the release must not also open the note
  if (cancelled) { clearConnect(); return; }
  if (!g.moved) {
    if (opposeSource) {
      const source = opposeSource;
      chooseOpposition(null);
      if (g.button === 0 && g.id) setOpposition(source, g.id, true);
      return;
    }
    if (g.button === 0 && g.id && g.shift) togglePicked(g.id);
    else if (g.button === 0 && g.id) { if (picked.size) setPicked([]); select(g.id); }
    else if (g.button === 0 && g.edge && !g.shift && !readOnly()) edgeMenu(g.edge, e.clientX, e.clientY);
    else if (g.button === 0 && !g.edge) {
      if (selectedId) closePanel();
      else if (picked.size) setPicked([]);
      else if (!readOnly()) { const w = toWorld(e.clientX, e.clientY); createNote(w.x, w.y); }
    }
    else if (g.button === 2 && g.id) nodeMenu(g.id, e.clientX, e.clientY);
    else if (g.button === 2 && g.edge && !readOnly()) edgeMenu(g.edge, e.clientX, e.clientY);
    else if (g.button === 2) canvasMenu(e.clientX, e.clientY);
    return;
  }
  // A right-click that drifted a little but released on the same bubble
  // is still a click: open its menu instead of silently cancelling.
  const w = toWorld(e.clientX, e.clientY);
  if (g.button === 2 && g.id && !dropTarget &&
      Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= 40 && nodeAt(w.x, w.y) === g.id) {
    clearConnect();
    nodeMenu(g.id, e.clientX, e.clientY);
  } else if (g.mode === 'connect') {
    const t = dropTarget;
    clearConnect();
    if (t && g.oppose) setOpposition(g.id, t, true);
    else if (t) connect(t, g.id);   // the dragged note becomes a branch (child) of the one it's dropped on
  } else if (g.mode === 'box') {
    syncDom();
    updatePickBar();
  } else if (g.mode === 'move') {
    els.get(g.id)?.g.classList.remove('dragging');
    autoTidy();
    commit();
  } else {
    save();
  }
}
svg.addEventListener('pointerup', e => endGesture(e, false));
svg.addEventListener('pointermove', e => { pointer.x = e.clientX; pointer.y = e.clientY; });   // where Ctrl+V pastes
svg.addEventListener('pointercancel', e => endGesture(e, true));
svg.addEventListener('lostpointercapture', e => { if (gesture?.mode === 'cut') endGesture(e, true); });
addEventListener('blur', cancelCut);

function cancelCut() {
  clearTimeout(gesture?.pressTimer);
  if (gesture?.mode === 'cut') endGesture(gesture, true);
}

/** Intersect each short piece of the stroke with the displayed line, including
    gaps in a dashed tie. Parallel motion and crossings hidden by bubbles don't count. */
function crossesLine(a, b, { x1, y1, x2, y2 }) {
  const dx = b.x - a.x, dy = b.y - a.y, ex = x2 - x1, ey = y2 - y1;
  const det = dx * ey - dy * ex;
  if (!det) return false;
  const t = ((x1 - a.x) * ey - (y1 - a.y) * ex) / det;
  const u = ((x1 - a.x) * dy - (y1 - a.y) * dx) / det;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 && !nodeAt(a.x + t * dx, a.y + t * dy);
}

function traceCut(g, e) {
  if (!g.trail) {
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) <= 4) return;
    chooseOpposition(null);
    g.trail = el('polyline', { class: 'cut-trail', points: g.last.x + ',' + g.last.y }, tempG);
  }
  const next = toWorld(e.clientX, e.clientY);
  if (next.x === g.last.x && next.y === g.last.y) return;
  g.trail.points.appendItem(Object.assign(svg.createSVGPoint(), next));
  for (const edge of edgeEls.values()) {
    if (!edge.inView || edge.g.classList.contains('fold-away') || hiddenByFocus(edge.p) || hiddenByFocus(edge.c)) continue;
    if (!edge.segment || g.cuts.has(edge) || !crossesLine(g.last, next, edge.segment)) continue;
    g.cuts.add(edge);
    edge.g.classList.add('cutting');
  }
  g.last = next;
}

function startConnect(oppose) {
  tempG.textContent = '';
  tempLine = el('line', { class: oppose ? 'opposition' : '' }, tempG);
}
function setDropTarget(id, sourceId, oppose) {
  if (dropTarget === id) return;
  if (dropTarget && els.get(dropTarget)) els.get(dropTarget).g.classList.remove('drop-ok', 'drop-bad', 'drop-oppose');
  dropTarget = id;
  if (id) els.get(id).g.classList.add(oppose ? 'drop-oppose' : isAncestor(sourceId, id) ? 'drop-bad' : 'drop-ok');
}
function clearConnect() {
  setDropTarget(null);
  tempG.textContent = '';
  tempLine = null;
}

svg.addEventListener('wheel', e => {
  e.preventDefault();
  if (gesture?.mode === 'cut') return;
  hideMenu();
  const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomAt(e.clientX, e.clientY, Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });

addEventListener('resize', requestFrame);

/* =====================================================================
   Menus
   ===================================================================== */
const menu = $('#menu');
function makeDropTarget(el, onDrop) {
  el.ondragover = e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; el.classList.add('drop-hover'); };
  el.ondragleave = () => el.classList.remove('drop-hover');
  el.ondrop = e => {
    e.preventDefault();
    el.classList.remove('drop-hover');
    const id = e.dataTransfer.getData('text/plain');
    if (id) onDrop(id);
  };
}
const TREE_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" class="logo-bg"/><path class="logo-tree" d="M14 27v-5h-3a6 6 0 0 1-2-11.66 7.2 7.2 0 0 1 14 0A6 6 0 0 1 21 22h-3v5z"/><path class="logo-branches" d="M16 22V11m0 7-5-4m5 4 5-4" fill="none" stroke-width="2.2" stroke-linecap="round"/></svg>';
function showMenu(items, x, y) {
  menu.textContent = '';
  for (const it of items) {
    if (it === '-') { menu.append(document.createElement('hr')); continue; }
    if (it.label && !it.run) {
      const d = document.createElement('div'); d.className = 'label'; d.textContent = it.label;
      if (it.onDrop) makeDropTarget(d, it.onDrop);
      menu.append(d); continue;
    }
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    if (it.icon === 'tree') b.innerHTML = TREE_ICON;
    const t = document.createElement('span'); t.textContent = it.text; b.append(t);
    if (it.hint) { const h = document.createElement('span'); h.className = 'hint'; h.textContent = it.hint; b.append(h); }
    if (it.danger) b.classList.add('danger');
    if (it.current) b.classList.add('current');
    if (it.className) b.classList.add(it.className);
    if (it.indent) b.style.paddingLeft = '26px';
    b.disabled = !!it.disabled;
    if (it.expanded !== undefined) b.setAttribute('aria-expanded', String(it.expanded));
    if (it.onContext) {
      b.oncontextmenu = e => { e.preventDefault(); hideMenu(); it.onContext(); };
      // Touch path: long-press opens the same menu as right-click.
      let pressTimer = null, pressed = false;
      b.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse') return;
        pressed = false;
        pressTimer = setTimeout(() => { pressed = true; hideMenu(); it.onContext(); }, 500);
      });
      for (const event of ['pointerup', 'pointercancel', 'pointerleave'])
        b.addEventListener(event, () => {
          clearTimeout(pressTimer);
          // If no click follows (slid off after the long-press), do not
          // swallow the next tap: reset once this gesture's click passed.
          setTimeout(() => { pressed = false; }, 0);
        });
      b.addEventListener('click', e => { if (pressed) { e.preventDefault(); e.stopImmediatePropagation(); pressed = false; } }, true);
    }
    if (it.dragSpace) {
      b.draggable = true;
      b.title = 'Drag onto a folder to file this space, or onto Spaces to unfile it';
      b.ondragstart = e => {
        e.dataTransfer.setData('text/plain', it.dragSpace);
        e.dataTransfer.effectAllowed = 'move';
      };
    }
    if (it.onDrop) makeDropTarget(b, it.onDrop);
    b.onclick = () => { hideMenu(); it.run(); };
    menu.append(b);
  }
  menu.classList.add('open');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
function hideMenu() { menu.classList.remove('open'); }
addEventListener('pointerdown', e => { if (!menu.contains(e.target) && !e.target.closest('#spacesBtn')) hideMenu(); });

function nodeMenu(id, x, y) {
  if (picked.has(id) && picked.size > 1) {
    const ids = [...picked], k = ids.length;
    showMenu([
      { label: k + ' notes selected' },
      ...(readOnly() ? [] : [{ text: 'Duplicate', run: () => duplicateNotes(ids) }]),
      { text: 'Copy', hint: 'Ctrl+C', run: () => { copyNotes(ids); toast(`Copied ${k} notes. Paste with Ctrl+V.`); } },
      ...(readOnly() ? [] : ['-', { text: `Delete ${k} notes`, hint: 'Del', danger: true, run: () => deleteNotes(ids) }]),
    ], x, y);
    return;
  }
  const n = N(id), main = mainRootId();
  const copy = { text: 'Copy', hint: 'Ctrl+C', run: () => {
    copyNotes([id]); toast('Copied the note. Paste with Ctrl+V where the pointer is.');
  } };
  const items = [{ text: 'Open', run: () => select(id) }];
  if (advancedOn()) items.push({ text: 'Focus', run: () => {
    if (picked.size) setPicked([]);
    select(id);
    focusTools.hidden = false;
    syncFocus();
  } });
  if (advancedOn() && n.children.length) items.push({ text: collapsed(id) ? 'Expand branches' : 'Collapse branches', run: () => toggleBranches(id) });
  if (readOnly()) { showMenu([...items, copy], x, y); return; }
  showMenu([
    ...items,
    '-',
    { text: 'New branch from here', run: () => createNote(0, 0, id) },
    { text: 'Oppose another note…', hint: 'Ctrl + right-drag', disabled: Object.keys(space.nodes).length < 2, run: () => chooseOpposition(id) },
    copy,
    { text: 'Duplicate', run: () => duplicateNotes([id]) },
    '-',
    { text: 'Tidy', disabled: !canTidy(id), run: () => tidy(id) },
    { text: n.pinned ? 'Unpin note' : 'Pin note in place', run: () => {
      checkpoint();
      if (n.pinned) delete n.pinned; else n.pinned = true;
      commit();
    } },
    { text: 'Note color', hint: n.color ? NOTE_COLORS[n.color - 1].name : 'none', run: () => showMenu([
      { label: 'Note color' },
      { text: (n.color ? '' : '✓ ') + 'No color', run: () => { checkpoint(); delete n.color; commit(); } },
      ...NOTE_COLORS.map((c, i) => ({ text: (n.color === i + 1 ? '✓ ' : '') + c.name,
        run: () => { checkpoint(); n.color = i + 1; commit(); } })),
    ], x, y) },
    { text: n.parents.length > 1 ? 'Detach from all parents' : 'Detach from parent', disabled: !n.parents.length, run: () => detach(id) },
    ...(!n.parents.length && id !== main ? [{ text: 'Make this the starting note', run: () => makeStartingNote(id) }] : []),
    '-',
    { text: 'Delete note', hint: 'Del', danger: true, run: () => deleteNote(id) },
  ], x, y);
}
function edgeMenu({ p: parentId, c: childId, opposition }, x, y) {
  const key = tieKey(parentId, childId, opposition);
  const note = space.tieNotes?.[key];
  const describe = readOnly() ? [] : [{ text: note ? 'Edit description' : 'Describe this ' + (opposition ? 'opposition' : 'connection'), run: () => {
    const text = prompt(opposition ? 'Why do these notes oppose each other?' : 'Why does this note stem from that one?', note || '');
    if (text === null) return;
    checkpoint();
    space.tieNotes = space.tieNotes || {};
    if (text.trim()) space.tieNotes[key] = text.trim().slice(0, 1000);
    else delete space.tieNotes[key];
    if (!Object.keys(space.tieNotes).length) delete space.tieNotes;
    commit();
  } }];
  const heading = opposition ? label(parentId) + ' opposes ' + label(childId)
    : label(parentId) + ' → ' + label(childId);
  showMenu([
    { label: heading },
    ...(note ? [{ label: '“' + note + '”' }] : []),
    ...describe,
    ...(readOnly() ? [] : [opposition
      ? { text: 'Remove opposition', danger: true, run: () => setOpposition(parentId, childId, false) }
      : { text: 'Remove connection', danger: true, run: () => unlink(parentId, childId) }]),
  ], x, y);
}
function canvasMenu(x, y) {
  const w = toWorld(x, y);
  showMenu([
    ...(readOnly() ? [] : [{ text: 'New note here', run: () => createNote(w.x, w.y) }]),
    { text: 'Fit everything in view', hint: 'F', run: fit },
  ], x, y);
}

/* =====================================================================
   Spaces
   ===================================================================== */
const nameEl = $('#spaceName');
const renameDone = $('#renameDone');
const phoneRenaming = () => innerWidth <= 760 &&
  (document.activeElement === renameDone || (document.activeElement === nameEl && !nameEl.readOnly));
// One long-lived Web Lock per open space. The separate short store lock
// serializes saves without stopping another space from being edited.
const tabChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(STORE_KEY) : null;
let session = null;
function setWatching(on) {
  watching = on;
  if (!on && viewFolds.size) {
    viewFolds.clear();
    syncDom();
  }
  document.body.classList.toggle('watching', on);
  placePanel();
  nameEl.readOnly = readOnly();
  if (on) {
    hideMenu();
    chooseOpposition(null);
    if (gesture) endGesture(gesture, true);
    freshId = null;
    undoStack = []; redoStack = []; editingField = null;
    updateUndoButtons();
  }
  if (selectedId) fillPanel();
  // The startup backup-connect prompt stays hidden while watching and
  // appears once this tab holds the editor lock (js/backup.js).
  if (typeof refreshConnectPrompt === 'function') refreshConnectPrompt();
}
function leaveSpace() {
  const old = session;
  session = null;
  if (!old) return;
  old.wait?.abort();
  if (old.release) {
    // Space switches queue the outgoing save before entering the next view.
    navigator.locks.request(STORE_KEY, () => old.release?.());
  }
}
function enterSpace() {
  leaveSpace();
  const button = $('#takeOver');
  button.disabled = false;
  if (preview || !navigator.locks) {
    setWatching(false);
    return;
  }
  setWatching(true);
  session = { id: space.id };
  requestEditor(false);
}
async function requestEditor(takeOver) {
  const current = session;
  if (recovery || !current || current.busy || !watching) return;
  const button = $('#takeOver');
  current.busy = true;
  button.disabled = true;
  const controller = current.wait = new AbortController();
  current.ticket = takeOver ? uid() : null;
  const timeout = takeOver && setTimeout(() => controller.abort(), 6000);
  try {
    const request = navigator.locks.request(STORE_KEY + ':' + current.id,
      takeOver ? { signal: controller.signal } : { ifAvailable: true }, async lock => {
        if (!lock || session !== current) return;
        clearTimeout(timeout);
        current.ticket = null;
        current.handoff = false;
        const held = new Promise(resolve => { current.release = resolve; });
        // Read the outgoing editor's final save before unfreezing the fields.
        await saveNow();
        if (session !== current) return;
        setWatching(false);
        await held;
      });
    if (takeOver) {
      if (tabChannel) tabChannel.postMessage({ take: current.id, ticket: current.ticket });
      else signalTab('.take.' + current.ticket, current.id);
    }
    await request;
    if (current.release && !current.handoff) tabChannel?.postMessage({ free: current.id });
  } catch (e) {
    if (session === current) toast('Could not switch editors. Open the other tab, then try again.');
  } finally {
    clearTimeout(timeout);
    current.busy = false;
    current.ticket = null;
    current.release = null;
    if (session === current) button.disabled = false;
  }
}
$('#takeOver').onclick = () => requestEditor(true);
function signalTab(suffix, value) {
  const key = STORE_KEY + suffix;
  try {
    localStorage.setItem(key, value);
    localStorage.removeItem(key);
  } catch (_) { /* No receipt means the old editor keeps its lock. */ }
}
// A Web Lock can change hands before the browser publishes the final save to
// the next tab. Send a marker through the same ordered storage event stream.
function confirmDelivery(ticket) {
  return new Promise(resolve => {
    function finish(ok) {
      clearTimeout(timeout);
      removeEventListener('storage', receipt);
      resolve(ok);
    }
    function receipt(e) {
      if (e.key === STORE_KEY + '.seen' && e.newValue === ticket) finish(true);
    }
    const timeout = setTimeout(() => finish(false), 4500);
    addEventListener('storage', receipt);
    signalTab('.ready', ticket);
  });
}
async function tabMessage(data) {
  // Another tab saved to IndexedDB (board #612): merge/follow it. A
  // save that changes nothing here persists nothing, so this cannot loop.
  if (data.saved) {
    if (!starting && !recovery) saveNow().then(() => {
      if (!searchPanel.hidden && !preview) findNotes(matches[activeMatch]);
    });
    return;
  }
  const current = session;
  if (!current) return;
  if (data.take === current.id && archiving) {
    setTimeout(() => tabMessage(data), 50);
    return;
  }
  if (data.free === current.id && watching) requestEditor(false);
  if (data.take !== current.id || watching || !current.release) return;
  document.activeElement?.blur();
  discardFreshIfBlank();
  const saved = saveNow();
  setWatching(true);
  if (!await saved || session !== current || (data.ticket && !await confirmDelivery(data.ticket))) {
    if (session === current) setWatching(false);
    return;
  }
  if (session !== current) return;
  current.handoff = true;
  current.release();
}
tabChannel?.addEventListener('message', e => tabMessage(e.data));
addEventListener('storage', e => {
  // Another tab journaled on pagehide (board #624): adopt its records.
  if (e.key === STORE_KEY || e.key === null || (e.newValue && e.key?.startsWith(STORE_KEY + '.journal.'))) saveNow().then(() => {
    if (!searchPanel.hidden && !preview) findNotes(matches[activeMatch]);
  });
  if (e.key === STORE_KEY + '.take' && e.newValue) tabMessage({ take: e.newValue });
  const request = STORE_KEY + '.take.';
  if (e.key?.startsWith(request) && e.newValue) tabMessage({ take: e.newValue, ticket: e.key.slice(request.length) });
  if (e.key === STORE_KEY + '.ready' && e.newValue && e.newValue === session?.ticket) {
    signalTab('.seen', e.newValue);
  }
});
addEventListener('focus', () => { if (watching) requestEditor(false); });
addEventListener('pagehide', () => {
  // A closing page may disappear before another async lock callback runs.
  // saveNow starts the IndexedDB transaction on the cached connection
  // (board #612); the debounced save and visibilitychange handler have
  // normally persisted already, so this is the last-chance flush.
  clearTimeout(saveTimer);
  if (!readOnly()) {
    store.views[space.id] = { ...view };
    journalStore();
    saveNow();
  }
  session?.release?.();
  session?.wait?.abort();
  session = null;
});
addEventListener('pageshow', e => { if (e.persisted) enterSpace(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !readOnly()) {
    store.views[space.id] = { ...view };
    journalStore();
    saveNow();
  }
  if (!document.hidden && watching) requestEditor(false);
});

nameEl.addEventListener('input', () => {
  if (readOnly()) return;
  beginFieldEdit(nameEl);
  space.name = nameEl.value;
  space.updated = Date.now();
  document.title = (space.name || 'Untitled') + ' — Arbor';
  updateUndoButtons();
  save(true);
});
nameEl.addEventListener('blur', endFieldEdit);
$('#renameField').addEventListener('keydown', e => {
  if (e.key !== 'Escape' && !(e.key === 'Enter' && e.target === nameEl)) return;
  if (phoneRenaming()) e.stopPropagation();   // leave an open note or selection alone
  if (!e.isComposing) e.target.blur();
});
renameDone.onmousedown = e => e.preventDefault();   // keep focus through the click
renameDone.onclick = () => { nameEl.blur(); renameDone.blur(); };
nameEl.addEventListener('blur', () => {
  if (readOnly() || nameEl.value.trim()) return;
  space.name = nameEl.value = 'Untitled space';
  document.title = space.name + ' — Arbor';
  updateUndoButtons();
  save();
});
