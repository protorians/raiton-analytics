# @raiton/analytics

[English](./README.md) | **Français**

Analytique produit pour le framework Raiton : ingestion d'événements versionnés, identités et sessions, funnels, rétention, cohortes et segments comportementaux, destinations CDP et politiques privacy-first (consentement, minimisation, anonymisation, suppression).

## Démarrage rapide

```bash
bun add @raiton/analytics
bunx raiton-analytics init --capabilities "ingestion,identity,funnels,retention,cohorts,cdp,privacy" --yes
bunx raiton-analytics doctor
```

```ts
import {createAnalyticsKernel, MemoryAnalyticsAdapter} from "@raiton/analytics"

const kernel = createAnalyticsKernel(
  {capabilities: ["foundation", "ingestion", "identity", "funnels"]},
  {adapter: new MemoryAnalyticsAdapter(), validateSecrets: false},
)

await kernel.identity.recordConsent({subjectId: "user-1", purpose: "analytics", proof: "signup"})
await kernel.ingestion.ingestEvent({
  name: "signup_completed",
  eventId: "evt-1",
  userId: "user-1",
  properties: {plan: "pro"},
})
const funnel = await kernel.funnels.createFunnel({
  name: "signup_to_purchase",
  steps: ["signup_completed", "purchase_completed"],
})
const report = await kernel.funnels.computeFunnel(funnel.id)
```

Ou montez le Bolt via l'Artifact Bridge Raiton : `package.json` déclare `"raiton": { "artifacts": "./source/artifacts.ts" }`, le plugin, le contrôleur, le serveur MCP, le résolveur GraphQL, le scheduler et les processors de file sont donc découverts sans enregistrement manuel.

## Objectif

`@raiton/analytics` transforme des événements produit validés en agrégats sans devenir un entrepôt BI, un outil de marketing automation, un système de consentement ou un traceur APM. Il fournit des contrats, des agrégats déterministes, des adaptateurs et des gardes de vie privée, et consomme les événements, files, CQRS et configuration Raiton sans les réimplémenter.

## Capacités

| Capacité | Code | Rôle | Dépend de |
|---|---|---|---|
| `foundation` | 001 | Noyau, config, adaptateur mémoire, plugin, audit, health, CLI | — |
| `ingestion` | 002 | Schémas versionnés, événements serveur/client, horloge, déduplication, batchs, quotas, métriques | `foundation` |
| `identity` | 003 | Identités, alias (fusion/séparation), profils, sessions, consentements | `ingestion` |
| `funnels` | 004 | Étapes ordonnées, conversion, abandon, fenêtres, temps médian/total, filtre segment | `identity` |
| `retention` | 005 | Cohortes par première période (jour/semaine), rétention par période, segment, nettoyage | `identity` |
| `cohorts` | 006 | Cohortes comportementales, segments versionnés, quota/échantillonnage, membres consentants uniquement, export | `retention` |
| `cdp` | 007 | Destinations, mapping, blocage/minimisation PII, retries, journal de livraison, idempotence | `cohorts` |
| `privacy` | 008 | Consentement, suppression/anonymisation par sujet avec preuve, hooks DSR | `ingestion` |

Les noms, alias (`ingest`, `profile`, `funnel`, `segments`, `destinations`, `gdpr`, …) et codes à 1–3 chiffres (`2`, `002`) sont normalisés. `foundation` est toujours active. Une dépendance manquante échoue en fail-closed avec `ANALYTICS_CAPABILITY_DEPENDENCY`. Une capacité désactivée ne monte ni route, ni table, ni job, ni outil MCP et renvoie `ANALYTICS_CAPABILITY_DISABLED` en appel direct.

## Répartition des responsabilités avec Raiton

