# @raiton/analytics

**English** | [Français](./README.fr.md)

Product analytics for the Raiton framework: versioned event ingestion, identities and sessions, funnels, retention, behavioral cohorts and segments, CDP destinations and privacy-first consent, minimization, anonymization and deletion.

## Quick start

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

Or mount the Bolt through the Raiton Artifact Bridge: `package.json` declares `"raiton": { "artifacts": "./source/artifacts.ts" }`, so the plugin, controller, MCP server, GraphQL resolver, scheduler and queue processors are discovered without manual registration.

## Objective

`@raiton/analytics` turns validated product events into aggregate insight without becoming a BI warehouse, a marketing automation tool, a consent system or an APM tracer. It provides contracts, deterministic aggregates, adapters and privacy gates, and consumes Raiton events, queues, CQRS and configuration rather than reimplementing them.

## Capabilities

| Capability | Code | Role | Requires |
|---|---|---|---|
| `foundation` | 001 | Kernel, config, memory adapter, plugin, audit, health, CLI | — |
| `ingestion` | 002 | Versioned schemas, server/client events, clock policy, dedupe, batches, quotas, metrics | `foundation` |
| `identity` | 003 | Identities, aliases (merge/separate), profiles, sessions, consent records | `ingestion` |
| `funnels` | 004 | Ordered steps, conversion, drop-off, windows, median/total time, segment filter | `identity` |
| `retention` | 005 | First-seen day/week cohorts, per-period retention, segment filter, cleanup | `identity` |
| `cohorts` | 006 | Behavioral cohorts, versioned segments, quota/sampling, consent-only membership, export | `retention` |
| `cdp` | 007 | Destinations, field mapping, PII blocking/minimization, retries, delivery log, idempotence | `cohorts` |
| `privacy` | 008 | Consent record/withdraw, delete/anonymize subject with proof, DSR hooks | `ingestion` |

Names, aliases (`ingest`, `profile`, `funnel`, `segments`, `destinations`, `gdpr`, …) and 1–3 digit codes (`2`, `002`) are normalized. `foundation` is always active. Missing dependencies fail closed with `ANALYTICS_CAPABILITY_DEPENDENCY`. Disabled capabilities mount no route, table, job or MCP tool and throw `ANALYTICS_CAPABILITY_DISABLED` when called directly.

## Responsibilities with Raiton

- **Raiton core / contracts**: schema-first commands, queries, HTTP contracts, `@Input`/`@Output`, `defineEvent`, plugins, health checks and lifecycle hooks.
- **CQRS / queues / scheduler**: one handler per action; batch ingest, precompute, export retry, retention cleanup and privacy deletion descriptors with dedupe, retry and DLQ.
- **Auth**: REST/GraphQL guards and scopes `analytics:track`, `analytics:read`, `analytics:cohort`, `analytics:write`, `analytics:privacy`.
- **Optional peers** (hooks only, no static imports): `@raiton/vault` (encrypt/sign proofs and audits), `@raiton/compliance` (evidence/DSR), `@raiton/flags` (exposure consumer), `@raiton/agents`/`@raiton/ai` (agent resources), `@raiton/auth`, `@raiton/studio`.
- **Host events**: consumed through the `hostEvents.ingestEvent` hook; no second event bus is created.

## Configuration

`raiton-analytics.config.json` is loaded at startup (or from `raiton.config` under `analytics.module`). Defaults cover event schemas (`page_view`, `identify`, `signup_completed`, `purchase_completed`, `flag_exposure`), 300s clock tolerance (`reject` or `clamp`), 24h dedupe window, batch size 200, 7-day funnel window, day retention, cohort quota/sampling, destination retries, PII field mappings, quotas and secrets (`ANALYTICS_SIGNING_KEY`, `ANALYTICS_ENCRYPTION_KEY`).

Validation is fail-closed: unknown capability, missing dependency, out-of-bounds value, invalid schema, missing secret or incomplete adapter refuses startup/diagnostics with an actionable error code. The memory adapter is snapshot-transactional and dependency-free; `validateAnalyticsAdapter` names every missing repository operation.

## Surfaces

- **REST**: `GET /analytics/health` is public; all other routes require `@Authenticate("jwt")` and scopes, accept schema-first bodies and return a stable `run()` error envelope.
- **GraphQL**: optional guarded resolver (`analyticsFunnel`, `analyticsRetention`, `analyticsCohort`, `analyticsCohorts`, mutations `trackAnalyticsEvent`, `recordAnalyticsConsent`, `deleteAnalyticsSubject`).
- **MCP**: `analytics.track` (`analytics:track`), `analytics.query` (`analytics:read`), `analytics.cohort` (`analytics:cohort`); each declares audit and rate limits and delegates to the kernel.
- **Agents**: `ANALYTICS_AGENT_TOOLS` mirrors MCP tools and scopes for `@raiton/agents`/`@raiton/ai`.
- **Studio**: `ANALYTICS_STUDIO_RESOURCES` is generated from the same CQRS contracts.
- **CLI**: `raiton analytics init`, `track`, `report`, `doctor`, `capabilities`, `generate`, `privacy` (`--json`, `0/1/2` exit codes, `--dry-run`, `--force`, destructive confirmation for privacy).
- **CQRS**: schema declare/list, track/batch, alias/resolve/list identities, consent record/withdraw, sessions, funnel create/compute/list, retention, cohort create/list/compute/export, segment create/list, destination create/list/disable, privacy delete/anonymize, health.

