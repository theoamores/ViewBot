const { guild, channel } = document.body.dataset;
const scroll = document.querySelector('.scroll');

const menu = document.querySelector('.menu');
menu?.addEventListener('click', () => {
  menu.setAttribute('aria-expanded', String(document.body.classList.toggle('nav-open')));
});
document.querySelector('.chan[aria-current]')?.scrollIntoView({ block: 'center' });

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* stockage plein ou bloqué */ } },
};
/** Sans accents ni majuscules, en gardant la même longueur que le texte d'origine. */
const fold = (text) => text.split('').map((c) => (c.normalize('NFD')[0] ?? c).toLowerCase()[0]).join('');

// --- Réglages d'affichage
const root = document.documentElement;
for (const select of document.querySelectorAll('[data-pref]')) {
  select.value = root.dataset[select.dataset.pref];
  select.addEventListener('change', () => {
    root.dataset[select.dataset.pref] = select.value;
    store.set('vb:prefs', { theme: root.dataset.theme, size: root.dataset.size, density: root.dataset.density });
  });
}
const prefs = document.querySelector('.prefs');
document.addEventListener('click', (e) => { if (prefs?.open && !prefs.contains(e.target)) prefs.open = false; });

// --- Menu des salons : catégories repliées, filtre, non-lus
const links = [...document.querySelectorAll('.chan[data-id]')];
const groups = [...document.querySelectorAll('.group[data-group]')];
const closed = new Set(store.get(`vb:closed:${guild}`, []));
const filter = document.querySelector('.filter');
const restoreGroups = () => {
  for (const g of groups) g.open = !closed.has(g.dataset.group) || !!g.querySelector('[aria-current]');
};
restoreGroups();
for (const g of groups) {
  g.querySelector('summary').addEventListener('click', () => {
    if (filter.value) return;
    if (g.open) closed.add(g.dataset.group); else closed.delete(g.dataset.group);
    store.set(`vb:closed:${guild}`, [...closed]);
  });
}
function applyFilter() {
  const wanted = fold(filter.value.trim().replace(/^#/, ''));
  for (const a of links) a.hidden = !!wanted && !fold(a.querySelector('span').textContent).includes(wanted);
  document.querySelector('.home').hidden = !!wanted;
  for (const g of document.querySelectorAll('.group')) g.hidden = !!wanted && !g.querySelector('.chan:not([hidden])');
  document.querySelector('.filter-empty').hidden = !wanted || links.some((a) => !a.hidden);
  if (wanted) for (const g of groups) g.open = true;
  else restoreGroups();
}
filter?.addEventListener('input', applyFilter);
filter?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') links.find((a) => !a.hidden)?.click();
  if (e.key === 'Escape') { filter.value = ''; applyFilter(); filter.blur(); }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && filter) {
    e.preventDefault();
    document.body.classList.add('nav-open');
    filter.focus();
    filter.select();
  } else if (e.key === '/' && !e.target.closest('input, select, textarea')) {
    e.preventDefault();
    document.querySelector('.find input')?.focus();
  } else if (e.key === 'Escape' && prefs) prefs.open = false;
});

const seenKey = `vb:seen:${guild}`;
const newerThan = (a, b) => BigInt(a || 0) > BigInt(b || 0);
function markSeen(id, last) {
  const seen = store.get(seenKey, {});
  if (last && newerThan(last, seen[id])) { seen[id] = last; store.set(seenKey, seen); }
}
function showUnread() {
  const seen = store.get(seenKey, {});
  for (const a of links) {
    const { id, latest } = a.dataset;
    // Premier passage : ce qui est déjà archivé compte comme lu.
    if (latest && !seen[id]) markSeen(id, latest);
    a.classList.toggle('unread', !!seen[id] && newerThan(latest, seen[id]) && id !== channel);
  }
}
showUnread();
window.addEventListener('storage', (e) => { if (e.key === seenKey) showUnread(); });

