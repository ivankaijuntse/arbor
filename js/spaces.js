// Spaces menu, sharing, opening files/links, example, keyboard.
// Loaded in order by index.html; top-level names are shared across
// js/*.js (one scope, split by section). See NOTES.md Code map.
'use strict';

function openSpacesMenu() {
  const r = $('#topbar').getBoundingClientRect();
  const canFile = !readOnly();
  const spaceItem = (id, indent) => {
    const s = store.spaces[id], c = Object.keys(s.nodes).length;
    return { text: s.name || 'Untitled space', hint: c + (c === 1 ? ' note' : ' notes'),
             current: id === space.id && !preview, indent, run: () => switchSpace(id),
             ...(canFile ? { dragSpace: id, onDrop: dragId => fileSpaceIn(dragId, store.spaceFolders[id] || null) } : {}) };
  };
  const unfiled = store.order.filter(id => !store.folders.some(f => f.id === store.spaceFolders[id]));
  const currentFolder = preview ? null : store.spaceFolders[space.id];
  showMenu([
    { label: 'Spaces', ...(canFile ? { onDrop: id => fileSpaceIn(id, null) } : {}) },
    ...unfiled.map(id => spaceItem(id, false)),
    ...store.folders.flatMap(folder => {
      const ids = store.order.filter(id => store.spaceFolders[id] === folder.id);
      return [
        { text: folder.name, icon: 'tree', className: 'folder-head',
          ...(canFile ? { onDrop: id => fileSpaceIn(id, folder.id) } : {}),
          run: () => folderMenu(folder, r.left, r.bottom + 6) },
        ...ids.map(id => spaceItem(id, true)),
      ];
    }),
    '-',
    { text: '＋ New space', run: () => {
      pendingEdits();
      const s = newSpace('New inquiry');
      store.spaces[s.id] = s; store.order.push(s.id);
      if (currentFolder) store.spaceFolders[s.id] = currentFolder;
      switchSpace(s.id);
      nameEl.focus(); nameEl.select();
    } },
    ...(readOnly() ? [] : [{ text: '＋ New folder', run: newFolder }]),
    { text: 'Open a file', run: () => { fileInput.value = ''; fileInput.click(); } },
    ...(preview ? [] : [{ text: 'Version history', run: openHistory }]),
    ...(preview ? [] : [{ text: 'Recently Deleted', run: openTrash }]),
    { text: 'Space statistics', run: openStats },
    { text: minimapOn ? 'Hide minimap' : 'Show minimap', run: () => {
      minimapOn = !minimapOn;
      try { localStorage.setItem('arbor.minimap', minimapOn ? '1' : '0'); } catch (_) {}
      drawMinimap();
    } },
    { text: 'Present', run: startPresent },
    { text: privacyOn ? 'Privacy mode off' : 'Privacy mode', run: () => setPrivacy(!privacyOn) },
    { text: 'Export as Markdown', run: () => downloadBlob(new Blob([exportMarkdown()], { type: 'text/markdown' }), exportBase() + '.md') },
    { text: 'Export as SVG', run: () => { const svg = exportSvg(); if (svg) downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), exportBase() + '.svg'); else toast('Add a note first.'); } },
    { text: 'Export as PNG', run: () => exportPng().catch(() => toast('Could not export this space as PNG.')) },
    '-',
    ...backupMenuItems(),
    ...(readOnly() ? [] : [{ text: 'Delete this space', danger: true, run: deleteSpace }]),
  ], r.left, r.bottom + 6);
}
$('#spacesBtn').onclick = () => {
  if (menu.classList.contains('open')) { hideMenu(); return; }
  openSpacesMenu();
};

