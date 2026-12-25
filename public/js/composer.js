import { $, api, channel, guild, picker, root, store, toast } from './core.js';

const form = $('form.composer');
const area = form && $('textarea', form);
const context = form && $('.context', form);
const chips = form && $('.chips', form);
const left = form && $('.left', form);
const draftKey = `vb:draft:${channel}`;
const MAX = 2000;
const MAX_BYTES = 10 * 1024 * 1024;
let files = [];
let mode = null; // { type: 'reply' | 'edit', id }
let names = {}; // "@Léa" -> "<@id>" : on écrit des noms, Discord reçoit des identifiants
let sent = () => {};
let nonce = null;
let sending = false;
export const onSent = (fn) => { sent = fn; };

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function encoded() {
  const known = Object.keys(names).sort((a, b) => b.length - a.length);
  if (!known.length) return area.value;
  return area.value.replace(new RegExp(`(?:${known.map(escape).join('|')})(?![\\p{L}\\p{N}_])`, 'gu'), (n) => names[n]);
}
function resize() {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
  const rest = MAX - encoded().trim().length;
  left.textContent = rest < 200 ? (rest < 0 ? `${-rest} caractères en trop` : `${rest} caractères restants`) : '';
  left.classList.toggle('over', rest < 0);
}
function saveDraft() {
  if (mode?.type !== 'edit') store.set(draftKey, area.value ? { text: area.value, names } : null);
}
function setMode(next, label) {
  if (mode?.type === 'edit' && next?.type !== 'edit') restore();
  mode = next;
  nonce = null;
  context.hidden = !next;
  $('span', context).textContent = label ?? '';
  $('[type="submit"]', form).textContent = next?.type === 'edit' ? 'Enregistrer' : 'Envoyer';
}
function restore() {
  const draft = store.get(draftKey, null);
  names = draft?.names ?? {};
  area.value = draft?.text ?? '';
  resize();
}

export function reply(id, name) {
  if (!form) return;
  setMode({ type: 'reply', id }, `Réponse à ${name}`);
  area.focus();
}
export function edit(id, content) {
  if (!form) return;
  saveDraft();
  setMode({ type: 'edit', id }, 'Modification du message');
  names = {};
  area.value = content;
  resize();
  area.focus();
}

if (form) {
  restore();
  $('[data-cancel]', form).addEventListener('click', () => { setMode(null); area.focus(); });

  // --- Fichiers : bouton, collage ou glisser-déposer
  const showFiles = () => {
    chips.hidden = !files.length;
    chips.replaceChildren(...files.map((f, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'soft';
      b.textContent = 'Retirer';
      b.setAttribute('aria-label', `Retirer ${f.name}`);
      b.addEventListener('click', () => { files.splice(i, 1); nonce = null; showFiles(); area.focus(); });
      li.append(f.name, b);
      return li;
    }));
  };
  const addFiles = (list) => {
    if (!list.length) return;
    if (form.dataset.attach !== '1') { toast('Le bot n’a pas la permission de joindre des fichiers ici.', true); return; }
    const next = [...files, ...list];
    if (next.length > 10) { toast('10 fichiers au maximum par message.', true); return; }
    if (next.reduce((n, f) => n + f.size, 0) > MAX_BYTES) { toast('Les fichiers dépassent 10 Mo au total.', true); return; }
    files = next;
    nonce = null;
    showFiles();
  };
  $('[type="file"]', form)?.addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  area.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } });
  const main = $('main');
  const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
  main.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); form.classList.add('dropping'); } });
  main.addEventListener('dragleave', (e) => { if (!main.contains(e.relatedTarget)) form.classList.remove('dropping'); });
  main.addEventListener('drop', (e) => { if (hasFiles(e)) { e.preventDefault(); form.classList.remove('dropping'); addFiles([...e.dataTransfer.files]); } });

  // --- Suggestions après @ et #
  const box = $('.suggest', form);
  const word = () => /(?:^|\s)([@#])([\p{L}\p{N}_.-]{1,40})$/u.exec(area.value.slice(0, area.selectionStart));
  const choices = picker(box, area, (it) => {
    const hit = word();
    if (hit) {
      const end = area.selectionStart;
      const start = end - hit[2].length - 1;
      names[it.label] = it.code;
      area.setRangeText(`${it.label} `, start, end, 'end');
    }
    hideChoices();
    resize();
    saveDraft();
  });
  const hideChoices = () => { asked++; box.hidden = true; choices.show([]); };
  let asked = 0;
  async function suggest() {
    const hit = word();
    if (!hit) { hideChoices(); return; }
    const turn = ++asked;
    const found = await fetch(`/g/${guild}/find?q=${encodeURIComponent(hit[2])}`).then((r) => r.json()).catch(() => null);
    if (turn !== asked || !found) return;
    const list = hit[1] === '@'
      ? found.members.map((m) => ({ label: `@${m.name}`, kind: m.username, code: `<@${m.id}>` }))
      : found.channels.map((c) => ({ label: `#${c.name}`, kind: c.parent ? `fil de ${c.parent}` : 'salon', code: `<#${c.id}>` }));
    choices.show(list);
    box.hidden = !list.length;
  }
  area.addEventListener('blur', hideChoices);
  area.addEventListener('input', () => { nonce = null; resize(); saveDraft(); suggest(); });
  area.addEventListener('keydown', (e) => {
    if (choices.key(e) || e.isComposing) return;
    if (e.key === 'Escape') {
      if (choices.open) hideChoices();
      else if (mode) setMode(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && (root.dataset.send === 'ctrl' ? e.ctrlKey || e.metaKey : true)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (sending) return;
    const content = encoded().trim();
    const editing = mode?.type === 'edit';
    if (!content && (editing || !files.length)) { toast('Écris un message avant d’envoyer.', true); return; }
    if (content.length > MAX) { toast(`Le message dépasse ${MAX} caractères.`, true); return; }
    sending = true;
    const button = $('[type="submit"]', form);
    button.disabled = true;
    area.readOnly = true;
    try {
      if (editing) {
        await api('PATCH', `/m/${mode.id}`, { content });
        setMode(null);
        toast('Message modifié');
      } else {
        // Gardé en cas d'échec : réessayer le même message ne peut pas l'envoyer deux fois.
        nonce ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
        const body = new FormData();
        body.set('content', content);
        body.set('nonce', nonce);
        body.set('ping', $('[name="ping"]', form).checked ? '1' : '0');
        if (mode) body.set('reply', mode.id);
        for (const f of files) body.append('files', f);
        await api('POST', `/g/${guild}/c/${channel}/messages`, body);
        store.set(draftKey, null);
        files = [];
        showFiles();
        setMode(null);
        restore();
        toast('Message envoyé');
        await sent();
      }
    } catch (err) {
      toast(err.message, true);
    } finally {
      sending = false;
      button.disabled = false;
      area.readOnly = false;
      area.focus();
    }
  });
}
