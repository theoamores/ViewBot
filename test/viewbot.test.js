import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDb } from '../src/db.js';
import { Scanner } from '../src/scanner.js';
import { renderMarkdown } from '../src/markdown.js';
import { createSigner } from '../src/auth.js';
import { createWeb, dayToId, parseQuery } from '../src/web.js';

const G = '100000000000000000';
const C = '100000000000000001';
const T = '100000000000000002';
const X = '100000000000000003';
const id = (n) => String(200000000000000000n + BigInt(n));
const msg = (n, content = `message ${n}`) => ({
  id: id(n), channel_id: C, guild_id: G, type: 0, content, timestamp: '', mentions: [], attachments: [], embeds: [],
  author: { id: '300000000000000000', username: 'lea', global_name: 'Léa', avatar: null },
});

/** Imite les routes REST de Discord utilisées par le scanner. */
function fakeDiscord(count) {
  const store = new Map([[C, Array.from({ length: count }, (_, i) => msg(i + 1))], [T, [msg(9001, 'dans le fil')]]]);
  const api = { store, calls: 0, failAt: null, async get(route, opts) {
    const q = opts?.query ?? new URLSearchParams();
    if (route === `/guilds/${G}`) return { id: G, name: 'Test', roles: [] };
    if (route === `/guilds/${G}/channels`) return [{ id: C, name: 'general', type: 0, parent_id: null }, { id: X, name: 'secret', type: 0, parent_id: null }];
    if (route === `/guilds/${G}/threads/active`) return { threads: [] };
    if (route === `/channels/${C}/threads/archived/public`) return { threads: [{ id: T, name: 'fil', type: 11, parent_id: C }], has_more: false };
    if (route.includes('/threads/archived/')) return { threads: [], has_more: false };
    const ch = route.match(/^\/channels\/(\d+)\/messages$/)[1];
    if (ch === X) throw Object.assign(new Error('Missing Access'), { status: 403 });
    if (++api.calls === api.failAt) throw Object.assign(new Error('coupure'), { status: 400 });
    let list = store.get(ch);
    if (q.get('after')) return list.filter((m) => BigInt(m.id) > BigInt(q.get('after'))).slice(0, 100).reverse();
    if (q.get('before')) list = list.filter((m) => BigInt(m.id) < BigInt(q.get('before')));
    return list.slice(-100).reverse();
  } };
  return api;
}
const BOT = '600000000000000000';
const fakeBot = (can = true) => ({ id: BOT, name: 'ViewBot', can: () => ({ send: can, attach: can, react: can }) });
const make = (api) => {
  const db = openDb(':memory:');
  const scanner = new Scanner({ db, rest: api, retryDelay: 1, log() {} });
  const scan = async (o) => { const idle = once(scanner, 'idle'); await scanner.scanGuild(G, o); await idle; };
  return { db, scanner, scan };
};

test('récupère tout l’historique, les fils, et signale les salons interdits', async () => {
  const { db, scan } = make(fakeDiscord(1234));
  await scan();
  assert.equal(db.counts(G).get(C), 1234);
  assert.equal(db.counts(G).get(T), 1);
  assert.equal(db.channel(C).complete, 1);
  assert.equal(db.channel(X).state, 'denied');
});

test('reprend après une interruption et rattrape les nouveaux messages', async () => {
  const api = fakeDiscord(1000);
  const { db, scan } = make(api);
  api.failAt = 5;
  await scan();
  assert.ok(db.counts(G).get(C) < 1000);
  api.store.get(C).push(...Array.from({ length: 250 }, (_, i) => msg(2000 + i)));
  await scan();
  assert.equal(db.counts(G).get(C), 1250);
});

test('un message reçu en direct avant le rattrapage ne crée pas de trou', async () => {
  const api = fakeDiscord(150);
  const { db, scanner, scan } = make(api);
  await scan();
  scanner.invalidate();
  const late = Array.from({ length: 130 }, (_, i) => msg(3000 + i));
  api.store.get(C).push(...late);
  await scanner.handleEvent('MESSAGE_CREATE', late.at(-1));
  await scan();
  assert.equal(db.counts(G).get(C), 280);
});

test('le rescan complet retire ce qui a été supprimé sur Discord', async () => {
  const api = fakeDiscord(300);
  const { db, scan } = make(api);
  await scan();
  api.store.set(C, api.store.get(C).filter((_, i) => i !== 0 && i !== 150 && i !== 299));
  await scan({ full: true });
  assert.equal(db.counts(G).get(C), 297);
  assert.equal(db.message(id(151)), undefined);
});