// --- Mots trouvés surlignés dans les résultats
const list = document.querySelector('.results[data-terms]');
const terms = list ? fold(list.dataset.terms).match(/[\p{L}\p{N}_]+/gu) ?? [] : [];
if (terms.length) {
  const start = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${terms.sort((a, b) => b.length - a.length).join('|')})`, 'gu');
  for (const box of list.querySelectorAll('.text')) {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      for (const hit of [...fold(node.data).matchAll(start)].reverse()) {
        const range = document.createRange();
        range.setStart(node, hit.index);
        range.setEnd(node, hit.index + hit[0].length);
        range.surroundContents(document.createElement('mark'));
      }
    }
  }
}

// --- Images en grand
const viewer = document.createElement('dialog');
viewer.className = 'viewer';
viewer.setAttribute('aria-label', 'Image');
viewer.innerHTML = '<img alt=""><div><button type="button" data-step="-1">Précédente</button><button type="button" data-step="1">Suivante</button><a target="_blank" rel="noopener">Ouvrir l’original</a><button type="button" data-close>Fermer</button></div>';
document.body.append(viewer);
let shown;
function showImage(shot) {
  if (!shot) return;
  shown = shot;
  const img = viewer.querySelector('img');
  img.src = shot.href;
  img.alt = shot.querySelector('img').alt;
  viewer.querySelector('a').href = shot.href;
  if (!viewer.open) viewer.showModal();
}
const step = (n) => { const all = [...document.querySelectorAll('.shot')]; showImage(all[all.indexOf(shown) + n]); };
document.addEventListener('click', (e) => {
  const shot = e.target.closest('.shot');
  if (!shot || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  showImage(shot);
});
viewer.addEventListener('click', (e) => {
  if (e.target.dataset.step) step(Number(e.target.dataset.step));
  else if (e.target === viewer || 'close' in e.target.dataset) viewer.close();
});
viewer.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

async function fragment(url) {
  const res = await fetch(url, { headers: { 'x-fragment': '1' } });
  if (res.status === 401) location.href = '/login';
  if (!res.ok) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = await res.text();
  return { nodes: tpl.content, more: res.headers.get('x-more') === '1' };
}

const events = new EventSource('/events');
let lost = false;
events.addEventListener('scan', (e) => {
  const s = JSON.parse(e.data).find((g) => g.id === guild);
  const box = document.querySelector('.scan');
  if (!s || !box) return;
  box.dataset.busy = s.busy;
  box.querySelector('.scan-text').textContent = s.busy ? `Scan : ${s.done} / ${s.total} salons` : 'À jour, en direct';
  const bar = box.querySelector('progress');
  bar.max = s.total || 1;
  bar.value = s.done;
});

events.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  const link = m.action === 'create' && links.find((a) => a.dataset.id === m.channel);
  if (!link) return;
  if (!link.dataset.latest) markSeen(m.channel, '1');
  if (newerThan(m.ids[0], link.dataset.latest)) link.dataset.latest = m.ids[0];
  showUnread();
});

if (scroll) {
  const latest = document.querySelector('.latest');
  let waiting = 0;
  let live = scroll.dataset.live === '1';
  let hasOlder = true;
  let busyUp = false;
  let busyDown = false;
  let again = false;
  const entries = () => scroll.querySelectorAll('.entry');
  const nearBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
  const read = () => {
    const last = [...entries()].at(-1);
    if (live && last && nearBottom() && document.visibilityState === 'visible') { waiting = 0; markSeen(channel, last.dataset.id); }
    latest.hidden = live && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 500;
    latest.textContent = waiting ? `${waiting} nouveau${waiting > 1 ? 'x' : ''} message${waiting > 1 ? 's' : ''}` : 'Derniers messages';
  };
  latest.addEventListener('click', (e) => {
    if (!live) return; // la page doit être rechargée sur la fin du salon
    e.preventDefault();
    scroll.scrollTop = scroll.scrollHeight;
  });
  document.addEventListener('visibilitychange', read);
  const base = `/g/${guild}/c/${channel}/messages`;

  const target = scroll.querySelector('.target');
  if (target) target.scrollIntoView({ block: 'center' });
  else scroll.scrollTop = scroll.scrollHeight;

  async function older() {
    const first = entries()[0];
    if (busyUp || !hasOlder || !first) return;
    busyUp = true;
    try {
      const page = await fragment(`${base}?before=${first.dataset.id}`);
      if (!page) return;
      hasOlder = page.more;
      // Le jour en tête de liste est peut-être déjà ouvert dans la page qui arrive.
      const heading = scroll.querySelector('.day');
      const days = [...page.nodes.querySelectorAll('.day')];
      if (heading && days.at(-1)?.dataset.day === heading.dataset.day) heading.remove();
      const fromBottom = scroll.scrollHeight - scroll.scrollTop;
      scroll.prepend(page.nodes);
      scroll.scrollTop = scroll.scrollHeight - fromBottom;
    } finally { busyUp = false; }
  }

  async function newer() {
    if (busyDown) { again = true; return; }
    busyDown = true;
    try {
      do {
        again = false;
        const last = [...entries()].at(-1);
        const stick = live && nearBottom();
        const page = await fragment(`${base}?after=${last?.dataset.id ?? '10000000000000000'}`);
        if (!page) return;
        const lastDay = [...scroll.querySelectorAll('.day')].at(-1);
        const firstDay = page.nodes.querySelector('.day');
        if (firstDay && firstDay.dataset.day === lastDay?.dataset.day) firstDay.remove();
        if (page.nodes.querySelector('.entry')) scroll.querySelector('.note')?.remove();
        if (live && !stick) waiting += page.nodes.querySelectorAll('.entry').length;
        scroll.append(page.nodes);
        if (!page.more) live = true;
        if (stick) scroll.scrollTop = scroll.scrollHeight;
        read();
      } while (again);
    } finally { busyDown = false; }
  }

  const check = () => {
    if (scroll.scrollTop < 600) older();
    if (!live && nearBottom()) newer();
    read();
  };
  scroll.addEventListener('scroll', check, { passive: true });
  check();

  events.addEventListener('message', async (e) => {
    const m = JSON.parse(e.data);
    if (m.channel !== channel) return;
    if (m.action === 'create') { if (live) newer(); return; }
    for (const id of m.ids) {
      const node = document.getElementById(`m${id}`);
      if (!node) continue;
      if (m.action === 'delete') { node.remove(); continue; }
      const page = await fragment(`/m/${id}`);
      const next = page?.nodes.querySelector('.entry');
      if (!next) continue;
      next.classList.toggle('grouped', node.classList.contains('grouped'));
      node.replaceWith(next);
    }
  });
  // Après une coupure, on récupère ce qui est arrivé entre-temps.
  events.addEventListener('error', () => { lost = true; });
  events.addEventListener('open', () => { if (lost && live) newer(); lost = false; });
}
