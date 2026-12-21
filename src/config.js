import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');

function sessionSecret(dataDir) {
  const file = path.join(dataDir, 'session.key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  return readFileSync(file, 'utf8').trim();
}

export function loadConfig() {
  const envFile = path.join(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = process.env;

  const missing = ['DISCORD_TOKEN', 'CLIENT_ID', 'CLIENT_SECRET', 'DEVELOPER_ID'].filter((k) => !env[k]?.trim());
  if (missing.length) {
    throw new Error(`Configuration incomplète, à renseigner dans .env : ${missing.join(', ')}`);
  }
  if (!/^\d{17,20}$/.test(env.DEVELOPER_ID.trim())) {
    throw new Error('DEVELOPER_ID doit être ton identifiant numérique Discord (pas ton pseudo).');
  }

  const dataDir = path.join(ROOT, 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const port = Number(env.PORT) || 3000;

  return {
    token: env.DISCORD_TOKEN.trim(),
    clientId: env.CLIENT_ID.trim(),
    clientSecret: env.CLIENT_SECRET.trim(),
    developerId: env.DEVELOPER_ID.trim(),
    guildIds: (env.GUILD_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
    host: env.HOST || '127.0.0.1',
    port,
    concurrency: Math.min(Math.max(Number(env.SCAN_CONCURRENCY) || 4, 1), 10),
    dbFile: path.join(dataDir, 'archive.db'),
    sessionSecret: sessionSecret(dataDir),
  };
}
