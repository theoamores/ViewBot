import { DatabaseSync } from 'node:sqlite';

// Les identifiants Discord dépassent 2^53 : on les stocke en INTEGER 64 bits,
// on les passe en BigInt et on les relit en texte.
const big = (v) => (v === null || v === undefined ? null : BigInt(v));

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS guilds (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, icon TEXT, members INTEGER
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY, guild_id INTEGER NOT NULL, parent_id INTEGER,
  name TEXT NOT NULL, type INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0, topic TEXT,
  newest INTEGER, oldest INTEGER, complete INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending', error TEXT
);
CREATE INDEX IF NOT EXISTS channels_guild ON channels (guild_id, parent_id);
CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY, guild_id INTEGER NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL, display TEXT NOT NULL, avatar TEXT, bot INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, guild_id INTEGER NOT NULL, channel_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL, has_files INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel_id, id);
CREATE INDEX IF NOT EXISTS messages_guild ON messages (guild_id, id);
CREATE INDEX IF NOT EXISTS messages_count ON messages (guild_id, channel_id, id);
CREATE INDEX IF NOT EXISTS messages_author ON messages (guild_id, author_id, id);
CREATE TABLE IF NOT EXISTS saved (
  message_id INTEGER PRIMARY KEY, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
`;

const MSG = 'SELECT CAST(m.id AS TEXT) id, CAST(m.channel_id AS TEXT) channel_id, CAST(m.guild_id AS TEXT) guild_id, m.data FROM messages m';
const CHAN = `SELECT CAST(id AS TEXT) id, CAST(guild_id AS TEXT) guild_id, CAST(parent_id AS TEXT) parent_id, name, type,
  position, topic, CAST(newest AS TEXT) newest, CAST(oldest AS TEXT) oldest, complete, state, error FROM channels`;

const pickUser = (u) => ({ id: u.id, name: u.global_name || u.username, username: u.username, avatar: u.avatar ?? null, bot: !!u.bot });

/** Ne garde du message brut que ce que le dashboard affiche. */
export function trimMessage(m) {
  const out = {
    type: m.type ?? 0,
    content: m.content ?? '',
    edited: m.edited_timestamp ?? null,
    pinned: !!m.pinned,
    webhook: !!m.webhook_id,
    author: pickUser(m.author),
    attachments: (m.attachments ?? []).map(({ filename, size, url, content_type, width, height, description }) =>
      ({ filename, size, url, content_type, width, height, description })),
    embeds: m.embeds ?? [],
    reactions: (m.reactions ?? []).map(({ emoji, count, me }) => ({ emoji, count, me: !!me })),
    stickers: (m.sticker_items ?? []).map(({ name }) => name),
  };
  if (m.poll) out.poll = { question: m.poll.question?.text ?? '', answers: (m.poll.answers ?? []).map((a) => a.poll_media?.text ?? '') };
  if (m.referenced_message) {
    const r = m.referenced_message;
    out.reply = { id: r.id, name: pickUser(r.author).name, content: (r.content ?? '').slice(0, 160) };
  } else if (m.message_reference?.message_id && m.type === 19) {
    out.reply = { id: m.message_reference.message_id, name: null, content: '' };
  }
  const snap = m.message_snapshots?.[0]?.message;
  if (snap) {
    out.forward = { content: snap.content ?? '', embeds: snap.embeds ?? [] };
    out.attachments.push(...(snap.attachments ?? []).map(({ filename, size, url, content_type, width, height }) =>
      ({ filename, size, url, content_type, width, height })));
  }
  return out;
}

const searchBody = (d) => [
  d.content, d.forward?.content, d.poll?.question, ...(d.poll?.answers ?? []),
  ...d.attachments.map((a) => a.filename),
  ...d.embeds.flatMap((e) => [e.title, e.description, ...(e.fields ?? []).flatMap((f) => [f.name, f.value])]),
].filter(Boolean).join('\n');

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const cache = new Map();
  const q = (sql) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  const tx = (fn) => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  const saveUser = (u) => {
    const p = pickUser(u);
    q(`INSERT INTO users VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
       username=excluded.username, display=excluded.display, avatar=excluded.avatar, bot=excluded.bot`)
      .run(big(p.id), p.username, p.name, p.avatar, p.bot ? 1 : 0);
  };
  const dropMessage = (id) => {
    q('DELETE FROM saved WHERE message_id=?').run(big(id));
    q('DELETE FROM messages WHERE id=?').run(big(id));
    q('DELETE FROM search WHERE rowid=?').run(big(id));
  };
  const putMessage = (guildId, channelId, raw) => {
    const d = trimMessage(raw);
    if (!raw.webhook_id) saveUser(raw.author);
    for (const u of raw.mentions ?? []) saveUser(u);
    q('INSERT OR REPLACE INTO messages VALUES (?,?,?,?,?,?)')
      .run(big(raw.id), big(guildId), big(channelId), big(raw.author.id), d.attachments.length ? 1 : 0, JSON.stringify(d));
    q('DELETE FROM search WHERE rowid=?').run(big(raw.id));
    const body = searchBody(d);
    if (body) q('INSERT INTO search (rowid, body) VALUES (?,?)').run(big(raw.id), body);
  };
  const parse = (row) => row && { ...row, data: JSON.parse(row.data) };
  const wipeChannel = (id) => {
    q('DELETE FROM saved WHERE message_id IN (SELECT id FROM messages WHERE channel_id=?)').run(big(id));
    q('DELETE FROM search WHERE rowid IN (SELECT id FROM messages WHERE channel_id=?)').run(big(id));
    q('DELETE FROM messages WHERE channel_id=?').run(big(id));
    q('DELETE FROM channels WHERE id=?').run(big(id));
  };

  return {
    close: () => db.close(),

    saveGuild: (g) => q(`INSERT INTO guilds VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, icon=excluded.icon, members=excluded.members`)
      .run(big(g.id), g.name, g.icon ?? null, g.approximate_member_count ?? g.member_count ?? null),
    guilds: () => q('SELECT CAST(id AS TEXT) id, name, icon, members FROM guilds ORDER BY name').all(),
    guild: (id) => q('SELECT CAST(id AS TEXT) id, name, icon, members FROM guilds WHERE id=?').get(big(id)),

    saveRoles: (guildId, roles) => tx(() => {
      q('DELETE FROM roles WHERE guild_id=?').run(big(guildId));
      for (const r of roles) q('INSERT INTO roles VALUES (?,?,?)').run(big(r.id), big(guildId), r.name);
    }),
    roleName: (id) => q('SELECT name FROM roles WHERE id=?').get(big(id))?.name,
    userName: (id) => q('SELECT display FROM users WHERE id=?').get(big(id))?.display,

    saveChannel: (guildId, c) => q(`INSERT INTO channels (id,guild_id,parent_id,name,type,position,topic) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, type=excluded.type,
      position=excluded.position, topic=excluded.topic`)
      .run(big(c.id), big(guildId), big(c.parent_id), c.name ?? '?', c.type, c.position ?? 0, c.topic ?? null),
    channel: (id) => q(`${CHAN} WHERE id=?`).get(big(id)),
    channels: (guildId) => q(`${CHAN} WHERE guild_id=? ORDER BY position, id`).all(big(guildId)),
    /** Supprime un salon, ses fils et tous leurs messages. */
    deleteChannel: (id) => tx(() => {
      for (const t of q('SELECT CAST(id AS TEXT) id FROM channels WHERE parent_id=? AND type IN (10,11,12)').all(big(id))) wipeChannel(t.id);
      wipeChannel(id);
    }),
    setState: (id, state, error = null) => q('UPDATE channels SET state=?, error=? WHERE id=?').run(state, error, big(id)),
    setNewest: (id, v) => q('UPDATE channels SET newest=? WHERE id=? AND (newest IS NULL OR newest<?)').run(big(v), big(id), big(v)),
    resetCursors: (guildId) => q("UPDATE channels SET newest=NULL, oldest=NULL, complete=0, state='pending', error=NULL WHERE guild_id=?").run(big(guildId)),

    /**
     * Enregistre une page et ses curseurs d'un seul bloc. Les messages stockés strictement entre
     * low et high mais absents de la page ont été supprimés sur Discord : on les retire aussi.
     */
    savePage: (channel, page, { low, high, newest, oldest, complete }) => tx(() => {
      const ids = new Set(page.map((m) => m.id));
      for (const { id } of q('SELECT CAST(id AS TEXT) id FROM messages WHERE channel_id=? AND id>? AND id<?').all(big(channel.id), big(low), big(high))) {
        if (!ids.has(id)) dropMessage(id);
      }
      for (const m of page) putMessage(channel.guild_id, channel.id, m);
      if (newest !== undefined) q('UPDATE channels SET newest=? WHERE id=?').run(big(newest), big(channel.id));
      if (oldest !== undefined) q('UPDATE channels SET oldest=? WHERE id=?').run(big(oldest), big(channel.id));
      if (complete) q('UPDATE channels SET complete=1 WHERE id=?').run(big(channel.id));
    }),
    saveMessage: (guildId, channelId, m) => tx(() => putMessage(guildId, channelId, m)),
    deleteMessages: (ids) => tx(() => ids.forEach(dropMessage)),

    message: (id) => parse(q(`${MSG} WHERE m.id=?`).get(big(id))),
    /** Toujours renvoyé du plus ancien au plus récent. */
    before: (channelId, id, n) => q(`${MSG} WHERE m.channel_id=? AND m.id<? ORDER BY m.id DESC LIMIT ?`)
      .all(big(channelId), id ? big(id) : 2n ** 63n - 1n, n).reverse().map(parse),
    after: (channelId, id, n) => q(`${MSG} WHERE m.channel_id=? AND m.id>? ORDER BY m.id LIMIT ?`).all(big(channelId), big(id), n).map(parse),

    counts: (guildId) => new Map(q(`SELECT CAST(channel_id AS TEXT) id, COUNT(*) n FROM messages WHERE guild_id=? GROUP BY channel_id`)
      .all(big(guildId)).map((r) => [r.id, r.n])),
    /** Dernier message archivé de chaque salon, pour signaler les non-lus. */
    latest: (guildId) => new Map(q('SELECT CAST(channel_id AS TEXT) id, CAST(MAX(id) AS TEXT) last FROM messages WHERE guild_id=? GROUP BY channel_id')
      .all(big(guildId)).map((r) => [r.id, r.last])),
    /** Nombre de messages entre deux identifiants (bas inclus, haut exclu). */
    countBetween: (channelId, low, high) => q('SELECT COUNT(*) n FROM messages WHERE channel_id=? AND id>=? AND id<?')
      .get(big(channelId), big(low), big(high)).n,

    note: (id) => q('SELECT note FROM saved WHERE message_id=?').get(big(id))?.note,
    keep: (id, note = '') => q('INSERT INTO saved VALUES (?,?,?) ON CONFLICT(message_id) DO UPDATE SET note=excluded.note').run(big(id), note, Date.now()),
    unkeep: (id) => q('DELETE FROM saved WHERE message_id=?').run(big(id)),
    kept: (guildId) => q(`${MSG} JOIN saved s ON s.message_id=m.id WHERE m.guild_id=? ORDER BY s.at DESC LIMIT 500`).all(big(guildId)).map(parse),

    members: (guildId) => q(`SELECT CAST(u.id AS TEXT) id, u.display name, u.username FROM users u
      WHERE EXISTS (SELECT 1 FROM messages m WHERE m.guild_id=? AND m.author_id=u.id)`).all(big(guildId)),
    pins: (channelId) => q(`${MSG} WHERE m.channel_id=? AND json_extract(m.data,'$.pinned')=1 ORDER BY m.id DESC LIMIT 250`).all(big(channelId)).map(parse),
    files: (channelId, before, n) => q(`${MSG} WHERE m.channel_id=? AND m.has_files=1 AND m.id<? ORDER BY m.id DESC LIMIT ?`)
      .all(big(channelId), before ? big(before) : 2n ** 63n - 1n, n).map(parse),
    user: (id) => q('SELECT CAST(id AS TEXT) id, username, display name, avatar, bot FROM users WHERE id=?').get(big(id)),
    userChannels: (guildId, userId) => q(`SELECT CAST(channel_id AS TEXT) id, COUNT(*) n, CAST(MIN(id) AS TEXT) first FROM messages
      WHERE guild_id=? AND author_id=? GROUP BY channel_id ORDER BY n DESC`).all(big(guildId), big(userId)),
    userMessages: (guildId, userId, before, n) => q(`${MSG} WHERE m.guild_id=? AND m.author_id=? AND m.id<? ORDER BY m.id DESC LIMIT ?`)
      .all(big(guildId), big(userId), before ? big(before) : 2n ** 63n - 1n, n).map(parse),
    topAuthors: (channelId, n = 5) => q(`SELECT CAST(u.id AS TEXT) id, u.display name, COUNT(*) n FROM messages m
      JOIN users u ON u.id=m.author_id WHERE m.channel_id=? GROUP BY u.id ORDER BY n DESC LIMIT ?`).all(big(channelId), n),

    search: (guildId, { text, author, channel, files, since, until, before, limit }) => {
      const where = ['m.guild_id=?'];
      const args = [big(guildId)];
      const terms = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
      if (terms.length) {
        where.push('m.id IN (SELECT rowid FROM search WHERE search MATCH ?)');
        args.push(terms.map((t) => `"${t}"*`).join(' '));
      }
      const like = (v) => `%${v.replace(/[\\%_]/g, '\\$&')}%`;
      if (author) {
        where.push("m.author_id IN (SELECT id FROM users WHERE username LIKE ? ESCAPE '\\' OR display LIKE ? ESCAPE '\\')");
        args.push(like(author), like(author));
      }
      if (channel) {
        where.push("m.channel_id IN (SELECT id FROM channels WHERE guild_id=? AND name LIKE ? ESCAPE '\\')");
        args.push(big(guildId), like(channel));
      }
      if (since) { where.push('m.id>=?'); args.push(big(since)); }
      if (until) { where.push('m.id<?'); args.push(big(until)); }
      if (files) where.push('m.has_files=1');
      if (before) { where.push('m.id<?'); args.push(big(before)); }
      return db.prepare(`${MSG} WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ?`).all(...args, limit).map(parse);
    },
  };
}
