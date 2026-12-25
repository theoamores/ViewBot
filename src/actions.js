import express from 'express';
import { Readable } from 'node:stream';
import { Routes } from 'discord.js';
import { isReadable, isThread } from './scanner.js';

const MAX_TEXT = 2000;
const MAX_UPLOAD = 10 * 1024 * 1024; // limite Discord pour un bot, sans boost
const MAX_FILES = 10;

class Refused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Explique une erreur Discord en disant quoi faire. */
export function explain(e) {
  if (e instanceof Refused) return [e.status, e.message];
  if (e.name === 'AbortError' || e.name === 'TimeoutError') return [504, 'Discord n’a pas répondu à temps (mode lent ou panne). Vérifie le salon avant de réessayer.'];
  switch (e.code) {
    case 50013: case 50001: return [403, 'Le bot n’a pas la permission de faire ça ici. Change ses droits dans les réglages du serveur Discord.'];
    case 10008: return [404, 'Ce message n’existe plus sur Discord.'];
    case 10003: return [404, 'Ce salon n’existe plus sur Discord.'];
    case 10014: return [400, 'Discord ne connaît pas cet émoji, ou le bot n’y a pas accès.'];
    case 40005: return [413, 'Fichier trop lourd pour Discord.'];
    case 40067: return [400, 'Ce forum exige une étiquette. Crée cette discussion depuis Discord.'];
    case 50083: case 160005: return [403, 'Ce fil est archivé ou verrouillé.'];
    case 200000: case 200001: return [403, 'AutoMod a bloqué ce message.'];
    default:
      console.error('[action]', e.message);
      return [502, 'Discord a refusé l’action. Le détail est dans le terminal du bot.'];
  }
}

/** Refuse toute requête d'écriture qui ne vient pas des pages du dashboard. */
export function sameOrigin(config) {
  const own = new URL(config.baseUrl).host;
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    let host = null;
    try { host = new URL(req.get('origin')).host; } catch { /* absente ou "null" */ }
    if (host && (host === own || host === req.get('host'))) return next();
    res.status(403).send('Requête refusée : elle ne vient pas du dashboard.');
  };
}

function cleanText(value, { required = true } = {}) {
  const text = String(value ?? '').replaceAll('\r\n', '\n').trim();
  if (required && !text) throw new Refused(400, 'Écris un message avant d’envoyer.');
  if (text.length > MAX_TEXT) throw new Refused(400, `Le message dépasse ${MAX_TEXT} caractères.`);
  return text;
}

async function readForm(req) {
  const length = Number(req.get('content-length'));
  if (!length) throw new Refused(411, 'Requête incomplète.');
  if (length > MAX_UPLOAD + 100_000) throw new Refused(413, 'Les fichiers dépassent 10 Mo au total.');
  try {
    return await new Response(Readable.toWeb(req), { headers: { 'content-type': req.get('content-type') ?? '' } }).formData();
  } catch {
    throw new Refused(400, 'Requête illisible.');
  }
}