function switchSpace(id) {
  if (!store.spaces[id]) return;
  if (id === space.id && !preview) return;
  discardFreshIfBlank();
  closePanel(true);
  if (preview) { setPreviewMode(false); clearShareHash(); }
  else saveNow();
  store.currentId = id;
  space = store.spaces[id];
  loadSpaceView();
}
async function deleteSpace() {
  if (!editable()) return;
  const c = Object.keys(space.nodes).length;
  if (!confirm(`Move “${space.name}” and its ${c} note${c === 1 ? '' : 's'} to Recently Deleted for 30 days?`)) return;
  if (!await archiveDeletion(null)) return;
  pendingEdits();
  const id = space.id;
  closePanel(true);
  delete store.spaces[id];
  store.order = store.order.filter(x => x !== id);
  delete store.views[id];
  delete store.autoTidy[id];
  delete store.spaceThemes[id];
  delete store.spaceFolders[id];
  if (!store.order.length) { const s = newSpace('First inquiry'); store.spaces[s.id] = s; store.order.push(s.id); }
  store.currentId = store.order[0];
  space = store.spaces[store.currentId];
  loadSpaceView();
  saveNow();
}
function loadSpaceView() {
  if (typeof presenting !== 'undefined' && presenting) stopPresent();
  viewFolds.clear();
  closeSearch();
  focusRange.value = '1';
  focusHide.checked = false;
  applyTheme();
  cancelCut();
  chooseOpposition(null);
  for (const e of els.values()) e.g.remove();
  for (const e of edgeEls.values()) e.g.remove();
  els.clear(); edgeEls.clear(); disp.clear();
  undoStack = []; redoStack = []; editingField = null;
  selectedId = null; freshId = null;
  picked.clear(); updatePickBar();
  nameEl.value = space.name;
  document.title = (space.name || 'Untitled') + ' — Arbor';
  enterSpace();
  syncDom();
  syncPositions();
  const v = store.views[space.id];
  if (v) { view.x = v.x; view.y = v.y; view.k = v.k; draw(); } else fit();
  updateAutoTidySwitch();
  if (!preview) saveNow();
}

/* =====================================================================
   Sharing by link or file
   ===================================================================== */
const shareBackdrop = $('#shareBackdrop'), protectShare = $('#protectShare');
let shareSnapshot, shareFile, shareJob = 0, protectedPreview = false;