test('événements en direct et recherche', async () => {
  const { db, scanner, scan } = make(fakeDiscord(5));
  await scan();
  await scanner.handleEvent('MESSAGE_CREATE', msg(500, 'Réunion demain'));
  const find = (q) => db.search(G, { ...parseQuery(q), limit: 10 }).length;
  assert.equal(find('reunion de:lea dans:general'), 1);
  assert.equal(find('reunion de:paul'), 0);
  await scanner.handleEvent('MESSAGE_UPDATE', msg(500, 'Annulé'));
  assert.equal(find('reunion'), 0);
  await scanner.handleEvent('MESSAGE_DELETE', { id: id(500), channel_id: C, guild_id: G });
  assert.equal(find('annule'), 0);
  await scanner.handleEvent('CHANNEL_DELETE', { id: C, guild_id: G });
  assert.equal(db.counts(G).size, 0);
});

test('dates de recherche : après inclus, avant exclu', () => {
  const q = parseQuery('fête après:2026-01-10 avant:2026-03-01');
  assert.deepEqual([q.text, q.from, q.to], ['fête', '2026-01-10', '2026-02-28']);
  assert.equal(parseQuery('avant:demain').text, 'avant:demain');
  assert.ok(BigInt(dayToId('2026-01-10')) < BigInt(dayToId('2026-01-10', 1)));
});

test('une réaction met à jour le message archivé', async () => {
  const api = fakeDiscord(3);
  const { db, scanner, scan } = make(api);
  await scan();
  const rest = api.get;
  api.get = async (route, o) => (route.endsWith(`/messages/${id(2)}`) ? { ...msg(2), reactions: [{ emoji: { name: '👍' }, count: 4 }] } : rest(route, o));
  await scanner.handleEvent('MESSAGE_REACTION_ADD', { guild_id: G, channel_id: C, message_id: id(2) });
  assert.equal(db.message(id(2)).data.reactions[0].count, 4);
});

test('le markdown ne laisse passer aucun HTML', () => {
  for (const s of ['<img src=x onerror=alert(1)>', '`<script>`', '[x](javascript:alert(1))', 'https://a.fr/"onmouseover="x', '```html\n<b>```', '\u00000\u0000<i>']) {
    const html = renderMarkdown(s);
    assert.doesNotMatch(html, /<(img|script|b|i)\b|href="javascript|"onmouseover="/, s);
  }
  assert.equal(renderMarkdown('**a** _b_ <@1>', { user: () => 'Léa' }), '<strong>a</strong> <em>b</em> <span class="mention">@Léa</span>');
});

test('seul le développeur entre dans le dashboard', async (t) => {
  const { db, scanner, scan } = make(fakeDiscord(80));
  await scan();
  const config = { developerId: '400000000000000000', sessionSecret: 'secret', baseUrl: 'http://localhost', clientId: '1', clientSecret: 's' };
  const server = createWeb({ config, db, scanner, rest: {}, bot: fakeBot() }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const get = (path, token) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    redirect: 'manual', headers: { accept: 'text/html', connection: 'close', ...(token && { cookie: `vb_session=${token}` }) } });
  const sign = (user, kind = 'session', secret = 'secret') => createSigner(secret).sign({ kind, id: user }, 60);

  const pages = ['/', `/g/${G}`, `/g/${G}/c/${C}`, `/g/${G}/c/${C}/messages?before=${id(50)}`, `/m/${id(1)}`, `/g/${G}/search?q=message`, `/g/${G}/c/${C}/pins`, `/g/${G}/c/${C}/files`, `/g/${G}/u/300000000000000000`, `/g/${G}/saved`, `/g/${G}/scan`, `/g/${G}/find?q=ge`, `/g/${G}/c/${C}/threads`, `/g/${G}/c/${C}/export/txt`, `/g/${G}/c/${C}/export/json`, '/events', `/media/${id(1)}/0`];
  for (const p of pages) {
    for (const token of [null, 'faux.jeton', sign('500000000000000000'), sign(config.developerId, 'state'), sign(config.developerId, 'session', 'autre')]) {
      const r = await get(p, token);
      assert.equal(r.status, 302, p);
      assert.equal(r.headers.get('location'), '/login');
    }
  }
  const ok = sign(config.developerId);
  for (const p of pages.slice(1, 15)) assert.equal((await get(p, ok)).status, 200, p);
  assert.match(await (await get(`/g/${G}/c/${C}`, ok)).text(), /message 80/);
  assert.equal((await (await get(`/g/${G}/c/${C}/export/json`, ok)).json()).length, 80);
  assert.match((await get(`/g/${G}/c/${C}?date=2016-01-01`, ok)).headers.get('location'), /around=/);
});