export function setupActions(app, { db, scanner, rest, bot, isId }) {
  const json = express.json({ limit: '32kb' });
  const timeout = () => AbortSignal.timeout(25_000);
  const handle = (fn) => async (req, res) => {
    try {
      res.json((await fn(req, res)) ?? { ok: true });
    } catch (e) {
      const [status, error] = explain(e);
      // Le corps d'un envoi refusé n'a peut-être pas été lu en entier.
      if (!req.readableEnded) res.set('Connection', 'close');
      res.status(status).json({ error });
    }
  };
  const target = (req) => {
    const row = isId(req.params.id) && db.message(req.params.id);
    if (!row) throw new Refused(404, 'Ce message n’est plus dans l’archive.');
    return row;
  };
  const own = (req) => {
    const row = target(req);
    if (!bot.id || row.data.author.id !== bot.id) throw new Refused(403, 'Seuls les messages envoyés par le bot peuvent être modifiés ou supprimés ici.');
    return row;
  };
  // Jamais de @everyone ni de rôle : un clic ne doit pas pouvoir réveiller tout un serveur.
  const mentions = (ping) => ({ parse: ping ? ['users'] : [], replied_user: ping });

  app.post('/g/:gid/c/:cid/messages', handle(async (req) => {
    const c = req.channel;
    if (!isReadable(c.type)) throw new Refused(400, 'On ne peut pas écrire directement ici.');
    if (!bot.can(c).send) throw new Refused(403, 'Le bot n’a pas la permission d’écrire dans ce salon.');
    const form = await readForm(req);
    const uploads = form.getAll('files').filter((f) => typeof f === 'object' && f.size);
    if (uploads.length > MAX_FILES) throw new Refused(400, `${MAX_FILES} fichiers au maximum par message.`);
    if (uploads.length && !bot.can(c).attach) throw new Refused(403, 'Le bot n’a pas la permission de joindre des fichiers ici.');
    const content = cleanText(form.get('content'), { required: !uploads.length });
    const reply = form.get('reply');
    const nonce = form.get('nonce');
    const files = await Promise.all(uploads.map(async (f) => ({ name: f.name, contentType: f.type || undefined, data: Buffer.from(await f.arrayBuffer()) })));
    const sent = await rest.post(Routes.channelMessages(c.id), {
      signal: timeout(),
      files,
      body: {
        content,
        allowed_mentions: mentions(form.get('ping') === '1'),
        // Même numéro en cas de nouvelle tentative : Discord n'enverra pas le message deux fois.
        ...(/^[\w-]{8,25}$/.test(nonce ?? '') && { nonce, enforce_nonce: true }),
        ...(isId(reply) && { message_reference: { message_id: reply, channel_id: c.id, fail_if_not_exists: false } }),
      },
    });
    scanner.record(c.guild_id, c.id, sent);
    return { id: sent.id };
  }));

  app.post('/g/:gid/c/:cid/posts', json, handle(async (req) => {
    const c = req.channel;
    if (c.type !== 15) throw new Refused(400, 'Ce salon n’est pas un forum.');
    if (!bot.can(c).send) throw new Refused(403, 'Le bot n’a pas la permission d’écrire dans ce forum.');
    const name = String(req.body?.name ?? '').trim();
    if (!name || name.length > 100) throw new Refused(400, 'Donne un titre de 1 à 100 caractères.');
    const content = cleanText(req.body?.content);
    const thread = await rest.post(Routes.threads(c.id), { signal: timeout(), body: { name, message: { content, allowed_mentions: mentions(true) } } });
    db.saveChannel(c.guild_id, thread);
    scanner.enqueue(thread.id);
    return { url: `/g/${c.guild_id}/c/${thread.id}` };
  }));

  app.get('/m/:id/raw', handle((req) => ({ content: target(req).data.content })));

  app.patch('/m/:id', json, handle(async (req) => {
    const row = own(req);
    const content = cleanText(req.body?.content);
    const m = await rest.patch(Routes.channelMessage(row.channel_id, row.id), { signal: timeout(), body: { content, allowed_mentions: { parse: [] } } });
    await scanner.handleEvent('MESSAGE_UPDATE', { ...m, guild_id: row.guild_id });
  }));

  app.delete('/m/:id', handle(async (req) => {
    const row = own(req);
    await rest.delete(Routes.channelMessage(row.channel_id, row.id), { signal: timeout() });
    await scanner.handleEvent('MESSAGE_DELETE', { id: row.id, channel_id: row.channel_id, guild_id: row.guild_id });
  }));

  app.post('/m/:id/react', json, handle(async (req) => {
    const row = target(req);
    const emoji = String(req.body?.emoji ?? '').trim();
    if (!emoji || emoji.length > 64) throw new Refused(400, 'Choisis un émoji.');
    const c = db.channel(row.channel_id);
    if (req.body.on && !bot.can(c).react) throw new Refused(403, 'Le bot n’a pas la permission de réagir dans ce salon.');
    const route = Routes.channelMessageOwnReaction(row.channel_id, row.id, encodeURIComponent(emoji));
    await (req.body.on ? rest.put(route, { signal: timeout() }) : rest.delete(route, { signal: timeout() }));
    const m = await rest.get(Routes.channelMessage(row.channel_id, row.id), { signal: timeout() });
    await scanner.handleEvent('MESSAGE_UPDATE', { ...m, guild_id: row.guild_id });
  }));

  // « Garder » reste dans l'archive locale : rien n'est envoyé à Discord.
  app.post('/m/:id/save', json, handle((req) => {
    const row = target(req);
    if (req.body?.saved === false) db.unkeep(row.id);
    else db.keep(row.id, String(req.body?.note ?? '').trim().slice(0, 1000));
  }));
}

export const canHaveThreads = (type) => !isThread(type) && [0, 5, 15, 16].includes(type);
