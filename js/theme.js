'use strict';

// Set the theme before anything is drawn: the saved choice, or else the system's.
// Spaces live in IndexedDB (board #612), so this reads the small theme
// mirror written on every save, falling back to a pre-#612 store.
try {
  const saved = JSON.parse(localStorage.getItem('arbor.theme.v1'))
    || JSON.parse(localStorage.getItem('arbor.store.v1')) || {};
  const t = saved.spaceThemes?.[saved.currentId] || saved.theme;
  document.documentElement.dataset.theme = t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
} catch (e) { document.documentElement.dataset.theme = 'light'; }
