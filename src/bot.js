import { Client, Events, GatewayIntentBits, Options, PermissionFlagsBits as P } from 'discord.js';
import { Scanner } from './scanner.js';

// Lire, puis écrire. « Se connecter » est exigé par Discord pour lire le chat des salons vocaux.
const PERMISSIONS = P.ViewChannel | P.ReadMessageHistory | P.Connect |
  P.SendMessages | P.SendMessagesInThreads | P.AttachFiles | P.EmbedLinks | P.AddReactions;
export const inviteUrl = (clientId) => `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot&permissions=${PERMISSIONS}`;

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
      console.log(`[bot] pour l'inviter : ${inviteUrl(config.clientId)}`);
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

  /** Ce que le dashboard a besoin de savoir du bot. */
  const bot = {
    get id() { return client.user?.id ?? null; },
    get name() { return client.user?.displayName ?? 'le bot'; },
    /** Droits réels du bot dans un salon. Un fil archivé n'est pas en cache : on regarde son parent. */
    can({ id, parent_id: parent, type }) {
      const channel = client.channels.cache.get(id) ?? client.channels.cache.get(parent);
      const me = channel?.guild?.members.me;
      const perms = me && channel.permissionsFor(me);
      if (!perms) return { send: false, attach: false, react: false };
      const thread = type >= 10 && type <= 12;
      return {
        send: perms.has(P.ViewChannel) && perms.has(thread ? P.SendMessagesInThreads : P.SendMessages),
        attach: perms.has(P.AttachFiles),
        react: perms.has(P.AddReactions),
      };
    },
  };
  return { client, scanner, bot };
}
