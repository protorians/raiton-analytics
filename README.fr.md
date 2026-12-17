# @raiton/analytics — Analytics

[English](./README.md) | **Français**

> Ingestion d'événements, funnels, rétention, cohortes, CDP et privacy-first.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/analytics` fournit l'analytique produit : ingestion d'événements, identités, sessions, funnels, rétention, cohortes, segments, destinations CDP et politiques privacy-first. Il consomme les événements Raiton et alimente `@raiton/flags`, les kits métier et les rapports.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `ingestion` | Collecte d'événements serveur et client, validation, déduplication et batch. | — |
| `identity` | Identités, alias, sessions et résolution de profil. | ingestion |
| `funnels` | Funnels d'étapes, conversion, abandon et fenêtres. | identity |
| `retention` | Rétention par cohorte, période et segment. | identity |
| `cohorts` | Cohortes comportementales, segments et exports. | retention |
| `cdp` | Destinations, mapping, consentement et synchronisation. | cohorts |
| `privacy` | Minimisation, consentement, anonymisation et suppression. | ingestion |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `analytics.track`, `analytics.query`, `analytics.cohort`.
- **CLI** : `raiton analytics init`, `raiton analytics track`, `raiton analytics report`, `raiton analytics doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Dépendances

- **Raiton** : events, queues, cache, observabilité.
- **`@raiton/auth`** : identités, organisations et consentements.
- **`@raiton/compliance`** : finalités, rétention et DSR.
- **`@raiton/flags`** : expositions d'expérimentation.
- **`@raiton/studio`** : rapports et exploration.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-analytics-foundation/spec.md
$speckit-plan specs/001-analytics-foundation/spec.md
$speckit-tasks specs/001-analytics-foundation/spec.md
```
