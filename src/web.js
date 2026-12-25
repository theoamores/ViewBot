import path from 'node:path';
import { Readable } from 'node:stream';
import express from 'express';
import ejs from 'ejs';
import { ROOT } from './config.js';
import { setupAuth } from './auth.js';
import { channelProgress, isReadable, isThread, snowflakeAt, snowflakeTime } from './scanner.js';
import { canHaveThreads, sameOrigin, setupActions } from './actions.js';
import { inviteUrl } from './bot.js';
import * as present from './present.js';

const PAGE = 60;
const isId = (v) => typeof v === 'string' && /^\d{17,20}$/.test(v) && BigInt(v) < 2n ** 63n;
const CDN = 'https://cdn.discordapp.com https://media.discordapp.net';
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "font-src 'self'",
  `img-src 'self' data: ${CDN} https://images-ext-1.discordapp.net https://images-ext-2.discordapp.net`,
  `media-src 'self' ${CDN}`, "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

/** "2026-01-31" -> identifiant Discord du début de ce jour (heure locale), ou null. */
export function dayToId(value, offset = 0) {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '') ?? [];
  if (!y) return null;
  const date = new Date(+y, m - 1, +d + offset);
  return date.getTime() > 1420070400000 && date.getFullYear() < 2100 ? String(snowflakeAt(date.getTime())) : null;
}


