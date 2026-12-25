export const { guild, channel } = document.body.dataset;
export const root = document.documentElement;
export const $ = (s, from = document) => from.querySelector(s);
export const $$ = (s, from = document) => [...from.querySelectorAll(s)];

export const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* stockage plein ou bloqué */ } },
};

export function setPref(key, value) {
  root.dataset[key] = value;
  store.set('vb:prefs', { ...store.get('vb:prefs', {}), [key]: value });
}

/** Sans accents ni majuscules, en gardant la même longueur que le texte d'origine. */
export const fold = (text) => text.split('').map((c) => (c.normalize('NFD')[0] ?? c).toLowerCase()[0]).join('');
export const newerThan = (a, b) => BigInt(a || 0) > BigInt(b || 0);

/** Message bref, aussi lu par les lecteurs d'écran. */
export function toast(text, bad = false) {
  const p = document.createElement('p');
  p.textContent = text;
  p.classList.toggle('bad', bad);
  // Une fenêtre modale rend le reste de la page inerte : on affiche dedans si elle est ouverte.
  const box = $('.toasts');
  (document.querySelector('dialog[open]') ?? document.body).append(box);
  box.append(p);
  setTimeout(() => p.remove(), bad ? 8000 : 3500);
}

/** Appelle le serveur ; en cas d'échec, l'erreur porte un texte à montrer tel quel. */
export async function api(method, url, body) {
  let res;
  try {
    const form = body instanceof FormData;
    res = await fetch(url, {
      method, body: form ? body : body && JSON.stringify(body),
      headers: { 'x-fragment': '1', ...(body && !form && { 'content-type': 'application/json' }) },
    });
  } catch {
    throw new Error('ViewBot ne répond pas. Vérifie que le bot est lancé.');
  }
  if (res.status === 401) { location.href = '/login'; throw new Error('Connexion requise'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'L’action a échoué.');
  return data;
}

export async function fragment(url) {
  const res = await fetch(url, { headers: { 'x-fragment': '1' } }).catch(() => null);
  if (res?.status === 401) location.href = '/login';
  if (!res?.ok) return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = await res.text();
  return { nodes: tpl.content, more: res.headers.get('x-more') === '1' };
}

export const events = new EventSource('/events');

/** Liste de choix pilotée depuis un champ de saisie (flèches, Entrée). */
export function picker(list, input, onPick) {
  let items = [];
  let index = 0;
  const select = (i) => {
    index = (i + items.length) % items.length;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === index)));
    input.setAttribute('aria-activedescendant', list.children[index].id);
    list.children[index].scrollIntoView({ block: 'nearest' });
  };
  list.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    onPick(items[[...list.children].indexOf(li)]);
  });
  return {
    get open() { return items.length > 0; },
    show(next) {
      items = next;
      list.replaceChildren(...items.map((it, i) => {
        const li = document.createElement('li');
        li.id = `${list.id}-${i}`;
        li.setAttribute('role', 'option');
        const label = document.createElement('span');
        const kind = document.createElement('small');
        label.textContent = it.label;
        kind.textContent = it.kind;
        li.append(label, kind);
        return li;
      }));
      if (items.length) select(0);
      else input.removeAttribute('aria-activedescendant');
    },
    /** Vrai si la touche a été utilisée. */
    key(e) {
      if (!items.length || e.isComposing) return false;
      if (e.key === 'ArrowDown') select(index + 1);
      else if (e.key === 'ArrowUp') select(index - 1);
      else if (e.key === 'Enter') onPick(items[index]);
      else return false;
      e.preventDefault();
      return true;
    },
  };
}
