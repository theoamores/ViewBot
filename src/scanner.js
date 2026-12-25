import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { Routes } from 'discord.js';

const PAGE = 100;
const EPOCH = 1420070400000n;
// Texte, vocal, annonces, scène, fils (annonce, public, privé) : tout ce qui contient des messages.
const READABLE = new Set([0, 2, 5, 13, 10, 11, 12]);
// Salons pouvant avoir des fils : texte, annonces, forum, média.
const THREAD_PARENTS = new Set([0, 5, 15, 16]);
export const isThread = (type) => type === 10 || type === 11 || type === 12;

export const snowflakeTime = (id) => Number((BigInt(id) >> 22n) + EPOCH);
export const snowflakeAt = (ms) => (BigInt(ms) - EPOCH) << 22n;
const byId = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

/**
 * Deux curseurs par salon, enregistrés après chaque page :
 *  - newest : tout est archivé jusqu'ici, au démarrage on rattrape ce qui suit ;
 *  - oldest : on remonte l'historique depuis ici jusqu'au premier message (complete).
 * Un arrêt en plein scan reprend donc exactement où il en était.
 */
export class Scanner extends EventEmitter {
  #queue = [];
  #queued = new Set();
  #active = new Map(); // salon -> serveur
  #syncing = new Set();
  #caughtUp = new Set();
  #reactions = new Set();

  constructor({ db, rest, concurrency = 4, retryDelay = 2000, log = console.log }) {
    super();
    Object.assign(this, { db, rest, concurrency, retryDelay, log });
  }

