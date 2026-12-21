import { Client, Events, GatewayIntentBits, Options } from 'discord.js';
import { Scanner } from './scanner.js';

export function createBot({ config, db }) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.MessageContent],
    // Tout est en base : inutile de garder les messages en mémoire.
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 0 }),
  });
  const scanner = new Scanner({ db, rest: client.rest, concurrency: config.concurrency });
  const allowed = (id) => !!id && (!config.guildIds.length || config.guildIds.includes(id));

  const scanAll = async () => {
    for (const id of client.guilds.cache.keys()) if (allowed(id)) await scanner.scanGuild(id);
  };

  client.once(Events.ClientReady, () => {
    console.log(`[bot] connecté : ${client.user.tag}, ${client.guilds.cache.size} serveur(s)`);
    if (!client.guilds.cache.size) {
      console.log(`[bot] pour l'inviter : https://discord.com/oauth2/authorize?client_id=${config.clientId}&scope=bot&permissions=1115136`);
    }
    scanAll();
    // Nouvelle session (et non reprise) : des événements ont pu être perdus entre-temps.
    client.on(Events.ShardReady, () => { scanner.invalidate(); scanAll(); });
  });
  client.on(Events.GuildCreate, (g) => { if (allowed(g.id)) scanner.scanGuild(g.id); });
  client.on(Events.Raw, (p) => {
    if (!p.t || !allowed(p.d?.guild_id)) return;
    scanner.handleEvent(p.t, p.d).catch((e) => console.error(`[bot] ${p.t} : ${e.message}`));
  });
  client.on(Events.Error, (e) => console.error('[bot]', e.message));
  scanner.on('idle', () => console.log('[scan] tout est à jour, écoute en direct'));

  return { client, scanner };
}