$('#shareBtn').onclick = () => {
  discardFreshIfBlank();
  if (!Object.keys(space.nodes).length) return;
  // Both outputs describe the same moment, even if another tab edits during setup.
  shareSnapshot = SpaceCodec.encode(space).space;
  $('#shareTitle').textContent = `Share “${space.name || 'Untitled space'}”`;
  const settings = shareSnapshot.settings;
  $('#shareSettings').textContent = `Included in both · ${settings.theme === 'dark' ? 'Dark' : 'Light'} mode · Auto tidy ${settings.autoTidy ? 'on' : 'off'}`;
  if (hasCollapsed(space)) $('#shareSettings').textContent += ' · Recipients can expand collapsed branches and read all hidden notes.';
  protectShare.checked = protectedPreview;
  resetShareMode();
};
function clearShareFields() {
  shareJob++;
  shareFile = null;
  $('#shareLink').value = $('#sharePassword').value = $('#confirmPassword').value = '';
  $('#downloadBtn').title = $('#protectStatus').textContent = '';
  $('#copyLinkBtn').disabled = $('#downloadBtn').disabled = true;
  $('#shareOutputs').hidden = true;
  $('#sharePassword').disabled = $('#confirmPassword').disabled = $('#encryptBtn').disabled = false;
}
function resetShareMode() {
  clearShareFields();
  $('#plainNotice').hidden = protectShare.checked;
  $('#protectedNotice').hidden = $('#sharePasswords').hidden = !protectShare.checked;
  if (!protectShare.checked) return prepareShare();
  showShareDialog();
  $('#sharePassword').focus();
}
function showShareDialog() {
  shareBackdrop.classList.add('open');
  if (!shareBackdrop.open) shareBackdrop.showModal();
}
protectShare.onchange = resetShareMode;
$('#encryptBtn').onclick = () => {
  const password = $('#sharePassword').value;
  if (Array.from(password.trim()).length < 12) {
    $('#protectStatus').textContent = 'Use at least 12 characters, excluding spaces at the ends.';
    $('#sharePassword').focus();
  } else if (password !== $('#confirmPassword').value) {
    $('#protectStatus').textContent = 'The passwords don’t match.';
    $('#confirmPassword').focus();
  } else {
    $('#protectStatus').textContent = 'Encrypting…';
    $('#sharePassword').disabled = $('#confirmPassword').disabled = $('#encryptBtn').disabled = true;
    prepareShare(password);
  }
};
$('#sharePasswords').onkeydown = e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  if (e.target === $('#sharePassword')) $('#confirmPassword').focus();
  else $('#encryptBtn').click();
};
async function prepareShare(password) {
  const snapshot = shareSnapshot, job = ++shareJob;
  const locked = password !== undefined;
  let link = '', linkError, file;
  try {
    file = locked ? await protectedFile(snapshot, password) : await SpaceCodec.toFile(snapshot);
  } catch (_) {
    if (job !== shareJob) return;
    if (!locked) { closeShare(); toast('Could not prepare this space for sharing.'); return; }
    clearShareFields();
    $('#protectStatus').textContent = 'Could not encrypt this space. Try again in a modern browser over HTTPS.';
    $('#sharePassword').focus();
    return;
  }
  if (job !== shareJob) return;
  try { link = await SpaceCodec.toLink(snapshot, shareBase(), password); }
  catch (e) { linkError = e instanceof LinkSizeError ? e.message : 'Could not make a link. Download the file instead.'; }
  if (job !== shareJob) return;
  shareFile = file;
  $('#sharePassword').value = $('#confirmPassword').value = '';
  $('#sharePasswords').hidden = true;
  $('#shareOutputs').hidden = false;
  const count = Object.keys(snapshot.nodes).length;
  const input = $('#shareLink'), meta = $('#shareMeta'), long = link.length > 8000;
  input.value = link;
  input.disabled = $('#copyLinkBtn').disabled = !link;
  meta.textContent = `${count} note${count === 1 ? '' : 's'} · ${link.length.toLocaleString()} characters` +
    (long ? ' — some chat and email apps cut off very long links. If it won’t open for someone, send it as a file instead.' : '');
  if (!link) meta.textContent = linkError;
  meta.classList.toggle('warn', long || !link);
  $('#copyLinkBtn').textContent = 'Copy link';
  $('#downloadBtn').textContent = 'Download file';
  $('#downloadBtn').disabled = false;
  $('#downloadBtn').title = 'Save as “' + file.name + '”';
  showShareDialog();
  if (link) { input.focus(); input.select(); }
  else $('#downloadBtn').focus();
}
$('#copyLinkBtn').onclick = async () => {
  const input = $('#shareLink'), job = shareJob;
  try { await navigator.clipboard.writeText(input.value); }
  catch (_) {
    if (job !== shareJob) return;
    input.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch (_) {}
    if (!copied) {
      $('#shareMeta').textContent = 'Could not copy. Copy the selected link manually.';
      $('#shareMeta').classList.add('warn');
      return;
    }
  }
  if (job === shareJob) $('#copyLinkBtn').textContent = 'Copied';
};
$('#downloadBtn').onclick = () => {
  if (!shareFile) return;
  const { blob, name } = shareFile;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('#downloadBtn').textContent = 'Downloaded';
};
function closeShare() {
  shareBackdrop.close();
  shareBackdrop.classList.remove('open');
  shareSnapshot = null;
  clearShareFields();
}
$('#shareClose').onclick = closeShare;
shareBackdrop.oncancel = e => { e.preventDefault(); closeShare(); };
shareBackdrop.addEventListener('pointerdown', e => { if (e.target === shareBackdrop) closeShare(); });

