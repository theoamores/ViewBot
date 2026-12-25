import { $, $$, api, fold, guild, channel, toast } from './core.js';

// --- Mots trouvés surlignés dans les résultats
const list = $('.results[data-terms]');
const terms = list ? fold(list.dataset.terms).match(/[\p{L}\p{N}_]+/gu) ?? [] : [];
if (terms.length) {
  const start = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${terms.sort((a, b) => b.length - a.length).join('|')})`, 'gu');
  for (const box of $$('.text', list)) {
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

// --- Messages gardés
for (const form of $$('[data-note]')) {
  const save = async (body, done) => {
    try { await api('POST', `/m/${form.dataset.note}/save`, body); toast(done); return true; } catch (e) { toast(e.message, true); return false; }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); save({ note: form.elements.note.value }, 'Note enregistrée'); });
  $('[data-unkeep]', form).addEventListener('click', async () => {
    if (await save({ saved: false }, 'Ce message n’est plus gardé')) { form.closest('li').remove(); $('main').focus(); }
  });
}

// --- Nouvelle discussion dans un forum
$('.new-post form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('[type="submit"]', e.target);
  button.disabled = true;
  try {
    const { url } = await api('POST', `/g/${guild}/c/${channel}/posts`, Object.fromEntries(new FormData(e.target)));
    location.href = url;
  } catch (err) { toast(err.message, true); button.disabled = false; }
});

// --- Réactions dans les résultats : lecture seule, on agit depuis le salon
$$('.results .reactions button').forEach((b) => { b.disabled = true; });

// --- Images en grand
const viewer = document.createElement('dialog');
viewer.className = 'viewer';
viewer.setAttribute('aria-label', 'Image');
viewer.innerHTML = '<img alt=""><div><button type="button" class="soft" data-step="-1">Précédente</button><button type="button" class="soft" data-step="1">Suivante</button><a target="_blank" rel="noopener">Ouvrir l’original</a><button type="button" class="soft" data-close>Fermer</button></div>';
document.body.append(viewer);
let shown;
function showImage(shot) {
  if (!shot) return;
  shown = shot;
  const img = $('img', viewer);
  img.src = shot.href;
  img.alt = $('img', shot).alt;
  $('a', viewer).href = shot.href;
  if (!viewer.open) viewer.showModal();
}
const step = (n) => { const all = $$('.shot'); showImage(all[all.indexOf(shown) + n]); };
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
