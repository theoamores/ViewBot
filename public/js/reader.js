import { $, $$, api, channel, events, fragment, guild, newerThan, toast } from './core.js';
import { markSeen, seenBefore } from './shell.js';
import * as composer from './composer.js';

const scroll = $('.scroll');
const column = $('.column');
const latest = $('.latest');
const base = `/g/${guild}/c/${channel}`;
const entries = () => $$('.entry', column);
const gap = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
const nearBottom = () => gap() < 120;
let live = scroll.dataset.live === '1';
let hasOlder = true;
let waiting = 0;

// --- Position de départ : message visé, sinon premier non lu, sinon la fin
const target = $('.target', column);
const all = entries();
if (target) {
  target.scrollIntoView({ block: 'center' });
} else {
  const fresh = seenBefore ? all.findIndex((a) => newerThan(a.dataset.id, seenBefore)) : -1;
  scroll.scrollTop = scroll.scrollHeight;
  if (fresh > 0) {
    const line = document.createElement('p');
    line.className = 'divider';
    line.textContent = 'Nouveaux messages';
    all[fresh].before(line);
    all[fresh].classList.remove('grouped');
    line.scrollIntoView({ block: 'center' });
  } else if (fresh === 0) {
    const resume = $('.resume');
    resume.hidden = false;
    $('a', resume).href = `${base}?around=${seenBefore}`;
  }
}

// --- Message actif : une seule étape de tabulation, puis les flèches
let active = null;
const bar = $('#actions').content.firstElementChild.cloneNode(true);
function attach(entry) {
  if (!entry || bar.parentElement === entry || entry.classList.contains('system')) return;
  $('[data-do="keep"]', bar).textContent = entry.classList.contains('kept') ? 'Ne plus garder' : 'Garder';
  for (const b of $$('[data-own]', bar)) b.hidden = !entry.classList.contains('own');
  entry.append(bar);
}
function setActive(entry) {
  if (active) active.tabIndex = -1;
  active = entry;
  if (active) active.tabIndex = 0;
}
const refreshActive = () => { if (!active?.isConnected) setActive(target?.isConnected ? target : entries().at(-1)); };
setActive(target ?? all.at(-1));

column.addEventListener('focusin', (e) => {
  const entry = e.target.closest('.entry');
  if (entry) { setActive(entry); attach(entry); }
});
column.addEventListener('pointerover', (e) => {
  if (!bar.contains(document.activeElement)) attach(e.target.closest('.entry'));
});
column.addEventListener('click', (e) => {
  const entry = e.target.closest('.entry');
  if (!entry) return;
  const act = e.target.closest('[data-do]');
  const emoji = e.target.closest('[data-emoji]');
  const jump = e.target.closest('[data-goto]');
  if (act) run(act.dataset.do, entry);
  else if (emoji) react(entry, emoji.dataset.emoji, emoji.getAttribute('aria-pressed') !== 'true');
  else if (jump && document.getElementById(`m${jump.dataset.goto}`)) {
    e.preventDefault();
    focusEntry(document.getElementById(`m${jump.dataset.goto}`), 'center');
  }
});
function focusEntry(entry, block = 'nearest') {
  if (!entry) return;
  entry.focus({ preventScroll: true });
  entry.scrollIntoView({ block });
}
column.addEventListener('keydown', (e) => {
  const entry = e.target.closest('.entry');
  if (e.target !== entry || !entry || e.ctrlKey || e.metaKey || e.altKey) return;
  const list = entries();
  const at = list.indexOf(entry);
  const key = { ArrowDown: () => focusEntry(list[at + 1]), ArrowUp: () => focusEntry(list[at - 1]),
    Home: () => focusEntry(list[0]), End: () => focusEntry(list.at(-1)),
    r: () => run('reply', entry), g: () => run('keep', entry), l: () => run('listen', entry) }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!key) return;
  e.preventDefault();
  key();
});

// --- Actions
const emojiPanel = $('#emoji');
let reacting = null;
async function react(entry, emoji, on = true) {
  try {
    await api('POST', `/m/${entry.dataset.id}/react`, { emoji, on });
    toast(on ? 'Réaction ajoutée' : 'Réaction retirée');
  } catch (e) { toast(e.message, true); }
}
$('.emoji-grid').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) { emojiPanel.close(); react(reacting, b.value); }
});
$('form', emojiPanel).addEventListener('submit', (e) => {
  e.preventDefault();
  emojiPanel.close();
  react(reacting, $('input', emojiPanel).value.trim());
  e.target.reset();
});