const unlockDialog = $('#unlockDialog'), unlockPassword = $('#unlockPassword');
let pendingUnlock = null;
function finishUnlock(bytes = null) {
  if (!pendingUnlock) return;
  const { resolve } = pendingUnlock;
  pendingUnlock = null;
  unlockPassword.value = '';
  unlockDialog.close();
  resolve(bytes);
}
function requestUnlock(bytes, type) {
  requireCrypto();
  if (bytes.length <= SEALED_OVERHEAD) throw new Error('This protected share is incomplete.');
  if (bytes[0] !== 1) throw new Error('Unknown protected share version.');
  closeShare();
  finishUnlock();
  return new Promise(resolve => {
    pendingUnlock = { bytes, type, resolve };
    $('#unlockStatus').textContent = '';
    unlockPassword.disabled = $('#unlockBtn').disabled = false;
    unlockDialog.showModal();
    unlockPassword.focus();
  });
}
$('#cancelUnlock').onclick = () => finishUnlock();
unlockDialog.oncancel = e => { e.preventDefault(); finishUnlock(); };
unlockPassword.onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) $('#unlockBtn').click();
};
$('#unlockBtn').onclick = async () => {
  const task = pendingUnlock, password = unlockPassword.value;
  if (!password) { unlockPassword.focus(); return; }
  unlockPassword.value = '';
  unlockPassword.disabled = $('#unlockBtn').disabled = true;
  $('#unlockStatus').textContent = 'Unlocking…';
  try {
    const { key, params } = await shareCipher(task.bytes, password, task.type);
    const plain = await crypto.subtle.decrypt(params, key, task.bytes.subarray(SEALED_HEADER));
    if (pendingUnlock === task) finishUnlock(new Uint8Array(plain));
  } catch (_) {
    if (pendingUnlock !== task) return;
    $('#unlockStatus').textContent = 'Incorrect password or damaged share. Try again.';
    unlockPassword.disabled = $('#unlockBtn').disabled = false;
    unlockPassword.focus();
  }
};

let historyPreview = false;
function setPreviewMode(on, kind = 'space', locked = false) {
  cancelPanelDrag?.();
  previewPanel = on ? { panelPos: store.panelPos, panelSizes: { ...store.panelSizes } } : null;
  preview = on;
  protectedPreview = on && locked;
  historyPreview = on && kind === 'history';
  $('#saveCopyBtn').textContent = historyPreview ? 'Restore copy' : 'Save a copy';
  document.body.classList.toggle('previewing', on);
  placePanel();
  nameEl.readOnly = on;
  $('#previewKind').textContent = historyPreview ? 'Earlier version:' : kind === 'file' ? 'Opened file:' : 'Shared space:';
  $('#previewName').textContent = on ? (space.name || 'Untitled space') : '';
  updateBackupStatus();
}
function clearShareHash() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
/** Show a shared space (from a link or a file) as a read-only preview. */
function showShared(shared, kind, locked = false) {
  closeShare();
  discardFreshIfBlank();
  closePanel(true);
  if (!preview) saveNow();
  space = shared;
  if (shared.needsTidy) for (const n of Object.values(shared.nodes)) if (!n.parents.length) tidyPositions(n.id);
  setPreviewMode(true, kind, locked);
  loadSpaceView();
}
async function openSharedLink(url) {
  let shared;
  try { shared = await SpaceCodec.fromLink(url, requestUnlock); }
  catch (e) { toast(e.message); }
  if (url !== location.hash || recovery) return false;
  if (!shared) { clearShareHash(); return false; }
  showShared(shared, 'link', url.startsWith('#s=e'));
  return true;
}
async function openSharedFile(file) {
  let shared, locked = false;
  try {
    let obj = await SpaceCodec.readFile(file);
    if (obj && obj.format === BACKUP_FORMAT) { restoreBackup(obj); return; }
    if (obj?.format === SEALED_FILE) {
      locked = true;
      let bytes = obj.bytes;
      if (!bytes) {
        try { bytes = unb64url(obj.data); }   // older JSON envelope
        catch (_) { throw new Error('This protected file is damaged.'); }
      }
      const plain = await requestUnlock(bytes, 'file');
      if (!plain) return;
      try {
        if (plain[0] === 0x42) {   // 'B': protected backup
          const payload = plain[1] ? await expandBytes(plain.subarray(2), 64 * 1024 * 1024) : plain.subarray(2);
          restoreBackup(decodeBackupPayload(payload));
          return;
        }
        obj = plain[0] === 0x7b ? JSON.parse(new TextDecoder().decode(plain))   // older JSON payload
          : decodeSpacePayload(plain[0] ? await expandBytes(plain.subarray(1), 64 * 1024 * 1024) : plain.subarray(1));
      } catch (_) { throw new Error('This protected file is damaged.'); }
    }
    shared = SpaceCodec.importSpace(obj);
  }
  catch (e) { toast(`Could not open “${file.name}”: ${e.message}`); return; }
  clearShareHash();
  showShared(shared, 'file', locked);
}
const fileInput = $('#fileInput');
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) openSharedFile(file);
});

