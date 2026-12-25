import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createBot } from './bot.js';
import { createWeb } from './web.js';

try {
  const config = loadConfig();
  const db = openDb(config.dbFile);
  const { client, scanner, bot } = createBot({ config, db });

  const server = createWeb({ config, db, scanner, bot, rest: client.rest }).listen(config.port, config.host, (err) => {
    if (err) {
      console.error(`Impossible d'ouvrir le port ${config.port} : ${err.message}`);
      process.exit(1);
    }
    console.log(`[web] dashboard : ${config.baseUrl}`);
  });

  const stop = async () => {
    server.closeAllConnections();
    server.close();
    await client.destroy();
    process.exit(0); // chaque page est déjà enregistrée, le scan reprendra tout seul
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await client.login(config.token);
} catch (e) {
  const hint = /disallowed intents/i.test(e.message)
    ? 'Active "Message Content Intent" dans l\'onglet Bot du portail développeur.'
    : e.code === 'TokenInvalid' ? 'DISCORD_TOKEN est invalide.' : e.message;
  console.error(`\n✖ ${hint}\n`);
  process.exit(1);
}
