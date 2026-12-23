# Changelog

All notable changes to `@raiton/analytics` are documented here.

## 0.1.0-beta.2 — 2026-12-23

### Added

- Decorated mountable artifacts (controllers, CQRS handlers, GraphQL resolvers, MCP servers, schedulers and queue processors) with `@Hookable()` so host applications can observe them with `@HookFor` hooks, plus `tests/hookable.test.ts`.

### Changed

- Raised the Raiton target framework range to `6.23.2-beta.51` across the manifest, configuration and documentation.

## 0.1.0-beta.1

### Added

- Foundation: types, stable error catalogue, configuration with capability normalization/dependencies, fail-closed validation, secrets, schema validation and `raiton-analytics.config.json` load/write.
- Memory adapter (`MemoryAnalyticsAdapter`) with snapshot transaction and fail-closed adapter validation.
- Ingestion service: versioned event schemas, server/client ingest, clock-skew reject/clamp, deduplication, per-event atomic batches, quotas, source tracking, consent/PII gate, flags exposure hook and volume/rejection/latency metrics.
- Identity service: identities, alias merge/separate policies with conflict refusal, profile resolution, sessions derived from events and clock, consent record/withdraw with proof, vault encryption and destination withdrawal notification.
- Funnels: ordered steps, windows, out-of-order/dedupe policy, conversion, drop-off, median/total timing and segment filtering.
- Retention: first-seen day/week cohorts, per-period values/rates, segment filtering and cleanup.
- Cohorts and segments: behavioral criteria, versioned rules, consenting/authorized membership, declared quotas and deterministic sampling, export delegation.
- CDP: destinations (`webhook`/`mock`/`custom`), field mapping, explicit consent/legal basis, unauthorized PII blocking and minimization, retries with visible failures, delivery logs and idempotence.
- Privacy: subject deletion and anonymization with proof, audit, compliance DSR evidence, vault signature, consent tombstones blocking future ingestion and cohort membership cleanup.
- Lifecycle events (`ANALYTICS_EVENTS`) with sanitized payloads and optional host EventBus forwarding; audit records with secrets/PII redaction.
- Plugin, health report with remediations, Artifact Bridge barrel, CQRS contracts/handlers, HTTP contracts, guarded controller, MCP server, agent tools, GraphQL resolver, Studio resources, jobs descriptors/processors and decorators.
- CLI (`raiton-analytics`): `init`, `track`, `report`, `doctor`, `capabilities`, `generate`, `privacy` with readable/JSON output, exit codes 0/1/2, dry-run, force and destructive confirmation.
- Persistence model and generator for 9 canonical entities across Prisma, Drizzle, TypeORM, Kysely, Sequelize and generic, with multi-dialect SQL and manifest.
- Bilingual documentation (README EN/FR, error catalogue EN/FR, AGENTS.md, llms.txt) and deterministic test suite.

## 0.0.1

### Added

- Initialisation of the `@raiton/analytics` package and repository.
