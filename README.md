# @raiton/analytics — Analytics

**English** | [Français](./README.fr.md)

> Event ingestion, funnels, retention, cohorts, CDP and privacy-first analytics.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/analytics` provides product analytics: event ingestion, identities, sessions, funnels, retention, cohorts, segments, CDP destinations and privacy-first policies. It consumes Raiton events and feeds `@raiton/flags`, business kits and reports.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `ingestion` | Server and client event collection, validation, deduplication and batching. | — |
| `identity` | Identities, aliases, sessions and profile resolution. | ingestion |
| `funnels` | Step funnels, conversion, drop-off and windows. | identity |
| `retention` | Retention by cohort, period and segment. | identity |
| `cohorts` | Behavioral cohorts, segments and exports. | retention |
| `cdp` | Destinations, mapping, consent and synchronization. | cohorts |
| `privacy` | Minimization, consent, anonymization and deletion. | ingestion |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `analytics.track`, `analytics.query`, `analytics.cohort`.
- **CLI**: `raiton analytics init`, `raiton analytics track`, `raiton analytics report`, `raiton analytics doctor`.
- **Studio**: admin resources generated from contracts.

## Dependencies

- **Raiton**: events, queues, cache, observability.
- **`@raiton/auth`**: identities, organizations and consents.
- **`@raiton/compliance`**: purposes, retention and DSR.
- **`@raiton/flags`**: experiment exposures.
- **`@raiton/studio`**: reports and exploration.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-analytics-foundation/spec.md
$speckit-plan specs/001-analytics-foundation/spec.md
$speckit-tasks specs/001-analytics-foundation/spec.md
```
