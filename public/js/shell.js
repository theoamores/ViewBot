import { $, $$, channel, events, guild, newerThan, picker, root, setPref, store } from './core.js';

// --- Fenêtres
document.addEventListener('click', (e) => {
  const open = e.target.closest('[data-open]');
  if (open) openPanel(open.dataset.open);
  if (e.target.closest('dialog.panel [data-close]') || e.target.matches('dialog.panel')) {
    // Un clic sur le fond a pour cible la fenêtre elle-même, hors de son cadre.
    const box = e.target.getBoundingClientRect();
    const inside = e.target.matches('dialog') && e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (!inside) e.target.closest('dialog').close();
  }
});
function openPanel(id) {
  const panel = document.getElementById(id);
  if (panel.open) return;
  panel.showModal();
  if (id === 'palette') { search.value = ''; suggest(); search.focus(); }
}

// --- Réglages
for (const input of $$('[data-pref]')) {
  input.checked = root.dataset[input.dataset.pref] === input.value;
  input.addEventListener('change', () => setPref(input.dataset.pref, input.value));
}
const reading = $('[data-focus]:not(html)');
function setReading(on) {
  setPref('focus', on ? 'on' : 'off');
  if (!reading) return;
  reading.setAttribute('aria-pressed', String(on));
  reading.textContent = on ? 'Quitter la lecture seule' : 'Lecture seule';
}
// Le mode lecture n'existe que dans un salon : ailleurs, le menu doit rester accessible.
if (reading) setReading(root.dataset.focus === 'on');
else root.dataset.focus = 'off';
reading?.addEventListener('click', () => setReading(root.dataset.focus !== 'on'));

const menu = $('[data-menu]');
const side = $('.side');
function toggleMenu(open) {
  document.body.classList.toggle('nav-open', open);
  menu?.setAttribute('aria-expanded', String(open));
  if (open) $('a, summary, button', side).focus();
}
menu?.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(true); });
document.addEventListener('click', (e) => { if (document.body.classList.contains('nav-open') && !side.contains(e.target)) toggleMenu(false); });
const dates = $('[data-rail]');
dates?.addEventListener('click', () => dates.setAttribute('aria-expanded', String(document.body.classList.toggle('rail-open'))));

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!$('dialog[open]')) openPanel('palette'); }
  if (e.key === 'Escape' && document.body.classList.contains('nav-open')) { toggleMenu(false); menu.focus(); }
});

// --- Aller à
const search = $('#palette input');
const results = picker($('#palette-list'), search, (it) => { location.href = it.href; });
let asked = 0;
async function suggest() {
  const q = search.value.trim();
  const turn = ++asked;
  const found = await fetch(`/g/${guild}/find?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({ channels: [], members: [] }));
  if (turn !== asked) return;
  results.show([
    ...found.channels.map((c) => ({ label: c.name, kind: c.parent ? `fil de ${c.parent}` : 'salon', href: `/g/${guild}/c/${c.id}` })),
    ...found.members.map((m) => ({ label: m.name, kind: 'membre', href: `/g/${guild}/u/${m.id}` })),
    { label: q ? `Chercher « ${q} » dans les messages` : 'Recherche avancée', kind: 'recherche', href: `/g/${guild}/search?q=${encodeURIComponent(q)}` },
  ]);
}
search.addEventListener('input', suggest);
search.addEventListener('keydown', (e) => results.key(e));

// --- Catégories repliées
const closed = new Set(store.get(`vb:closed:${guild}`, []));
for (const g of $$('[data-group]')) {
  g.open = !closed.has(g.dataset.group) || !!$('[aria-current]', g);
  $('summary', g).addEventListener('click', () => {
    if (g.open) closed.add(g.dataset.group); else closed.delete(g.dataset.group);
    store.set(`vb:closed:${guild}`, [...closed]);
  });
}

// --- Favoris
const favKey = `vb:fav:${guild}`;
const favBox = $('.favorites');
function showFavorites() {
  const copies = store.get(favKey, []).map((id) => $(`.group:not(.favorites) .chan[data-id="${id}"]`)?.closest('li').cloneNode(true)).filter(Boolean);
  $('ul', favBox).replaceChildren(...copies);
  // Un seul lien « page actuelle » : celui de la liste complète.
  $$('[aria-current]', favBox).forEach((a) => a.removeAttribute('aria-current'));
  favBox.hidden = !copies.length;
}
const star = $('[data-star]');
function showStar() {
  const on = store.get(favKey, []).includes(star.dataset.star);
  star.setAttribute('aria-pressed', String(on));
  star.title = on ? 'Retirer des favoris' : 'Mettre en favori';
}
star?.addEventListener('click', () => {
  const list = store.get(favKey, []);
  const id = star.dataset.star;
  store.set(favKey, list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  showStar();
  showFavorites();
  showUnread();
});
if (star) showStar();
showFavorites();
$('.channels .chan[aria-current]')?.scrollIntoView({ block: 'center' });

// --- Non lus
const seenKey = `vb:seen:${guild}`;
/** Dernier message lu ici avant l'ouverture de cette page. */
export const seenBefore = channel ? store.get(seenKey, {})[channel] : null;
export function markSeen(id, last) {
  const seen = store.get(seenKey, {});
  if (last && newerThan(last, seen[id])) { seen[id] = last; store.set(seenKey, seen); }
}
function showUnread() {
  const seen = store.get(seenKey, {});
  const unread = new Set();
  let fresh = false;
  for (const a of $$('.chan[data-id]')) {
    const { id, latest } = a.dataset;
    // Premier passage : ce qui est déjà archivé compte comme lu.
    if (latest && !seen[id]) { seen[id] = latest; fresh = true; }
    const on = !!latest && newerThan(latest, seen[id]) && id !== channel;
    if (on) unread.add(id);
    a.classList.toggle('unread', on);
    $('.news-label', a).hidden = !on;
  }
  if (fresh) store.set(seenKey, seen);
  for (const a of $$('[data-inbox]')) $('.new-badge', a).hidden = !unread.has(a.dataset.inbox);
  const count = $('.unread-count');
  if (count) count.textContent = unread.size ? `${unread.size} ${unread.size > 1 ? 'salons ont' : 'salon a'} du nouveau pour toi.` : 'Tu es à jour.';
  const all = $('.read-all');
  if (all) all.hidden = !unread.size;
}
showUnread();
window.addEventListener('storage', (e) => { if (e.key === seenKey) showUnread(); });
$('.read-all')?.addEventListener('click', () => {
  for (const a of $$('.chan[data-latest]')) markSeen(a.dataset.id, a.dataset.latest);
  showUnread();
});

events.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.action !== 'create') return;
  for (const link of $$(`.chan[data-id="${m.channel}"]`)) {
    if (!link.dataset.latest) markSeen(m.channel, '1');
    if (newerThan(m.ids[0], link.dataset.latest)) link.dataset.latest = m.ids[0];
  }
  showUnread();
});
events.addEventListener('scan', (e) => {
  const s = JSON.parse(e.data).find((g) => g.id === guild);
  if (!s) return;
  $('.scan').dataset.busy = s.busy;
  $('.scan-text').textContent = s.busy ? `Scan : ${s.done} salons sur ${s.total}` : 'À jour, en direct';
  const bar = $('.scan progress');
  bar.max = s.total || 1;
  bar.value = s.done;
});
