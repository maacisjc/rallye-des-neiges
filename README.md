# Rallye des Neiges

Application web mobile pour organiser un jeu de piste à ski à San Sicario. Les équipes suivent un parcours personnalisé, valident des balises physiques par QR code ou NFC et débloquent des indices. L'organisation configure la partie et suit la progression depuis un espace d'administration.

L'interface est en français et conçue pour être utilisée principalement sur téléphone, y compris dans des conditions de réseau variables.

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Technologies](#technologies)
- [Structure du projet](#structure-du-projet)
- [Prérequis](#prérequis)
- [Installation locale](#installation-locale)
- [Configuration](#configuration)
- [Configuration de Supabase](#configuration-de-supabase)
- [Utilisation](#utilisation)
- [Routes de l'application](#routes-de-lapplication)
- [Mode hors ligne et installation mobile](#mode-hors-ligne-et-installation-mobile)
- [Sécurité et données](#sécurité-et-données)
- [Commandes disponibles](#commandes-disponibles)
- [Déploiement](#déploiement)
- [Dépannage](#dépannage)

## Fonctionnalités

### Pour les équipes

- Créer un compte d'équipe ou se connecter avec son nom et son mot de passe.
- Consulter l'état de la partie, l'étape en cours et la progression du parcours.
- Visualiser la balise objectif et, si ses coordonnées sont disponibles, sa position sur la carte.
- Valider une balise en scannant son QR code ou sa puce NFC.
- Débloquer les indices au fil des étapes et consulter les balises déjà validées.
- Synchroniser automatiquement l'état de l'équipe.
- Mettre en file d'attente les scans réalisés hors ligne et tenter de les synchroniser au retour du réseau.

### Pour l'organisation

- Protéger l'espace organisateur par un mot de passe.
- Créer, modifier et supprimer des balises; renseigner leurs coordonnées GPS.
- Générer et imprimer les QR codes des balises.
- Créer et gérer les indices associés aux étapes.
- Gérer les équipes et leurs parcours.
- Générer des parcours distincts pour les équipes ou régénérer celui d'une équipe.
- Démarrer, mettre en attente ou terminer la partie.
- Suivre la progression, les scans, les statistiques et les alertes GPS.
- Consulter la fiche détaillée d'une équipe et intervenir sur sa progression.

## Technologies

- [Next.js](https://nextjs.org/) 16 avec App Router
- React 19 et TypeScript
- Tailwind CSS 4
- Supabase et PostgreSQL (accès serveur via `@supabase/supabase-js`)
- Leaflet et React Leaflet pour la carte
- `jsqr` pour la lecture des QR codes et `qrcode` pour leur génération
- Service worker et manifestes Web App pour l'expérience mobile installable

## Structure du projet

```text
app/
  admin/                 Interface d'administration et fiche détaillée d'équipe
  api/                   Routes API Next.js
  lobby/                 Salle d'attente avant le top départ
  scan/                  Traitement d'un lien de scan
  page.tsx               Accueil, connexion et tableau de bord équipe
components/              Composants d'interface réutilisables
lib/                     Types, formatage, géométrie et accès serveur Supabase
public/                  Icônes, manifestes, service worker et ressources cartographiques
supabase/
  schema.sql             Schéma initial de base
  migrations/            Migrations SQL chronologiques (source de vérité à jour)
docs/                    Documentation et notes de projet
```

Les principales pages sont [l'accueil](./app/page.tsx), [la salle d'attente](./app/lobby/page.tsx), [l'administration](./app/admin/page.tsx) et [l'écran de scan](./app/scan/page.tsx). Les opérations de validation et de gestion s'appuient sur les routes de [l'API](./app/api/) et les fonctions PostgreSQL définies dans [schema.sql](./supabase/schema.sql) puis mises à jour par les fichiers de [supabase/migrations/](./supabase/migrations/).

## Prérequis

- Node.js compatible avec Next.js 16 (Node.js 20.9 ou plus récent recommandé)
- npm
- Un projet Supabase pour un usage avec persistance

Le dépôt contient `package-lock.json` et `bun.lock`. Les commandes ci-dessous utilisent npm et `package-lock.json`; évitez de mélanger les gestionnaires de paquets au sein d'une même installation.

## Installation locale

Depuis le dossier du projet :

```bash
npm ci
```

Créez un fichier `.env.local` à la racine du projet (voir [Configuration](#configuration)), puis démarrez le serveur de développement :

```bash
npm run dev
```

Ouvrez [http://localhost:3000](http://localhost:3000).

Le script de développement écoute sur `0.0.0.0:3000`, ce qui peut rendre le serveur accessible depuis le réseau local. Ne l'exposez pas à un réseau non fiable.

## Configuration

Les variables suivantes sont lues côté serveur :

| Variable | Rôle | Recommandation |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | URL du projet Supabase | Requise pour la base de données réelle |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clé publique Supabase utilisée par le client pour le Realtime en salle d'attente (`/lobby`) | Recommandée (sinon repli automatique sur du polling) |
| `SUPABASE_SERVICE_ROLE_KEY` | Clé serveur Supabase permettant les opérations de l'application | Requise pour la base réelle; ne jamais l'exposer au navigateur |
| `ADMIN_PASSWORD` | Mot de passe stable de l'espace organisateur | Fortement recommandé, surtout en production |
| `SESSION_SECRET` | Clé de signature des cookies de session | Définir une valeur aléatoire et stable en production |

Exemple de fichier `.env.local` — remplacez les valeurs par celles de votre propre projet et ne commitez jamais ce fichier :

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<clé-service-role>
ADMIN_PASSWORD=<mot-de-passe-admin-fort>
SESSION_SECRET=<secret-aleatoire-long-et-stable>
```

Pour générer un secret de session aléatoire avec Node.js :

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

`ADMIN_PASSWORD` peut être omis pour effectuer la configuration initiale depuis `/admin`. Dans ce cas, le mot de passe configuré est conservé en mémoire dans le processus serveur : il ne constitue pas une configuration persistante adaptée à un redémarrage ou à plusieurs instances. En production, définissez-le dans l'environnement de déploiement.

Si `SESSION_SECRET` n'est pas défini, l'application dérive le secret de la clé Supabase lorsqu'elle est disponible; sinon, elle en crée un en mémoire. Pour que les sessions restent valides après un redémarrage et entre plusieurs instances, fournissez une valeur fixe et identique sur toutes les instances.

Lorsque les identifiants Supabase ne sont pas configurés, l'accès serveur utilise un mode mock en mémoire. Il peut aider au développement d'interface, mais les données ne sont pas persistantes et ce mode ne convient pas à une partie réelle.

## Configuration de Supabase

1. Créez un projet Supabase et récupérez son URL ainsi que sa clé `service_role`.
2. Renseignez `NEXT_PUBLIC_SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` dans `.env.local` pour le développement local ou dans les variables d'environnement du service de déploiement.
3. Pour une **nouvelle base**, exécutez [supabase/schema.sql](./supabase/schema.sql) puis appliquez dans l'ordre chronologique les migrations de [supabase/migrations/](./supabase/migrations/) (`20261223_hardening.sql`, `20261226_lobby_rls.sql`, `20261229_audit_fixes.sql`, `20261229_qa_sql_fixes.sql`, `20261231_game_design_v2.sql`).
4. Sur une **base déjà en place**, ne ré-exécutez **pas** `supabase/schema.sql` (qui écraserait les RPC plus récentes) : appliquez uniquement les nouvelles migrations éventuelles, et gérez toute la préparation directement depuis `/admin`.
5. Connectez-vous à `/admin`, créez les balises et les indices, puis configurez les équipes, les parcours et le lancement depuis l'interface.

Les données principales sont :

| Table / Vue | Contenu |
| --- | --- |
| `beacons` | Nom, token de scan et coordonnées optionnelles des balises |
| `clues` | Indices ordonnés par numéro d'étape |
| `teams` | Équipes, progression, ordre des balises et drapeau `is_test` |
| `scans` | Validations, horaires, données GPS et alertes éventuelles |
| `game_state` | État global de la partie (`waiting`, `running` ou `finished`) |
| `game_settings` | Paramètres de la salle d'attente (`is_started`, `planned_start_time`, `registrations_open`) |
| `lobby_teams` | Vue publique exposant uniquement le nom des équipes du jeu en salle d'attente |

La validation d'un scan et plusieurs opérations de gestion s'effectuent via des fonctions RPC PostgreSQL. La configuration de la base doit donc inclure les fonctions définies dans le schéma.

## Utilisation

### Préparer et lancer une partie

1. Ouvrez `/admin`. Si `ADMIN_PASSWORD` est défini, utilisez-le pour vous connecter. Sinon, configurez le mot de passe initial proposé par l'interface.
2. Créez les balises. Ajoutez leurs coordonnées GPS si vous souhaitez les afficher sur la carte et les utiliser pour les alertes de distance.
3. Générez et imprimez leurs QR codes, ou utilisez les tokens avec des puces NFC configurées pour ouvrir le lien de scan.
4. Créez les indices dans l'ordre où ils doivent être débloqués.
5. Créez ou faites créer les équipes, attribuez leurs parcours, puis démarrez la partie.
6. Suivez les scans et la progression depuis les sections de l'administration.

Les scans sont validés dans l'ordre du parcours attribué à chaque équipe. La position GPS est une information de contrôle et d'aide à l'organisation; l'autorisation GPS du navigateur peut être nécessaire pour obtenir cette position. Les alertes GPS sont visibles dans l'espace admin.

### Parcours d'une équipe

1. Depuis l'accueil, l'équipe se connecte ou crée un compte.
2. Elle consulte son tableau de bord et rejoint le parcours lorsque celui-ci est disponible.
3. Elle scanne la balise correspondant à son étape. Un QR code ouvre une URL de la forme `/scan?token=<token>`.
4. Après validation, l'étape progresse et l'indice correspondant devient disponible.
5. Le tableau de bord se synchronise périodiquement et se met à jour lorsqu'un autre membre de l'équipe valide une étape.

## Routes de l'application

| Route | Description |
| --- | --- |
| `/` | Connexion/création d'équipe et tableau de bord joueur |
| `/lobby` | Salle d'attente (compte à rebours indicatif, règles, liste des équipes inscrites) |
| `/scan?token=…` | Validation d'une balise depuis son QR code ou son lien NFC |
| `/admin` | Tableau de bord organisateur |
| `/admin/teams/[id]` | Détail d'une équipe |
| `GET /api/lobby` | Paramètres du lobby et noms des équipes inscrites (hors test) |
| `GET /api/team/state` | État et progression de l'équipe connectée |
| `POST` / `DELETE /api/team/auth` | Création/connexion et déconnexion d'équipe |
| `POST /api/scan` | Validation d'un scan de balise |
| `/api/admin` | Authentification et opérations d'administration |
| `/api/admin/teams/[id]` | Détail et opérations sur une équipe |

Les routes API d'administration prennent en charge les méthodes GET, POST, PATCH et DELETE selon l'opération.

## Mode hors ligne et installation mobile

L'application inclut des manifestes joueur et admin ainsi qu'un service worker. Celui-ci utilise une stratégie réseau d'abord et peut servir certaines pages et ressources déjà mises en cache quand le réseau est indisponible.

Les scans hors ligne sont conservés dans le stockage local du navigateur et renvoyés au serveur lorsque la connexion revient. La validation définitive nécessite toutefois que le serveur soit de nouveau joignable. La file d'attente appartient à l'appareil et au navigateur concernés; effacer les données du site ou changer d'appareil peut la faire perdre.

Pour préparer l'usage hors ligne, ouvrez d'abord l'application au moins une fois avec une connexion. La géolocalisation et l'accès à la caméra nécessitent les autorisations du navigateur; en production, utilisez HTTPS. L'installation sur l'écran d'accueil dépend du navigateur et du système mobile.

## Sécurité et données

- La clé `SUPABASE_SERVICE_ROLE_KEY` est utilisée côté serveur; ne la préfixez pas avec `NEXT_PUBLIC_` et ne l'incluez jamais dans du code client.
- Les mots de passe et les tokens de scan ne doivent pas être publiés dans un dépôt public, un QR code de démonstration ou une capture d'écran non maîtrisée.
- Les sessions sont portées par des cookies `HttpOnly` signés. Les requêtes d'écriture vérifient également leur origine.
- La base active la sécurité au niveau des lignes (RLS); les accès de l'application passent par le serveur avec la clé `service_role`.
- La validation des scans est atomique côté PostgreSQL et utilise un identifiant client pour éviter de comptabiliser deux fois une même opération synchronisée.
- Les positions et précisions GPS associées aux scans sont des données de partie. Ne les collectez et ne les conservez que selon les besoins et les règles applicables à votre événement.
- `.env.local` est ignoré par Git via `.gitignore`; gardez les secrets dans les variables d'environnement du fournisseur de déploiement.

## Commandes disponibles

| Commande | Usage |
| --- | --- |
| `npm run dev` | Serveur de développement sur le port 3000 |
| `npm run lint` | Vérification ESLint |
| `npm run build` | Compilation de production Next.js |
| `npm run start` | Démarrage du serveur Next.js compilé |

Le dépôt ne définit pas de script `test` dédié.

## Déploiement

Le projet configure `output: "standalone"` dans [next.config.ts](./next.config.ts). Il peut être déployé sur un hébergement compatible avec Next.js/Node.js ou empaqueté dans un conteneur à partir de la sortie standalone.

Avant le déploiement :

1. Configurez les quatre variables serveur recommandées ci-dessus, avec des secrets propres à l'environnement.
2. Appliquez et vérifiez le schéma Supabase sur la base de destination.
3. Lancez `npm ci`, puis `npm run lint` et `npm run build`.
4. Déployez les artefacts générés selon les exigences de l'hébergeur et définissez la commande de démarrage appropriée.
5. Vérifiez `/`, `/admin`, les scans, la géolocalisation, les cookies HTTPS et la synchronisation après une coupure réseau.

Ne publiez jamais la clé de service ou le mot de passe admin dans les variables client, le dépôt, les journaux ou les fichiers statiques.

## Dépannage

| Symptôme | Vérifications |
| --- | --- |
| L'application ne retrouve pas les données | Vérifiez l'URL Supabase, la clé de service et l'exécution du schéma/fonctions RPC. |
| Les données disparaissent au redémarrage | Vérifiez que l'application utilise les identifiants Supabase et non le mode mock en mémoire. |
| L'administration refuse le mot de passe | Vérifiez `ADMIN_PASSWORD`. Si aucun mot de passe n'est défini dans l'environnement, le mot de passe initial configuré en mémoire disparaît au redémarrage du serveur. |
| Une session est perdue après un redémarrage ou entre instances | Définissez un `SESSION_SECRET` stable et identique sur toutes les instances. |
| La caméra ou le GPS ne fonctionne pas | Vérifiez les permissions du navigateur et utilisez HTTPS sur un appareil mobile. |
| Un scan hors ligne reste en attente | Rétablissez le réseau, gardez le même navigateur et reconnectez l'équipe concernée pour déclencher la synchronisation. |
| Les pages ne sont pas disponibles hors ligne | Ouvrez-les d'abord en ligne pour permettre au service worker de les mettre en cache; les API nécessitent toujours le réseau. |
