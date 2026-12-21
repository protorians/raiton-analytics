# AGENTS.md — @raiton/analytics

## Invariants

- ORM-agnostic core: never import Prisma, Drizzle, TypeORM, MikroORM, Kysely or a concrete SQL client from `source/`. Persistence goes through `AnalyticsAdapter`.
- Fail-closed: missing secrets, unknown capabilities, missing dependencies, invalid schemas and incomplete adapters throw an `AnalyticsError` with an actionable hint.
- No permissive defaults for secrets. Never log secrets or personal data; lifecycle events and audits are sanitized.
- Every capability is independently toggleable; disabled capabilities fail with `ANALYTICS_CAPABILITY_DISABLED` and write no records.
- Privacy first: ingestion and exports require explicit consent/legal basis when privacy is active; withdrawn consent blocks future ingestion and exports; PII minimization or blocking applies to CDP mappings.
- All surfaces (REST, GraphQL, MCP, CLI, CQRS handlers) delegate to the same kernel services; never duplicate business rules.
- Tenant isolation: in multi-tenant mode the tenant is resolved server-side; absent tenants are refused and foreign/absent resources return the same not-found refusal.
- Optional peers (`@raiton/flags`, `@raiton/compliance`, `@raiton/vault`, `@raiton/auth`, `@raiton/studio`, `@raiton/agents`, `@raiton/ai`) are hooks only and never statically imported.
- `specs/` and `.specify/` are local only and never committed.
- Documentation is bilingual: `README.md` / `docs/*.md` in English, `README.fr.md` / `docs/*.fr.md` in French. Never create `README.en.md`.

## Commands

```bash
bun install
bun run typecheck
bun test tests
bun run source/bin/index.ts analytics doctor
```

## Key files

- `source/types.ts` — capabilities, entities, config, adapter contract, hooks.
- `source/config.ts` — defaults, capability normalization/dependencies, validation, secrets, config file.
- `source/kernel.ts` — runtime, events, audit, scope/tenant helpers, metrics.
- `source/adapters/memory.ts` — generic `MemoryRepository`, snapshot transaction, adapter validation.
- `source/services/ingestion.ts` — versioned schemas, validation, clock policy, dedupe, batches, quotas, consent/PII gate.
- `source/services/identity.ts` — identities, alias merge/separate, sessions, consent records.
- `source/services/funnels.ts` — ordered conversion, drop-off, windows, median/total time, segment filter.
- `source/services/retention.ts` — first-seen day/week cohorts, retention, segment filter, cleanup.
- `source/services/cohorts.ts` — behavioral cohorts, versions/segments, quota/sampling, consenting membership.
- `source/services/cdp.ts` — destinations, mappings, PII blocking/minimization, retries, delivery log.
- `source/services/privacy.ts` — subject deletion/anonymization with proof, DSR hooks, consent tombstones.
- `source/plugin.ts` — idempotent Raiton plugin and health report.
- `source/artifacts.ts` — Artifact Bridge barrel.
- `source/persistence/` — canonical model and ORM-agnostic generator.
- `source/cli/` and `source/commands/` — `raiton analytics ...` CLI and binary.

## Test conventions

- Use `tests/helpers.ts` (`setupKernel`, injected `TestClock`, `context`, `grantConsent`).
- Use the memory adapter, mock/custom destination transports and fake hooks only; no network, no real secrets, no skipped tests.