  async #get(route, query) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.rest.get(route, query && { query: new URLSearchParams(query) });
      } catch (e) {
        // Les 4xx sont définitifs ; discord.js gère déjà les limites de débit.
        if ((e.status >= 400 && e.status < 500) || attempt >= 5) throw e;
        await sleep(this.retryDelay * 2 ** (attempt - 1));
      }
    }
  }

  isBusy(guildId) {
    return this.#syncing.has(guildId) || [...this.#active.values()].includes(guildId) || this.#queue.some((c) => c.guild_id === guildId);
  }

  /** Une coupure a pu faire manquer des messages : le direct ne fait plus foi jusqu'au prochain rattrapage. */
  invalidate() { this.#caughtUp.clear(); }

  async scanGuild(guildId, { full = false } = {}) {
    if (this.#syncing.has(guildId) || (full && this.isBusy(guildId))) return false;
    this.#syncing.add(guildId);
    this.emit('progress');
    try {
      if (full) {
        for (const c of this.db.channels(guildId)) this.#caughtUp.delete(c.id);
        this.db.resetCursors(guildId);
      }
      await this.#syncStructure(guildId);
      for (const c of this.db.channels(guildId)) this.enqueue(c.id);
    } catch (e) {
      this.log(`[scan] serveur ${guildId} : ${e.message}`);
    } finally {
      this.#syncing.delete(guildId);
      this.emit('progress');
    }
    return true;
  }

  async #syncStructure(guildId) {
    const guild = await this.#get(Routes.guild(guildId), { with_counts: 'true' });
    this.db.saveGuild(guild);
    this.db.saveRoles(guildId, guild.roles ?? []);

    const channels = await this.#get(Routes.guildChannels(guildId));
    const alive = new Set(channels.map((c) => c.id));
    for (const c of channels) this.db.saveChannel(guildId, c);
    for (const c of this.db.channels(guildId)) {
      if (!isThread(c.type) && !alive.has(c.id)) this.db.deleteChannel(c.id);
    }

    const { threads } = await this.#get(Routes.guildActiveThreads(guildId));
    for (const t of threads) this.db.saveChannel(guildId, t);

    for (const parent of channels.filter((c) => THREAD_PARENTS.has(c.type))) {
      for (const kind of ['public', 'private']) {
        if (kind === 'private' && parent.type !== 0) continue;
        try {
          await this.#archivedThreads(guildId, parent.id, kind);
        } catch (e) {
          if (e.status !== 403) this.log(`[scan] fils ${kind} de #${parent.name} : ${e.message}`);
        }
      }
    }
  }

  async #archivedThreads(guildId, parentId, kind) {
    let before;
    for (;;) {
      const page = await this.#get(Routes.channelThreads(parentId, kind), { limit: '100', ...(before && { before }) });
      for (const t of page.threads) this.db.saveChannel(guildId, t);
      const next = page.threads.at(-1)?.thread_metadata?.archive_timestamp;
      if (!page.has_more || !next || next === before) return;
      before = next;
    }
  }

  enqueue(channelId) {
    const c = this.db.channel(channelId);
    if (!c || !READABLE.has(c.type) || this.#queued.has(c.id)) return;
    this.#queued.add(c.id);
    this.#queue.push(c);
    this.#pump();
  }

  #pump() {
    while (this.#active.size < this.concurrency && this.#queue.length) {
      const c = this.#queue.shift();
      this.#active.set(c.id, c.guild_id);
      this.#run(c.id).finally(() => {
        this.#active.delete(c.id);
        this.#queued.delete(c.id);
        this.emit('progress');
        this.#pump();
        if (!this.#active.size && !this.#syncing.size) this.emit('idle');
      });
    }
  }

  async #run(id) {
    const c = this.db.channel(id);
    if (!c) return;
    this.db.setState(id, 'scanning');
    try {
      await this.#scanChannel(c);
      this.db.setState(id, 'done');
      this.log(`[scan] #${c.name} terminé`);
    } catch (e) {
      const denied = e.status === 403;
      this.db.setState(id, denied ? 'denied' : 'error', denied ? 'Le bot n’a pas accès à ce salon' : e.message);
      this.log(`[scan] #${c.name} : ${denied ? 'accès refusé' : e.message}`);
    }
  }

  async #page(id, query) {
    const page = await this.#get(Routes.channelMessages(id), { limit: String(PAGE), ...query });
    return page.sort(byId);
  }

  async #scanChannel(c) {
    let { newest, oldest } = c;
    let complete = !!c.complete;

    if (!newest) {
      // Marge de 5 s pour ne pas toucher aux messages arrivés en direct pendant la requête.
      const now = snowflakeAt(Date.now() - 5000);
      const page = await this.#page(c.id);
      complete = page.length < PAGE;
      newest = page.at(-1)?.id;
      oldest = page[0]?.id;
      this.db.savePage(c, page, { low: complete ? 0 : oldest, high: now, newest, oldest, complete });
      this.emit('progress');
    } else {
      for (let full = true; full;) {
        const page = await this.#page(c.id, { after: newest });
        full = page.length === PAGE;
        if (!page.length) break;
        const last = page.at(-1).id;
        this.db.savePage(c, page, { low: newest, high: last, newest: last });
        newest = last;
        this.emit('progress');
      }
    }
    this.#caughtUp.add(c.id);

    while (!complete) {
      const high = oldest ?? newest;
      const page = await this.#page(c.id, { before: high });
      complete = page.length < PAGE;
      oldest = page[0]?.id ?? high;
      this.db.savePage(c, page, { low: complete ? 0 : oldest, high, oldest, complete });
      this.emit('progress');
    }
  }

  /** Archive tout de suite un message que le bot vient d'envoyer, sans attendre l'écho du gateway. */
  record(guildId, channelId, m) {
    this.db.saveMessage(guildId, channelId, m);
    this.emit('message', { action: 'create', channel: channelId, ids: [m.id] });
  }

  /** Relit le message une seule fois par rafale de réactions. */
  async #refreshReactions(guildId, channelId, id) {
    if (this.#reactions.has(id) || !this.db.message(id)) return;
    this.#reactions.add(id);
    await sleep(this.retryDelay);
    this.#reactions.delete(id);
    try {
      const m = await this.#get(Routes.channelMessage(channelId, id));
      if (!this.db.message(id)) return; // supprimé entre-temps
      this.db.saveMessage(guildId, channelId, m);
      this.emit('message', { action: 'update', channel: channelId, ids: [id] });
    } catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
    }
  }

  /** Applique un événement brut du gateway. */
  async handleEvent(type, d) {
    const guildId = d.guild_id;
    switch (type) {
      case 'MESSAGE_CREATE':
      case 'MESSAGE_UPDATE': {
        if (!d.author) return;
        if (!this.db.channel(d.channel_id)) {
          this.db.saveChannel(guildId, await this.#get(Routes.channel(d.channel_id)));
          this.enqueue(d.channel_id);
        }
        this.db.saveMessage(guildId, d.channel_id, d);
        if (type === 'MESSAGE_CREATE' && this.#caughtUp.has(d.channel_id)) this.db.setNewest(d.channel_id, d.id);
        this.emit('message', { action: type === 'MESSAGE_CREATE' ? 'create' : 'update', channel: d.channel_id, ids: [d.id] });
        return;
      }
      case 'MESSAGE_DELETE':
      case 'MESSAGE_DELETE_BULK': {
        const ids = d.ids ?? [d.id];
        this.db.deleteMessages(ids);
        this.emit('message', { action: 'delete', channel: d.channel_id, ids });
        return;
      }
      case 'MESSAGE_REACTION_ADD':
      case 'MESSAGE_REACTION_REMOVE':
      case 'MESSAGE_REACTION_REMOVE_ALL':
      case 'MESSAGE_REACTION_REMOVE_EMOJI':
        return this.#refreshReactions(guildId, d.channel_id, d.message_id);
      case 'CHANNEL_CREATE':
      case 'CHANNEL_UPDATE':
      case 'THREAD_CREATE':
      case 'THREAD_UPDATE':
        this.db.saveChannel(guildId, d);
        // Une mise à jour peut avoir donné l'accès au bot.
        if (type.endsWith('CREATE') || this.db.channel(d.id).state === 'denied') this.enqueue(d.id);
        return;
      case 'CHANNEL_DELETE':
      case 'THREAD_DELETE':
        this.db.deleteChannel(d.id);
    }
  }
}

/** Avancement estimé sur la période couverte, car Discord ne donne pas le nombre total de messages. */
export function channelProgress(c) {
  if (c.complete) return 100;
  if (!c.newest || !c.oldest) return 0;
  const start = snowflakeTime(c.id);
  const end = snowflakeTime(c.newest);
  if (end <= start) return 0;
  return Math.min(99, Math.max(0, Math.floor(((end - snowflakeTime(c.oldest)) / (end - start)) * 100)));
}
export const isReadable = (type) => READABLE.has(type);
