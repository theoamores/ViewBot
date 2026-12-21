import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const WEEK = 7 * 24 * 3600;
const API = 'https://discord.com/api/v10';

export function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
}

export function createSigner(secret) {
  const mac = (body) => createHmac('sha256', secret).update(body).digest();
  return {
    sign(payload, seconds) {
      const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + seconds * 1000 })).toString('base64url');
      return `${body}.${mac(body).toString('base64url')}`;
    },
    verify(token) {
      const [body, sig] = (token ?? '').split('.');
      if (!body || !sig) return null;
      const given = Buffer.from(sig, 'base64url');
      const expected = mac(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      const data = JSON.parse(Buffer.from(body, 'base64url'));
      return data.exp > Date.now() ? data : null;
    },
  };
}

/** Connexion via Discord, réservée au seul compte DEVELOPER_ID. */
export function setupAuth(app, config) {
  const signer = createSigner(config.sessionSecret);
  const cookie = { httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https:'), path: '/' };
  const redirectUri = `${config.baseUrl}/auth/callback`;
  const session = (req) => {
    const s = signer.verify(readCookie(req, 'vb_session'));
    return s?.kind === 'session' && s.id === config.developerId ? s : null;
  };

  app.get('/login', (req, res) => {
    if (session(req)) return res.redirect('/');
    res.render('login', { error: null });
  });
  app.get('/auth/start', (req, res) => {
    const state = randomBytes(16).toString('hex');
    res.cookie('vb_state', signer.sign({ kind: 'state', state }, 600), { ...cookie, maxAge: 600_000 });
    res.redirect(`https://discord.com/oauth2/authorize?${new URLSearchParams({
      client_id: config.clientId, response_type: 'code', scope: 'identify', redirect_uri: redirectUri, state,
    })}`);
  });
  app.get('/auth/callback', async (req, res) => {
    const saved = signer.verify(readCookie(req, 'vb_state'));
    res.clearCookie('vb_state', cookie);
    const fail = (status, error) => res.status(status).render('login', { error });
    if (saved?.kind !== 'state' || saved.state !== req.query.state || typeof req.query.code !== 'string') {
      return fail(400, 'La connexion a expiré ou a été annulée. Réessaie.');
    }
    let user;
    try {
      const token = await fetch(`${API}/oauth2/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code', code: req.query.code, redirect_uri: redirectUri,
          client_id: config.clientId, client_secret: config.clientSecret,
        }),
      });
      if (!token.ok) throw new Error(`jeton refusé (${token.status})`);
      const { access_token } = await token.json();
      const me = await fetch(`${API}/users/@me`, { headers: { authorization: `Bearer ${access_token}` } });
      if (!me.ok) throw new Error(`profil refusé (${me.status})`);
      user = await me.json();
    } catch (e) {
      console.error('[auth]', e.message);
      return fail(502, 'Discord n’a pas validé la connexion. Vérifie CLIENT_ID, CLIENT_SECRET et l’adresse de redirection.');
    }
    if (user.id !== config.developerId) {
      console.warn(`[auth] accès refusé au compte ${user.id}`);
      return fail(403, 'Ce compte n’est pas autorisé. Seul le développeur a accès à cette archive.');
    }
    res.cookie('vb_session', signer.sign({ kind: 'session', id: user.id }, WEEK), { ...cookie, maxAge: WEEK * 1000 });
    res.redirect('/');
  });
  app.post('/logout', (req, res) => {
    res.clearCookie('vb_session', cookie);
    res.redirect('/login');
  });

  // Tout ce qui est déclaré après cette ligne exige la session du développeur.
  app.use((req, res, next) => {
    if (session(req)) return next();
    if (req.method === 'GET' && req.accepts(['html', 'json']) === 'html' && !req.get('x-fragment')) return res.redirect('/login');
    res.status(401).send('Connexion requise');
  });
}
