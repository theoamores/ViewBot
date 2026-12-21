# ViewBot

Bot Discord qui archive tout l'historique d'un serveur (salons, vocaux, forums, fils) et le rend consultable dans un dashboard privé.

## Installation

1. Sur https://discord.com/developers/applications, crée une application.
2. **Bot** : copie le token et active **Message Content Intent**.
3. **OAuth2** : copie le Client ID et le Client Secret, puis ajoute la redirection `http://localhost:3000/auth/callback`.
4. Remplis `.env`. `DEVELOPER_ID` est ton identifiant Discord (mode développeur activé, clic droit sur ton profil, « Copier l'identifiant »).
5. `npm install`, puis `npm start`. Si le bot n'est sur aucun serveur, le lien d'invitation s'affiche dans le terminal.

Dashboard : http://localhost:3000

## À savoir

- **Durée** : Discord livre 100 messages par requête et limite le débit. Un gros serveur peut prendre des heures. Un arrêt ne fait rien perdre, le scan reprend où il en était.
- **Salons privés** : le bot ne lit que ce que ses rôles lui permettent. Les autres apparaissent « accès refusé ». Les fils privés archivés demandent en plus « Gérer les fils ».
- **Suppressions** : un message supprimé sur Discord l'est aussi de l'archive. Si le bot était éteint à ce moment-là, « Tout rescanner » remet l'archive en accord.
- **Fichiers** : images et pièces jointes restent hébergées par Discord, seuls les messages sont stockés.
- **Données** : tout est dans `data/`, non chiffré. Ne partage ni ce dossier ni `.env`.
- **Mise en ligne** : passe par un proxy HTTPS, change `BASE_URL` et la redirection OAuth2.

## Recherche

`mot`, `de:pseudo`, `dans:salon`, `avec:fichier`, `apres:2026-01-31`, `avant:2026-03-01`, combinables. La page de recherche propose aussi ces filtres en formulaire.

## Raccourcis

`Ctrl K` trouver un salon, `/` chercher un message, flèches pour passer d'une image à l'autre.

## Tests

`npm test`