async function run(action, entry) {
  const { id, name } = entry.dataset;
  try {
    if (action === 'reply') composer.reply(id, name);
    if (action === 'react') { reacting = entry; emojiPanel.showModal(); }
    if (action === 'listen') speak(entry);
    if (action === 'copy') {
      const { content } = await api('GET', `/m/${id}/raw`);
      await navigator.clipboard.writeText(content);
      toast('Message copié');
    }
    if (action === 'keep') {
      const kept = !entry.classList.contains('kept');
      await api('POST', `/m/${id}/save`, { saved: kept });
      entry.classList.toggle('kept', kept);
      $('.kept-label', entry).textContent = 'Gardé';
      $('[data-do="keep"]', bar).textContent = kept ? 'Ne plus garder' : 'Garder';
      toast(kept ? 'Gardé. Retrouve-le dans « Messages gardés ».' : 'Ce message n’est plus gardé');
    }
    if (action === 'edit') composer.edit(id, (await api('GET', `/m/${id}/raw`)).content);
    if (action === 'delete' && confirm('Supprimer ce message sur Discord, pour tout le monde ?')) {
      await api('DELETE', `/m/${id}`);
      toast('Message supprimé');
    }
  } catch (e) { toast(e.message, true); }
}

// --- Lecture à voix haute
const voiceBar = $('.voicebar');
let voice = 0;
function stopSpeaking() {
  voice++;
  window.speechSynthesis?.cancel();
  $('.speaking', column)?.classList.remove('speaking');
  voiceBar.hidden = true;
}
function speak(from) {
  if (!window.speechSynthesis) { toast('Ce navigateur ne sait pas lire à voix haute.', true); return; }
  stopSpeaking();
  const turn = voice;
  voiceBar.hidden = false;
  let last = null;
  const next = (entry) => {
    $('.speaking', column)?.classList.remove('speaking');
    if (turn !== voice) return;
    if (!entry) { stopSpeaking(); return; }
    const text = $$('.text', entry).map((t) => {
      const copy = t.cloneNode(true);
      $$('.spoiler', copy).forEach((s) => { s.textContent = 'texte masqué'; });
      $$('pre', copy).forEach((s) => { s.textContent = 'bloc de code'; });
      $$('br, .item, .h, .quote', copy).forEach((s) => s.after('. '));
      return copy.textContent.replace(/https?:\/\/\S+/g, 'lien');
    }).join('. ');
    const { name } = entry.dataset;
    const said = new SpeechSynthesisUtterance(`${name === last ? '' : `${name} : `}${text.trim() || 'contenu sans texte'}`);
    last = name;
    said.lang = 'fr-FR';
    said.onend = () => next(entries()[entries().indexOf(entry) + 1]);
    said.onerror = (e) => {
      if (turn !== voice) return;
      stopSpeaking();
      toast(`La lecture à voix haute a échoué (${e.error}). Vérifie qu’une voix est installée.`, true);
    };
    entry.classList.add('speaking');
    entry.scrollIntoView({ block: 'nearest' });
    speechSynthesis.speak(said);
  };
  next(from);
}
$('button', voiceBar).addEventListener('click', stopSpeaking);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !voiceBar.hidden) stopSpeaking(); });
window.addEventListener('pagehide', stopSpeaking);

// --- Chargement au défilement
let busyUp = false;
let busyDown = false;
let again = false;

async function older() {
  const first = entries()[0];
  if (busyUp || !hasOlder || !first) return;
  busyUp = true;
  try {
    const page = await fragment(`${base}/messages?before=${first.dataset.id}`);
    if (!page) return;
    hasOlder = page.more;
    // Le jour en tête de liste est peut-être déjà ouvert dans la page qui arrive.
    const heading = $('.day', column);
    if (heading && $$('.day', page.nodes).at(-1)?.dataset.day === heading.dataset.day) heading.remove();
    const fromBottom = scroll.scrollHeight - scroll.scrollTop;
    column.prepend(page.nodes);
    scroll.scrollTop = scroll.scrollHeight - fromBottom;
  } finally { busyUp = false; }
}

async function newer() {
  if (busyDown) { again = true; return; }
  busyDown = true;
  try {
    do {
      again = false;
      const stick = live && nearBottom();
      const page = await fragment(`${base}/messages?after=${entries().at(-1)?.dataset.id ?? '10000000000000000'}`);
      if (!page) return;
      const day = $('.day', page.nodes);
      if (day && day.dataset.day === $$('.day', column).at(-1)?.dataset.day) day.remove();
      const added = $$('.entry', page.nodes);
      if (added.length) $('.note', column)?.remove();
      if (live && !stick) waiting += added.length;
      if (live && added.length && !added.every((a) => a.classList.contains('own'))) announce(added);
      column.append(page.nodes);
      if (!page.more) live = true;
      if (stick) scroll.scrollTop = scroll.scrollHeight;
      refreshActive();
      read();
    } while (again);
  } finally { busyDown = false; }
}

