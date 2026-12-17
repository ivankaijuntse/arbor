'use strict';

// Set the theme before anything is drawn: the saved choice, or else the system's.
try {
  const saved = JSON.parse(localStorage.getItem('arbor.store.v1')) || {};
  const t = saved.spaceThemes?.[saved.currentId] || saved.theme;
  document.documentElement.dataset.theme = t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
} catch (e) { document.documentElement.dataset.theme = 'light'; }