test('écrire depuis le dashboard', async (t) => {
  const { db, scanner, scan } = make(fakeDiscord(5));
  await scan();
  const calls = [];
  let refuse = null;
  const answer = (method) => async (route, o) => {
    calls.push({ method, route, ...o });
    if (refuse) throw Object.assign(new Error('non'), refuse);
    const mine = { ...msg(700, o?.body?.content ?? 'x'), author: { id: BOT, username: 'viewbot' } };
    return method === 'get' ? { ...msg(2), reactions: [{ emoji: { name: '👍' }, count: 1, me: true }] } : mine;
  };
  const rest = Object.fromEntries(['get', 'post', 'patch', 'put', 'delete'].map((m) => [m, answer(m)]));
  const config = { developerId: '400000000000000000', sessionSecret: 'secret', baseUrl: 'http://localhost', clientId: '1', clientSecret: 's' };
  let allowed = true;
  const server = createWeb({ config, db, scanner, rest, bot: { ...fakeBot(), can: () => fakeBot(allowed).can() } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const cookie = `vb_session=${createSigner('secret').sign({ kind: 'session', id: config.developerId }, 60)}`;
  const call = (method, path, body, headers = {}) => fetch(url + path, { method,
    body: body instanceof FormData ? body : body && JSON.stringify(body),
    headers: { cookie, origin: url, connection: 'close', ...(body && !(body instanceof FormData) && { 'content-type': 'application/json' }), ...headers } });
  const form = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  const path = `/g/${G}/c/${C}/messages`;

  // Sans session, ou depuis un autre site, rien ne part.
  assert.equal((await call('POST', path, form({ content: 'a' }), { cookie: '' })).status, 401);
  assert.equal((await call('POST', path, form({ content: 'a' }), { origin: 'http://localhost:9999' })).status, 403);
  assert.equal((await call('POST', path, form({ content: 'a' }), { origin: 'null' })).status, 403);
  assert.equal(calls.length, 0);

  const files = form({ content: '@everyone salut', ping: '1', reply: id(3), nonce: 'abcdefgh-1' });
  files.append('files', new Blob(['données'], { type: 'text/plain' }), 'note.txt');
  assert.equal((await call('POST', path, files)).status, 200);
  assert.deepEqual(calls[0].body.allowed_mentions, { parse: ['users'], replied_user: true });
  assert.equal(calls[0].body.message_reference.message_id, id(3));
  assert.equal(calls[0].body.enforce_nonce, true);
  assert.equal(calls[0].files[0].data.toString(), 'données');
  assert.equal(db.message(id(700)).data.content, '@everyone salut');

  assert.equal((await call('POST', path, form({ content: '  ' }))).status, 400);
  assert.equal((await call('POST', path, form({ content: 'a'.repeat(2001) }))).status, 400);
  allowed = false;
  assert.equal((await call('POST', path, form({ content: 'a' }))).status, 403);
  allowed = true;
  refuse = { code: 50013, status: 403 };
  assert.match((await (await call('POST', path, form({ content: 'a' }))).json()).error, /permission/);
  refuse = null;

  // Seuls les messages du bot sont modifiables.
  assert.equal((await call('PATCH', `/m/${id(1)}`, { content: 'pirate' })).status, 403);
  assert.equal((await call('DELETE', `/m/${id(1)}`)).status, 403);
  assert.equal((await call('PATCH', `/m/${id(700)}`, { content: 'corrigé' })).status, 200);
  assert.equal(db.message(id(700)).data.content, 'corrigé');
  assert.equal((await call('DELETE', `/m/${id(700)}`)).status, 200);
  assert.equal(db.message(id(700)), undefined);

  assert.equal((await call('POST', `/m/${id(2)}/react`, { emoji: '👍', on: true })).status, 200);
  assert.equal(db.message(id(2)).data.reactions[0].me, true);

  assert.equal((await call('POST', `/m/${id(2)}/save`, { note: 'à relire' })).status, 200);
  assert.match(await (await call('GET', `/g/${G}/saved`)).text(), /à relire/);
  await scanner.handleEvent('MESSAGE_DELETE', { id: id(2), channel_id: C, guild_id: G });
  assert.equal(db.kept(G).length, 0);
});