// Drop a file anywhere on the page to open it.
let dragDepth = 0;
const draggingFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', e => { if (!draggingFiles(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('file-over'); });
addEventListener('dragover', e => { if (draggingFiles(e)) e.preventDefault(); });
addEventListener('dragleave', e => { if (!draggingFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('file-over'); } });
addEventListener('drop', e => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('file-over');
  if (recovery || historyDialog.open || trashDialog.open || unlockDialog.open) return;
  const file = e.dataTransfer.files[0];
  if (file) openSharedFile(file);
});

$('#saveCopyBtn').onclick = () => {
  pendingEdits();
  const copy = normalizeSpace(JSON.parse(JSON.stringify(space)));
  copy.id = uid();
  copy.created = copy.updated = Date.now();
  if (historyPreview) copy.name += ' (restored)';
  else if (Object.values(store.spaces).some(s => s.name === copy.name)) copy.name += ' (shared copy)';
  store.spaces[copy.id] = copy;
  importSettings(copy.id, space.settings);
  store.order.push(copy.id);
  store.currentId = copy.id;
  store.views[copy.id] = { x: view.x, y: view.y, k: view.k };
  closePanel(true);
  setPreviewMode(false);
  clearShareHash();
  space = copy;
  loadSpaceView();
  scheduleBackup();
  saveNow().then(ok => { if (ok) toast(`Saved “${copy.name}” to your spaces. It's yours to edit now.`); });
};
$('#closePreviewBtn').onclick = () => {
  closePanel(true);
  setPreviewMode(false);
  clearShareHash();
  space = store.spaces[store.currentId];
  loadSpaceView();
};
addEventListener('hashchange', () => {
  if (starting || recovery) return;
  finishUnlock();
  if (location.hash.startsWith(SpaceCodec.LINK_PREFIX)) openSharedLink(location.hash);
});

/* =====================================================================
   Example
   ===================================================================== */