- **Raiton core / contracts** : commandes, requêtes et contrats HTTP schema-first, `@Input`/`@Output`, `defineEvent`, plugins, health-checks et hooks de cycle de vie.
- **CQRS / files / scheduler** : un handler par action ; descripteurs batch ingest, précalcul, retry d'export, nettoyage rétention et suppression privacy avec déduplication, retry et DLQ.
- **Auth** : gardes REST/GraphQL et scopes `analytics:track`, `analytics:read`, `analytics:cohort`, `analytics:write`, `analytics:privacy`.
- **Pairs optionnels** (hooks uniquement, aucun import statique) : `@raiton/vault` (chiffrement/signature des preuves et audits), `@raiton/compliance` (preuves/DSR), `@raiton/flags` (consommateur d'exposition), `@raiton/agents`/`@raiton/ai` (ressources agent), `@raiton/auth`, `@raiton/studio`.
- **Événements hôtes** : consommés via le hook `hostEvents.ingestEvent` ; aucun second bus d'événements n'est créé.

## Configuration

`raiton-analytics.config.json` est chargé au démarrage (ou via `raiton.config` sous `analytics.module`). Les valeurs par défaut couvrent les schémas d'événements (`page_view`, `identify`, `signup_completed`, `purchase_completed`, `flag_exposure`), une tolérance d'horloge de 300s (`reject` ou `clamp`), une fenêtre de déduplication de 24h, un batch de 200, une fenêtre de funnel de 7 jours, une rétention journalière, les quotas/échantillonnage de cohortes, les retries de destination, les mappings de champs PII, les quotas et les secrets (`ANALYTICS_SIGNING_KEY`, `ANALYTICS_ENCRYPTION_KEY`).

La validation est fail-closed : capacité inconnue, dépendance manquante, valeur hors bornes, schéma invalide, secret absent ou adaptateur incomplet refusent le démarrage/le diagnostic avec un code d'erreur actionnable. L'adaptateur mémoire est transactionnel par snapshot et sans dépendance ; `validateAnalyticsAdapter` nomme chaque opération de dépôt manquante.

## Surfaces

- **REST** : `GET /analytics/health` est public ; toutes les autres routes exigent `@Authenticate("jwt")` et les scopes, acceptent des corps schema-first et retournent l'enveloppe d'erreur stable de `run()`.
- **GraphQL** : résolveur optionnel gardé (`analyticsFunnel`, `analyticsRetention`, `analyticsCohort`, `analyticsCohorts`, mutations `trackAnalyticsEvent`, `recordAnalyticsConsent`, `deleteAnalyticsSubject`).
- **MCP** : `analytics.track` (`analytics:track`), `analytics.query` (`analytics:read`), `analytics.cohort` (`analytics:cohort`) ; chacun déclare audit et limitation de débit et délègue au kernel.
- **Agents** : `ANALYTICS_AGENT_TOOLS` reprend les outils MCP et scopes pour `@raiton/agents`/`@raiton/ai`.
- **Studio** : `ANALYTICS_STUDIO_RESOURCES` est généré depuis les mêmes contrats CQRS.
- **CLI** : `raiton analytics init`, `track`, `report`, `doctor`, `capabilities`, `generate`, `privacy` (`--json`, codes de sortie `0/1/2`, `--dry-run`, `--force`, confirmation des opérations destructrices privacy).
- **CQRS** : déclaration/liste de schémas, track/batch, alias/résolution/liste d'identités, consentement retrait/enregistrement, sessions, création/calcul/liste de funnels, rétention, création/liste/calcul/export de cohortes, création/liste de segments, création/liste/désactivation de destinations, suppression/anonymisation privacy, health.

## Vie privée et gouvernance

- L'ingestion valide les schémas versionnés déclarés (champs requis, types primitifs, énumérations, champs additionnels). Un événement invalide est rejeté avec un code stable et aucune donnée partielle n'est stockée.
- Le décalage d'horloge est rejeté ou corrigé selon la politique ; rejouer un identifiant d'événement dans la fenêtre de déduplication retourne l'événement stocké (`duplicate: true`) sans double comptage.
- L'ingestion en batch est atomique par événement : les événements valides sont stockés, les invalides sont rapportés avec index/code sans aucun enregistrement partiel.
- Le consentement est vérifié par finalité. Avec `privacy` active, un consentement manquant est rejeté (défaut), minimisé (PII retirée), ou ignoré uniquement avec `off` explicite ; un consentement retiré bloque toujours l'ingestion et les exports et notifie le hook destinations.
- La politique d'alias d'identité est explicite : `merge` (défaut) rattache les événements/sessions antérieurs à l'identité identifiée et marque l'identité anonyme `merged` ; `separate` conserve les enregistrements antérieurs sur l'identité anonyme et enregistre seulement l'alias sur la cible. Réassocier une identité à un autre utilisateur, ou lier un identifiant utilisateur conflictuel, échoue avec `ANALYTICS_IDENTITY_CONFLICT` sans réécrire les données.
- L'appartenance aux cohortes et segments n'inclut que les sujets consentants/autorisés non supprimés ; les quotas et l'échantillonnage déterministe sont déclarés dans les résultats.
- Les exports CDP exigent une destination active, un `consentPurpose` et un `legalBasis` explicites, et un consentement accordé par sujet. Un mapping PII non autorisé échoue avec `ANALYTICS_PII_BLOCKED` ; la PII non mappée est minimisée avant l'export d'événements. Les retries et échecs sont visibles dans `DeliveryLog` et les métriques ; aucun fournisseur externe n'est simulé en succès.
- La suppression/anonymisation d'un sujet retire ou dissocie événements, profils, sessions et appartenances de cohorte, enregistre des consentements retirés en tombstone, produit une preuve signée (si vault est disponible), une entrée d'audit, une preuve DSR compliance et un événement de cycle de vie.
- Les événements et audits sont nettoyés : les secrets sont expurgés et les clés PII masquées. Aucun secret n'est journalisé.

## Persistance

Le cœur est ORM-agnostique (`AnalyticsAdapter` avec dépôts pour schémas, événements, identités, sessions, funnels, cohortes, segments, destinations, consentements, audits et livraisons plus `transaction`). `source/persistence/model.ts` déclare les entités canoniques (`Event`, `Identity`, `Session`, `Funnel`, `Cohort`, `Segment`, `Destination`, `Consent`, `Audit`) avec types SQL multi-dialectes ; `source/persistence/generator.ts` planifie et applique schémas, modèles, dépôts, migrations et squelettes d'adaptateur pour Prisma, Drizzle, TypeORM, Kysely, Sequelize et une cible générique, filtrés par capacité active, avec préservation des zones d'extension en mode patch et un manifeste versionné.

## Documentation

- [Catalogue d'erreurs (Français)](./docs/errors.fr.md)
- [Error catalogue (English)](./docs/errors.md)
- [Guide agent](./AGENTS.md)
- [Résumé LLM](./llms.txt)
- [Changelog](./CHANGELOG.md)

## Implémentation livrée

- `source/types.ts`, `errors.ts`, `config.ts`, `utils.ts`, `events.ts`, `kernel.ts`, `plugin.ts`, `artifacts.ts`, `decorators.ts`, `index.ts`
- `source/adapters/memory.ts`
- `source/services/` ingestion, identity, funnels, retention, cohorts, cdp, privacy, metrics
- `source/cqrs/`, `http/`, `controllers/`, `mcp/`, `agents/`, `graphql/`, `studio/`, `jobs.ts`
- `source/persistence/model.ts`, `generator.ts`
- `source/cli/`, `commands/`, `bin/`, `main.console.ts`

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

La suite est déterministe (horloge injectée, adaptateur mémoire, transports factices), sans réseau ni secret réel, et couvre configuration/capacités, plugin/health, schémas/ingestion, identités/sessions/consentement, funnels/rétention/cohortes/segments, consentement/PII/retries CDP, suppression/anonymisation privacy, isolation tenant/organisation, surfaces CQRS/REST/GraphQL/MCP/Studio/agents, CLI et génération de persistance.

## Modes de déploiement

- **Mono-tenant** (défaut) : chaque enregistrement stocke `tenantId = null` ; l'isolation par organisation reste disponible lorsque `organizationId` est résolu côté serveur.
- **Multi-tenant** : `multiTenant: true` exige un tenant résolu côté serveur ; un tenant absent est refusé et une ressource étrangère retourne le même refus introuvable qu'une ressource absente.
- **Persistance** : démarrer avec `MemoryAnalyticsAdapter`, puis générer un adaptateur ORM via `raiton analytics generate --orm <orm> --dialect <dialect>` et lier le provider ; les migrations sont signalées par le diagnostic et jamais appliquées automatiquement en production.
- **Secrets** : fournir `ANALYTICS_SIGNING_KEY` et `ANALYTICS_ENCRYPTION_KEY` via l'environnement ; un secret absent échoue en fail-closed lorsque le module est activé.

## Principes

- Fail-closed : valeurs inconnues, dépendances/secrets manquants et adaptateurs incomplets sont refusés avant la première requête.
- Privacy-first : aucune collecte ou export sans consentement/base légale explicites ; minimisation, preuve et audit intégrés.
- Source de vérité unique : un handler CQRS par action, toutes les surfaces délèguent au kernel.
- Paquet isolé : aucun import local `@raiton/*`, aucun protocole workspace, dépendances publiées uniquement.
- Documentation bilingue, anglais par défaut.

## Licence

MIT © Protorians