## Privacy and governance

- Event ingestion validates declared versioned schemas (required fields, primitive types, enums, additional fields). Invalid events are rejected with a stable code and no partial storage.
- Clock skew is rejected or clamped by policy; replaying an event id within the dedupe window returns the stored event (`duplicate: true`) without double counting.
- Batch ingestion is atomic per event: valid events are stored, invalid ones are reported with index/code while no partial record is kept.
- Consent is checked per purpose. With `privacy` active, missing consent is rejected (default), minimized (PII stripped), or ignored only when explicitly configured `off`; withdrawn consent always blocks ingestion and exports and notifies the destinations hook.
- Identity alias policy is explicit: `merge` (default) reassigns prior events/sessions to the identified identity and marks the anonymous identity `merged`; `separate` keeps prior records on the anonymous identity and only records the alias on the target. Re-aliasing an identity to a different user, or linking a conflicting user id, fails with `ANALYTICS_IDENTITY_CONFLICT` without rewriting data.
- Cohort and segment membership only includes consenting/authorized, non-deleted subjects; quotas and deterministic sampling are declared in results.
- CDP exports require an enabled destination, explicit `consentPurpose` and `legalBasis`, and a granted consent per subject. Unauthorized PII mappings fail with `ANALYTICS_PII_BLOCKED`; unmapped PII is minimized before event export. Retries and failures are visible in `DeliveryLog` and metrics; no external provider is faked as success.
- Subject deletion/anonymization removes or unlinks events, profiles, sessions and cohort memberships, records withdrawn consent tombstones, produces a signed (when vault is available) proof, audit entry, compliance DSR evidence and lifecycle event.
- Lifecycle events and audits are sanitized: secrets are redacted and PII keys are masked. No secret is ever logged.

## Persistence

The core is ORM-agnostic (`AnalyticsAdapter` with repositories for schemas, events, identities, sessions, funnels, cohorts, segments, destinations, consents, audits and deliveries plus `transaction`). `source/persistence/model.ts` declares the canonical entities (`Event`, `Identity`, `Session`, `Funnel`, `Cohort`, `Segment`, `Destination`, `Consent`, `Audit`) with multi-dialect SQL types; `source/persistence/generator.ts` plans and applies generated schemas, models, repositories, migrations and adapter skeletons for Prisma, Drizzle, TypeORM, Kysely, Sequelize and a generic target, filtered by active capability, with extension-zone preservation in patch mode and a versioned manifest.

## Documentation

- [Error catalogue (English)](./docs/errors.md)
- [Catalogue d'erreurs (Français)](./docs/errors.fr.md)
- [Agent guide](./AGENTS.md)
- [LLM summary](./llms.txt)
- [Changelog](./CHANGELOG.md)

## Delivered implementation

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

The suite is deterministic (injected clock, memory adapter, fake transports), uses no network and no real secrets, and covers configuration/capabilities, plugin/health, schemas/ingestion, identities/sessions/consent, funnels/retention/cohorts/segments, CDP consent/PII/retries, privacy deletion/anonymization, tenant/organization isolation, CQRS/REST/GraphQL/MCP/Studio/agents surfaces, CLI and persistence generation.

## Deployment modes

- **Single tenant** (default): every record stores `tenantId = null`; organization isolation remains available when `organizationId` is resolved server-side.
- **Multi-tenant**: `multiTenant: true` requires a server-resolved tenant; absent tenants are refused and foreign resources return the same not-found refusal as missing ones.
- **Persistence**: start with `MemoryAnalyticsAdapter`, then generate an ORM adapter via `raiton analytics generate --orm <orm> --dialect <dialect>` and bind the provider; migrations are reported by diagnostics and never applied automatically in production.
- **Secrets**: provide `ANALYTICS_SIGNING_KEY` and `ANALYTICS_ENCRYPTION_KEY` through the environment; missing secrets fail closed when the module is enabled.

## Principles

- Fail closed: unknown values, missing dependencies/secrets and incomplete adapters are refused before the first request.
- Privacy first: no collection or export without explicit consent/legal basis; minimization, proof and audit are built in.
- Single source of truth: one CQRS handler per action, all surfaces delegate to the kernel.
- Isolated package: no local `@raiton/*` imports, no workspace protocol, published dependencies only.
- Bilingual documentation, English default.

## License

MIT © Protorians
