const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

/**
 * Markdown de Discord vers HTML sûr. Chaque fragment HTML produit est mis de côté derrière un
 * marqueur, puis tout le texte restant est échappé : rien de ce qu'écrit un membre ne passe tel quel.
 * names : { user(id), role(id), channel(id) } renvoient un nom ou undefined ;
 * userUrl(id), channelUrl(id), messageUrl(salon, message) renvoient un lien interne ou undefined.
 */
export function renderMarkdown(input, names = {}) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (url, label) => {
    const [, channel, message] = /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/\d+\/(\d{17,19})(?:\/(\d{17,19}))?$/.exec(url) ?? [];
    const inside = channel && names.messageUrl?.(channel, message);
    return inside ? keep(`<a class="mention" href="${escapeHtml(inside)}">${label === escapeHtml(url) ? `#${escapeHtml(names.channel(channel))}, voir le message` : label}</a>`) : external(url, label);
  };
  const external = (url, label) => keep(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  const mention = (sign, name, href) => keep(href
    ? `<a class="mention" href="${escapeHtml(href)}">${sign}${escapeHtml(name)}</a>`
    : `<span class="mention">${sign}${escapeHtml(name)}</span>`);

  let s = String(input ?? '').replaceAll('\u0000', '');
  s = s.replace(/```(?:([\w+-]+)\n)?\n?([\s\S]+?)```/g, (_, _lang, code) => keep(`<pre><code>${escapeHtml(code.trimEnd())}</code></pre>`));
  s = s.replace(/(`{1,2})([^`\n]+)\1/g, (_, _t, code) => keep(`<code>${escapeHtml(code)}</code>`));
  s = s.replace(/\\([*_~|`>#\\[\]()-])/g, (_, c) => keep(escapeHtml(c)));
  s = s.replace(/\[([^\[\]\n]+)\]\(<?(https?:\/\/[^\s<>)]+)>?\)/g, (_, label, url) => link(url, escapeHtml(label)));
  s = s.replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url) => link(url, escapeHtml(url)));
  s = s.replace(/https?:\/\/[^\s<>\u0000]+/g, (m) => {
    const url = m.replace(/[.,;:!?'")\]*_~|]+$/, '');
    return link(url, escapeHtml(url)) + m.slice(url.length);
  });
  s = s.replace(/<@!?(\d+)>/g, (_, id) => mention('@', names.user?.(id) ?? 'inconnu', names.userUrl?.(id)));
  s = s.replace(/<@&(\d+)>/g, (_, id) => mention('@', names.role?.(id) ?? 'rôle supprimé'));
  s = s.replace(/<#(\d+)>/g, (_, id) => mention('#', names.channel?.(id) ?? 'salon inconnu', names.channelUrl?.(id)));
  s = s.replace(/<a?:(\w+):(\d+)>/g, (_, name, id) =>
    keep(`<img class="emoji" src="https://cdn.discordapp.com/emojis/${id}.webp?size=48" alt=":${name}:" title=":${name}:" loading="lazy">`));
  s = s.replace(/<t:(-?\d{1,12})(?::\w)?>/g, (_, t) => keep(`<time>${DATE.format(new Date(t * 1000))}</time>`));
  s = s.replace(/@(everyone|here)\b/g, (_, w) => mention('@', w));

  s = escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>')
    .replace(/__(.+?)__/gs, '<u>$1</u>')
    .replace(/\*(\S(?:.*?\S)?)\*/gs, '<em>$1</em>')
    .replace(/(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/gs, '<em>$1</em>')
    .replace(/~~(.+?)~~/gs, '<s>$1</s>')
    .replace(/\|\|(.+?)\|\|/gs, '<span class="spoiler" tabindex="0">$1</span>');

  s = s.split('\n').map((line) => {
    const h = line.match(/^(#{1,3}|-#) (.+)$/);
    if (h) return `<span class="${h[1] === '-#' ? 'sub' : `h h${h[1].length}`}">${h[2]}</span>`;
    const quote = line.match(/^&gt;(?:&gt;&gt;)? (.*)$/);
    if (quote) return `<span class="quote">${quote[1]}</span>`;
    const item = line.match(/^\s*[-*] (.+)$/);
    if (item) return `<span class="item">${item[1]}</span>`;
    return line;
  }).reduce((html, line, i, all) => {
    const block = (l) => /^<span class="(h |sub|quote|item)/.test(l ?? '');
    return html + (i && !block(line) && !block(all[i - 1]) ? '<br>' : '') + line;
  }, '');

  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
}