const spoken = document.createElement('div');
spoken.className = 'sr';
spoken.setAttribute('aria-live', 'polite');
document.body.append(spoken);
const announce = (added) => {
  spoken.textContent = added.length > 1 ? `${added.length} nouveaux messages` : `Nouveau message de ${added[0].dataset.name} : ${$('.text', added[0])?.textContent.trim().slice(0, 200) ?? ''}`;
};

// --- Frise : le mois affiché à l'écran
const months = new Map($$('.rail [data-month]').map((a) => [a.dataset.month, a]));
let month = null;
function showMonth() {
  const box = scroll.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  const now = (entries().find((a) => a.getBoundingClientRect().bottom >= middle) ?? entries().at(-1))?.dataset.month;
  if (!now || now === month) return;
  months.get(month)?.removeAttribute('aria-current');
  month = now;
  const link = months.get(now);
  if (!link) return;
  $$('.rail [aria-current]').forEach((a) => a.removeAttribute('aria-current'));
  link.setAttribute('aria-current', 'true');
  link.closest('details').open = true;
  const rail = $('.rail');
  const at = link.getBoundingClientRect();
  const frame = rail.getBoundingClientRect();
  if (at.top < frame.top || at.bottom > frame.bottom) rail.scrollTop += at.top - frame.top - frame.height / 2;
}

function read() {
  const last = entries().at(-1);
  if (live && last && nearBottom() && document.visibilityState === 'visible') { waiting = 0; markSeen(channel, last.dataset.id); }
  latest.hidden = live && gap() < 500;
  latest.textContent = waiting ? `${waiting} nouveau${waiting > 1 ? 'x' : ''} message${waiting > 1 ? 's' : ''}` : 'Derniers messages';
}
latest.addEventListener('click', (e) => {
  if (!live) return; // la page doit être rechargée sur la fin du salon
  e.preventDefault();
  toBottom();
});
export function toBottom() {
  scroll.classList.add('smooth');
  scroll.scrollTop = scroll.scrollHeight;
  setTimeout(() => scroll.classList.remove('smooth'), 600);
}

let framed = false;
function check() {
  if (framed) return;
  framed = true;
  requestAnimationFrame(() => {
    framed = false;
    if (scroll.scrollTop < 900) older();
    if (!live && nearBottom()) newer();
    showMonth();
    read();
  });
}
scroll.addEventListener('scroll', check, { passive: true });
// La zone d'écriture grandit ou la fenêtre change : on garde le bas de la conversation en vue.
let height = scroll.clientHeight;
new ResizeObserver(() => {
  const lostHeight = height - scroll.clientHeight;
  height = scroll.clientHeight;
  if (live && gap() - lostHeight < 40) scroll.scrollTop = scroll.scrollHeight;
}).observe(scroll);
document.addEventListener('visibilitychange', read);
check();

// --- En direct
events.addEventListener('message', async (e) => {
  const m = JSON.parse(e.data);
  if (m.channel !== channel) return;
  if (m.action === 'create') { if (live) newer(); return; }
  for (const id of m.ids) {
    const node = document.getElementById(`m${id}`);
    if (!node) continue;
    const page = m.action === 'delete' ? null : await fragment(`/m/${id}`);
    const next = page && $('.entry', page.nodes);
    if (m.action !== 'delete' && !next) continue;
    const focused = node.contains(document.activeElement);
    const neighbour = node.nextElementSibling?.closest('.entry') ?? entries()[entries().indexOf(node) - 1];
    if (next) {
      next.classList.toggle('grouped', node.classList.contains('grouped'));
      next.classList.toggle('target', node.classList.contains('target'));
      node.replaceWith(next);
    } else node.remove();
    if (active === node) setActive(next ?? neighbour ?? null);
    refreshActive();
    if (focused) active?.focus({ preventScroll: true });
  }
});
// Après une coupure, on récupère ce qui est arrivé entre-temps.
let lost = false;
events.addEventListener('error', () => { lost = true; });
events.addEventListener('open', () => { if (lost && live) newer(); lost = false; });

composer.onSent(async () => {
  if (!live) { location.href = base; return; }
  await newer();
  toBottom();
});
