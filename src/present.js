import { renderMarkdown } from './markdown.js';
import { snowflakeAt, snowflakeTime } from './scanner.js';

const DAY = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const FULL = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'medium' });
const SHORT = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });

export const number = (n) => new Intl.NumberFormat('fr-FR').format(n ?? 0);
const COMPACT = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
export const compact = (n) => COMPACT.format(n);
export const dateOf = (id) => SHORT.format(snowflakeTime(id));
export const hue = (id) => Number(BigInt(id) % 6n);
export const initials = (name) => [...name.replace(/[^\p{L}\p{N} ]/gu, '').trim()].slice(0, 2).join('').toUpperCase() || '?';
export const fileSize = (b) => (b < 1024 ? `${b} o` : b < 1048576 ? `${Math.round(b / 1024)} Ko` : `${(b / 1048576).toFixed(1).replace('.', ',')} Mo`);

const SYSTEM = {
  1: 'a ajouté une personne', 2: 'a retiré une personne', 4: 'a renommé le salon', 6: 'a épinglé un message',
  7: 'a rejoint le serveur', 8: 'a boosté le serveur', 9: 'a boosté le serveur : niveau 1', 10: 'a boosté le serveur : niveau 2',
  11: 'a boosté le serveur : niveau 3', 12: 'suit maintenant un salon d’annonces', 18: 'a ouvert un fil',
  21: 'a lancé ce fil', 24: 'Message bloqué par AutoMod', 46: 'Un sondage est terminé',
};
const HUMAN = new Set([0, 19, 20, 23]);
const GROUP_MS = 7 * 60 * 1000;
// Dimensions affichées, connues d'avance : la page ne saute pas quand les images arrivent.
const fit = (w, h) => {
  if (!w || !h) return {};
  const k = Math.min(1, 460 / w, 340 / h);
  return { width: Math.round(w * k), height: Math.round(h * k) };
};
const http = (u) => (/^https?:\/\//.test(u ?? '') ? u : null);

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const pad = (n) => String(n).padStart(2, '0');
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

export const monthOf = (id) => monthKey(new Date(snowflakeTime(id)));

/** Activité d'un salon par année et par mois, la plus récente d'abord. width va de 0 à 100. */
export function timeline(db, channelId, first, last) {
  if (!first || !last) return [];
  const years = [];
  const end = new Date(snowflakeTime(last));
  const start = new Date(snowflakeTime(first));
  for (let d = new Date(end.getFullYear(), end.getMonth(), 1); d >= new Date(start.getFullYear(), start.getMonth(), 1); d = new Date(d.getFullYear(), d.getMonth() - 1, 1)) {
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const count = db.countBetween(channelId, snowflakeAt(d.getTime()), snowflakeAt(next.getTime()));
    if (years.at(-1)?.year !== d.getFullYear()) years.push({ year: d.getFullYear(), count: 0, months: [] });
    years.at(-1).count += count;
    if (count) years.at(-1).months.push({ key: monthKey(d), label: MONTHS[d.getMonth()], count });
  }
  const max = Math.max(...years.flatMap((y) => y.months.map((m) => m.count)));
  for (const y of years) for (const m of y.months) m.width = Math.max(4, Math.round((m.count / max) * 100));
  return years.filter((y) => y.count);
}

const AGO = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
export function ago(id) {
  const s = Math.max(0, (Date.now() - snowflakeTime(id)) / 1000);
  if (s < 60) return 'à l’instant';
  if (s < 3600) return AGO.format(-Math.floor(s / 60), 'minute');
  if (s < 86400) return AGO.format(-Math.floor(s / 3600), 'hour');
  if (s < 86400 * 14) return AGO.format(-Math.floor(s / 86400), 'day');
  return `le ${SHORT.format(snowflakeTime(id))}`;
}

export function presenter(db, botId = () => null) {
  const channelUrl = (id) => { const c = db.channel(id); return c && `/g/${c.guild_id}/c/${c.id}`; };
  let guildId; // serveur du message en cours de rendu
  const names = {
    user: db.userName, role: db.roleName, channel: (id) => db.channel(id)?.name, channelUrl,
    userUrl: (id) => (db.userName(id) ? `/g/${guildId}/u/${id}` : undefined),
    messageUrl: (channel, id) => { const url = channelUrl(channel); return url && (id ? `${url}?around=${id}` : url); },
  };
  const md = (s) => renderMarkdown(s, names);

  const embed = (e) => ({
    author: e.author?.name,
    title: e.title,
    url: http(e.url),
    html: e.description ? md(e.description) : '',
    fields: (e.fields ?? []).map((f) => ({ name: f.name, html: md(f.value), inline: f.inline })),
    image: http((e.image ?? e.thumbnail)?.proxy_url),
    footer: e.footer?.text,
  });

  /** Regroupe les messages successifs d'un même auteur et insère les changements de jour. */
  return function present(rows, { flat = false } = {}) {
    let prev;
    return rows.map((row) => {
      const d = row.data;
      guildId = row.guild_id;
      const at = snowflakeTime(row.id);
      const day = DAY.format(at);
      const system = !HUMAN.has(d.type);
      const view = {
        id: row.id,
        channelId: row.channel_id,
        guildId: row.guild_id,
        day: !flat && day !== prev?.day ? day : null,
        dayKey: day,
        month: monthKey(new Date(at)),
        own: !!botId() && d.author.id === botId() && !system,
        note: db.note(row.id),
        time: TIME.format(at),
        full: FULL.format(at),
        iso: new Date(at).toISOString(),
        author: { ...d.author, hue: hue(d.author.id), initials: initials(d.author.name),
          avatarUrl: d.author.avatar ? `https://cdn.discordapp.com/avatars/${d.author.id}/${d.author.avatar}.webp?size=80` : null },
        webhook: d.webhook,
        profile: d.webhook ? null : `/g/${row.guild_id}/u/${d.author.id}`,
        system: system ? SYSTEM[d.type] ?? 'événement du serveur' : null,
        html: md(d.content),
        // Aperçu sans balises ; le HTML d'origine est déjà échappé.
        get snippet() {
          return md((d.content || d.forward?.content || '').slice(0, 400).replace(/\|\|.+?\|\|/gs, '(spoiler)'))
            .replace(/<(br|\/span|\/pre)>/g, ' ').replace(/<[^>]*>/g, '').trim();
        },
        edited: !!d.edited,
        pinned: d.pinned,
        reply: d.reply && { ...d.reply, name: d.reply.name ?? 'message d’origine indisponible' },
        forward: d.forward && { html: md(d.forward.content), embeds: d.forward.embeds.map(embed) },
        embeds: d.embeds.map(embed),
        poll: d.poll,
        stickers: d.stickers,
        reactions: d.reactions.map((r) => ({ count: r.count, me: !!r.me, key: r.emoji.id ? `${r.emoji.name || 'emoji'}:${r.emoji.id}` : r.emoji.name ?? '', html: md(r.emoji.id ? `<:${r.emoji.name || 'emoji'}:${r.emoji.id}>` : r.emoji.name ?? '') })),
        files: d.attachments.map((a, i) => ({
          name: a.filename, size: fileSize(a.size), href: `/media/${row.id}/${i}`, alt: a.description || a.filename,
          ...fit(a.width, a.height), kind: /^(image|video|audio)\//.exec(a.content_type ?? '')?.[1] ?? 'file',
        })),
      };
      view.grouped = !flat && !view.day && !system && !prev?.system && !view.reply &&
        prev?.author === d.author.id + d.author.name && at - prev.at < GROUP_MS;
      prev = { day, at, author: d.author.id + d.author.name, system };
      return view;
    });
  };
}
