// Chargé avant l'affichage pour éviter un flash du mauvais thème.
{
  const defaults = { theme: 'auto', size: 'm', density: 'large' };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('vb:prefs')) ?? {}; } catch { /* réglages illisibles */ }
  Object.assign(document.documentElement.dataset, defaults, saved);
}