function previousDay(value) {
  const d = new Date(`${value}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** "bonjour de:lea dans:general avec:fichier" -> critères de recherche. */
export function parseQuery(raw) {
  const out = { text: '', author: null, channel: null, files: false, from: null, to: null };
  out.text = raw.replace(/(?:^|\s)(de|dans|avec|apres|après|avant):(\S+)/gi, (all, key, value) => {
    key = key.toLowerCase();
    if (key === 'de') out.author = value.replace(/^@/, '');
    else if (key === 'dans') out.channel = value.replace(/^#/, '');
    else if (key === 'avec' && /^fichiers?$/i.test(value)) out.files = true;
    else if (/^apr[eè]s$/.test(key) && dayToId(value)) out.from = value;
    else if (key === 'avant' && dayToId(value)) out.to = previousDay(value);
    else return all;
    return ' ';
  }).trim();
  return out;
}

export function createWeb({ config, db, scanner, rest, bot }) {
  const app = express();
  const toView = present.presenter(db, () => bot.id);
  app.disable('x-powered-by');
  app.engine('ejs', ejs.renderFile);
  app.set('view engine', 'ejs');
  app.set('views', path.join(ROOT, 'views'));
  app.locals.fmt = present;

  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'private, no-store' });
    next();
  });
  app.use('/static', express.static(path.join(ROOT, 'public'), { cacheControl: false }));
  app.use(sameOrigin(config));
  setupAuth(app, config);

  const status = (guildId) => {
    const list = db.channels(guildId).filter((c) => isReadable(c.type));
    const finished = list.filter((c) => c.state !== 'pending' && c.state !== 'scanning').length;
    return { busy: scanner.isBusy(guildId), done: finished, total: list.length };
  };

  /** Données communes à toutes les pages d'un serveur : menu des salons, avancement. */
  function shell(guild, current = null) {
    const all = db.channels(guild.id);
    const counts = db.counts(guild.id);
    const latest = db.latest(guild.id);
    const parentId = current && isThread(current.type) ? current.parent_id : current?.id;
    const regular = all.filter((c) => !isThread(c.type) && c.type !== 4);
    // Discord place les salons vocaux après les autres, à l'intérieur de chaque catégorie.
    const voice = (c) => (c.type === 2 || c.type === 13 ? 1 : 0);
    regular.sort((a, b) => voice(a) - voice(b) || a.position - b.position);
    const inside = (id) => regular.filter((c) => c.parent_id === id);
    const groups = [{ id: null, name: null, channels: inside(null) }, ...all.filter((c) => c.type === 4).map((c) => ({ ...c, channels: inside(c.id) }))];
    const threads = all.filter((c) => isThread(c.type) && c.parent_id === parentId).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    return {
      guild, current, counts, latest, threads,
      guildParent: (c) => (isThread(c.type) ? all.find((p) => p.id === c.parent_id) : null), parentId, query: '', botName: bot.name, page: null,
      guilds: db.guilds(), groups: groups.filter((g) => g.channels.length), status: status(guild.id),
      total: [...counts.values()].reduce((a, b) => a + b, 0),
    };
  }

  app.param('gid', (req, res, next, id) => {
    req.guild = isId(id) ? db.guild(id) : null;
    next(req.guild ? undefined : 'route');
  });
  app.param('cid', (req, res, next, id) => {
    const c = isId(id) ? db.channel(id) : null;
    req.channel = c?.guild_id === req.guild?.id ? c : null;
    next(req.channel ? undefined : 'route');
  });

  app.get('/', (req, res) => {
    const [first] = db.guilds();
    if (first) return res.redirect(`/g/${first.id}`);
    res.render('empty', { invite: inviteUrl(config.clientId) });
  });

  // Accueil : les salons où l'on a parlé en dernier, comme une boîte de réception.
  app.get('/g/:gid', (req, res) => {
    const data = shell(req.guild);
    const recent = [...data.latest.values()].sort((a, b) => (BigInt(a) < BigInt(b) ? 1 : -1)).slice(0, 30).map((id) => db.message(id));
    res.render('home', { ...data, page: 'home', recent: withChannel(recent) });
  });

  app.get('/g/:gid/scan', (req, res) => {
    const data = shell(req.guild);
    const names = new Map(db.channels(req.guild.id).map((c) => [c.id, c]));
    const rows = [...names.values()].filter((c) => isReadable(c.type))
      .map((c) => ({ ...c, count: data.counts.get(c.id) ?? 0, progress: channelProgress(c), thread: isThread(c.type), parent: names.get(c.parent_id)?.name }))
      .sort((a, b) => b.count - a.count);
    res.render('scan', { ...data, page: 'scan', rows });
  });

  app.get('/g/:gid/saved', (req, res) => {
    res.render('saved', { ...shell(req.guild), page: 'saved', results: withChannel(db.kept(req.guild.id)) });
  });

  // Suggestions de « Aller à » et des mentions. Insensible aux accents et aux majuscules.
  const fold = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  app.get('/g/:gid/find', (req, res) => {
    const wanted = fold(String(req.query.q ?? '').trim().slice(0, 80));
    const rank = (list, texts) => list
      .map((x) => ({ x, at: Math.min(...texts(x).map((t) => { const i = fold(t).indexOf(wanted); return i < 0 ? Infinity : i; })) }))
      .filter((m) => m.at < Infinity).sort((a, b) => a.at - b.at).slice(0, 8).map((m) => m.x);
    const channels = db.channels(req.guild.id).filter((c) => c.type !== 4);
    const names = new Map(channels.map((c) => [c.id, c.name]));
    res.json({
      channels: rank(channels, (c) => [c.name]).map((c) => ({ id: c.id, name: c.name, parent: isThread(c.type) ? names.get(c.parent_id) ?? null : null })),
      members: wanted ? rank(db.members(req.guild.id), (u) => [u.name, u.username]) : [],
    });
  });

  app.get('/g/:gid/c/:cid', (req, res) => {
    const c = req.channel;
    const data = { ...shell(req.guild, c), progress: channelProgress(c) };
    if (!isReadable(c.type)) return res.render('threads', { ...data, tab: 'messages', can: bot.can(c) });

    if (req.query.date) {
      const day = dayToId(req.query.date);
      const [hit] = day ? db.after(c.id, BigInt(day) - 1n, 1) : [];
      return res.redirect(`/g/${req.guild.id}/c/${c.id}${hit ? `?around=${hit.id}` : ''}`);
    }
    const target = isId(req.query.around) ? req.query.around : null;
    const older = target ? db.before(c.id, target, PAGE / 2) : db.before(c.id, null, PAGE);
    const newer = target ? db.after(c.id, BigInt(target) - 1n, PAGE / 2) : [];
    const rows = [...older, ...newer];
    const first = rows.length ? db.after(c.id, 0, 1)[0].id : null;
    res.render('channel', {
      ...data, target,
      messages: toView(rows),
      live: !rows.length || !db.after(c.id, rows.at(-1).id, 1).length,
      authors: db.topAuthors(c.id),
      first,
      years: present.timeline(db, c.id, first, data.latest.get(c.id)),
      month: rows.length ? present.monthOf(target ?? rows.at(-1).id) : null,
      can: bot.can(c),
    });
  });

  const withChannel = (rows) => toView(rows, { flat: true }).map((m) => ({ ...m, channelName: db.channel(m.channelId)?.name ?? '?' }));
  const cursor = (req) => (isId(req.query.before) ? req.query.before : null);

  app.get('/g/:gid/c/:cid/threads', (req, res, next) => {
    if (!canHaveThreads(req.channel.type)) return next();
    res.render('threads', { ...shell(req.guild, req.channel), tab: 'threads', can: { send: false } });
  });
  app.get('/g/:gid/c/:cid/pins', (req, res) => {
    res.render('collection', { ...shell(req.guild, req.channel), tab: 'pins', results: withChannel(db.pins(req.channel.id)), next: null });
  });
  app.get('/g/:gid/c/:cid/files', (req, res) => {
    const rows = db.files(req.channel.id, cursor(req), PAGE + 1);
    const results = withChannel(rows.slice(0, PAGE));
    res.render('collection', { ...shell(req.guild, req.channel), tab: 'files', results, next: rows.length > PAGE ? results.at(-1).id : null });
  });

  app.get('/g/:gid/u/:uid', (req, res, next) => {
    const user = isId(req.params.uid) && db.user(req.params.uid);
    if (!user) return next();
    const where = db.userChannels(req.guild.id, user.id).map((c) => ({ ...c, name: db.channel(c.id)?.name ?? '?' }));
    const rows = db.userMessages(req.guild.id, user.id, cursor(req), PAGE + 1);
    const results = withChannel(rows.slice(0, PAGE));
    const first = where.reduce((a, c) => (!a || BigInt(c.first) < BigInt(a) ? c.first : a), null);
    res.render('member', {
      ...shell(req.guild), user, where, results, first, count: where.reduce((a, c) => a + c.n, 0),
      author: { hue: present.hue(user.id), initials: present.initials(user.name),
        avatarUrl: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.webp?size=160` : null },
      next: rows.length > PAGE ? results.at(-1).id : null,
    });
  });

  // Export écrit au fil de l'eau : un très gros salon ne remplit pas la mémoire.
  app.get('/g/:gid/c/:cid/export/:format', (req, res, next) => {
    const c = req.channel;
    const json = req.params.format === 'json';
    if ((!json && req.params.format !== 'txt') || !isReadable(c.type)) return next();
    function* lines() {
      let last = '0';
      let first = true;
      if (json) yield '[';
      for (let rows; (rows = db.after(c.id, last, 500)).length; last = rows.at(-1).id) {
        yield rows.map((r) => {
          const date = new Date(snowflakeTime(r.id));
          if (json) {
            const sep = first ? '\n' : ',\n';
            first = false;
            return sep + JSON.stringify({ id: r.id, date: date.toISOString(), ...r.data });
          }
          const files = r.data.attachments.map((a) => ` [fichier : ${a.filename}]`).join('');
          return `[${date.toLocaleString('fr-FR')}] ${r.data.author.name} : ${r.data.content || r.data.forward?.content || ''}${files}\n`;
        }).join('');
      }
      if (json) yield '\n]\n';
    }
    res.attachment(`${c.name}.${req.params.format}`);
    Readable.from(lines()).on('error', (e) => res.destroy(e)).pipe(res);
  });

  // Fragments HTML chargés au défilement et en direct.
  app.get('/g/:gid/c/:cid/messages', (req, res) => {
    const { before, after } = req.query;
    if (!isId(before) && !isId(after)) return res.status(400).send('Curseur invalide');
    const rows = isId(before) ? db.before(req.channel.id, before, PAGE) : db.after(req.channel.id, after, PAGE);
    res.set('X-More', rows.length === PAGE ? '1' : '0').render('partials/messages', { messages: toView(rows), target: null });
  });
  app.get('/m/:id', (req, res, next) => {
    const row = isId(req.params.id) && db.message(req.params.id);
    if (!row) return next();
    res.render('partials/messages', { messages: toView([row]).map((m) => ({ ...m, day: null })), target: null });
  });

  app.get('/g/:gid/search', (req, res) => {
    const query = String(req.query.q ?? '').trim().slice(0, 200);
    const typed = parseQuery(query);
    // Les champs du formulaire et les filtres tapés dans la barre se complètent.
    const field = (name) => String(req.query[name] ?? '').trim().slice(0, 100);
    const criteria = {
      text: typed.text,
      author: field('author') || typed.author || '',
      channel: field('channel') || typed.channel || '',
      from: dayToId(field('from')) ? field('from') : typed.from ?? '',
      to: dayToId(field('to')) ? field('to') : typed.to ?? '',
      files: typed.files || req.query.files === '1',
    };
    const valid = /[\p{L}\p{N}]/u.test(criteria.text) || criteria.author || criteria.channel || criteria.files || criteria.from || criteria.to;
    const rows = valid ? db.search(req.guild.id, { ...criteria, since: dayToId(criteria.from), until: dayToId(criteria.to, 1), before: cursor(req), limit: PAGE + 1 }) : [];
    const more = rows.length > PAGE;
    const results = withChannel(rows.slice(0, PAGE));
    res.render('search', { ...shell(req.guild), query: criteria.text, page: 'search', criteria, valid, results, next: more ? results.at(-1).id : null });
  });

  app.post('/g/:gid/rescan', (req, res) => {
    // Ne pas attendre la fin : l'avancement arrive par /events.
    if (!scanner.isBusy(req.guild.id)) scanner.scanGuild(req.guild.id, { full: true });
    res.redirect(`/g/${req.guild.id}/scan`);
  });

  setupActions(app, { db, scanner, rest, bot, isId });

  // Les liens de fichiers Discord expirent : on en redemande un frais au moment de l'affichage.
  const fresh = new Map();
  app.get('/media/:id/:index', async (req, res, next) => {
    const file = isId(req.params.id) && db.message(req.params.id)?.data.attachments[Number(req.params.index)];
    if (!file) return next();
    const key = `${req.params.id}/${req.params.index}`;
    let hit = fresh.get(key);
    if (!hit || hit.until < Date.now()) {
      let url;
      try {
        const r = await rest.post('/attachments/refresh-urls', { body: { attachment_urls: [file.url] } });
        url = r.refreshed_urls?.[0]?.refreshed;
      } catch (e) {
        console.error('[media]', e.message);
      }
      if (!url || !/^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(url)) return res.status(502).send('Fichier indisponible chez Discord');
      if (fresh.size > 5000) fresh.clear();
      fresh.set(key, (hit = { url, until: Date.now() + 3600_000 }));
    }
    res.redirect(hit.url);
  });

  const clients = new Set();
  const send = (event, data) => { for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  app.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' }).flushHeaders();
    res.write('retry: 3000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
  });
  scanner.on('message', (m) => send('message', m));
  let timer = null;
  scanner.on('progress', () => {
    timer ??= setTimeout(() => {
      timer = null;
      if (clients.size) send('scan', db.guilds().map((g) => ({ id: g.id, ...status(g.id) })));
    }, 1500);
  });
  setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000).unref();

  app.use((req, res) => res.status(404).render('error', { title: 'Introuvable', text: 'Cette page n’existe pas, ou son contenu a été supprimé sur Discord.' }));
  app.use((err, req, res, _next) => {
    console.error('[web]', err);
    res.status(500).render('error', { title: 'Erreur', text: 'Quelque chose a échoué. Le détail est dans le terminal du bot.' });
  });
  return app;
}