$('#loadExample').onclick = () => {
  if (!editable()) return;
  checkpoint();
  const add = (title, text, ...parents) => {
    const n = { id: uid(), title, text, parents, children: [], x: 0, y: 0, created: Date.now() };
    space.nodes[n.id] = n;
    for (const p of parents) N(p).children.push(n.id);
    return n.id;
  };
  const root = add('What is knowledge?', 'The guiding question. What separates knowing that p from merely believing it, or from guessing correctly?');
  space.rootId = root;
  const jtb = add('Justified true belief', 'The classical analysis: S knows that p if and only if p is true, S believes p, and S is justified in believing p.', root);
  const g = add('Gettier cases', 'Counterexamples in which someone has a justified true belief that is true only by luck. Intuitively, that is not knowledge.', jtb);
  add('No false lemmas', 'Add a fourth condition: the justification must not rest on any false belief.', g);
  const rel = add('Reliabilism', 'Swap internal justification for belief formed by a reliable process.', g);
  const vir = add('Virtue epistemology', 'Knowledge is true belief whose truth comes from the believer’s cognitive competence.', g);
  add('Safety condition', 'A belief is safe if it could not easily have been false. Both reliabilists and virtue theorists lean on some such modal condition.', rel, vir);
  space.oppositions.push([rel, vir]);   // rival accounts of the same condition
  add('Infallibilism', 'Raise the bar: justification must guarantee truth. The worry is that this leaves us knowing almost nothing.', jtb);
  add('Knowledge first', 'Perhaps knowledge cannot be analysed at all. Treat it as basic, and explain belief and evidence in terms of it.', root);
  add('Pragmatist account', 'Knowledge as warranted assertibility: whatever survives inquiry and guides successful action.', root);
  const sk = add('Skepticism', 'We cannot rule out radical deception, so perhaps we know nothing about the external world.', root);
  add('“Here is one hand”', 'Moore: I am more certain that I have hands than I am of any premise in the skeptic’s argument.', sk);
  add('Contextualism', '“Knows” shifts with conversational standards. The skeptic raises the standards without refuting everyday knowledge.', sk);
  tidyPositions(root);
  commit();
  fit();
};

/* =====================================================================
   Keyboard, help, toast
   ===================================================================== */
document.addEventListener('keydown', e => {
  if (recovery || historyDialog.open || trashDialog.open || unlockDialog.open || shareBackdrop.open) return;
  if (cancelPanelDrag && e.key === 'Escape') { e.preventDefault(); cancelPanelDrag(); return; }
  if (gesture?.mode === 'cut') {
    if (e.key === 'Escape') cancelCut();
    return;
  }
  const typing = e.target instanceof Element && e.target.matches('input, textarea, select');
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearch();
    return;
  }
  if (!searchPanel.hidden) {
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closeSearch(true); }
    return;
  }
  if (e.key === 'Escape') {
    if (menu.classList.contains('open')) hideMenu();
    else if (opposeSource) chooseOpposition(null);
    else if (picked.size) setPicked([]);
    else if (selectedId) closePanel();
    return;
  }
  if (typing) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && (picked.size || selectedId)) { e.preventDefault(); deleteNotes(actingOn()); }
  else if (mod && e.key.toLowerCase() === 'c' && actingOn().length && !String(getSelection())) {
    e.preventDefault();
    const k = actingOn().length;
    copyNotes(actingOn());
    toast((k === 1 ? 'Copied the note.' : `Copied ${k} notes.`) + ' Paste with Ctrl+V where the pointer is.');
  }
  else if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); paste(); }
  else if (!mod && e.key.toLowerCase() === 'f') fit();
  else if (!mod && e.key.toLowerCase() === 't' && selectedId) tidy(selectedId);
  else if (!mod && (e.key === '+' || e.key === '=')) zoomAt(visibleWidth() / 2, innerHeight / 2, 1.25);
  else if (!mod && e.key === '-') zoomAt(visibleWidth() / 2, innerHeight / 2, 0.8);
});

function setHelp(hidden) {
  store.helpHidden = hidden;
  $('#help').style.display = hidden ? 'none' : '';
  $('#helpToggle').style.display = hidden ? 'inline-flex' : 'none';
  save();
}
$('#autoTidyBtn').onclick = () => {
  if (!editable()) return;
  pendingEdits();
  if (store.autoTidy[space.id]) {
    delete store.autoTidy[space.id];
    toast('Auto tidy is off. Notes stay where you put them.');
  } else {
    store.autoTidy[space.id] = true;
    discardFreshIfBlank();
    checkpoint();
    runTidy();
    commit();
    toast('Auto tidy is on for this space: it re-tidies after every change.');
  }
  updateAutoTidySwitch();
  saveNow();
  scheduleBackup();
};
