# Error catalogue

**English** | [Français](./errors.fr.md)

All public errors are instances of `AnalyticsError` with a stable `code`, an HTTP `status`, a French default `message`, optional `details` and a `docsUrl` anchor. Clients should branch on `code`, never on the message.

| Code | HTTP | Meaning |
|---|---|---|
| `ANALYTICS_CONFIG_INVALID` | 500 | Invalid configuration or schema list; `details.issues` names the fields. |
| `ANALYTICS_CAPABILITY_UNKNOWN` | 500 | Unknown capability name, alias or code. |
| `ANALYTICS_CAPABILITY_DEPENDENCY` | 500 | A required capability is not active. |
| `ANALYTICS_CAPABILITY_DISABLED` | 403 | The capability is disabled on this installation. |
| `ANALYTICS_SECRET_MISSING` | 500 | Required signing/encryption secret is missing from the environment. |
| `ANALYTICS_ADAPTER_MISSING` | 500 | No persistence adapter is configured or runtime is not mounted. |
| `ANALYTICS_ADAPTER_INCOMPLETE` | 500 | Adapter misses operations or active capabilities; `details.missing` lists them. |
| `ANALYTICS_SCHEMA_INVALID` | 422 | Event schema definition is invalid. |
| `ANALYTICS_SCHEMA_NOT_FOUND` | 404 | No declared schema matches the event when schemas are required. |
| `ANALYTICS_SCHEMA_CONFLICT` | 409 | Same schema name/version already exists with a different definition. |
| `ANALYTICS_EVENT_INVALID` | 422 | Malformed event envelope or properties. |
| `ANALYTICS_EVENT_SCHEMA_INVALID` | 422 | Properties violate the declared schema (required/type/enum/additional). |
| `ANALYTICS_EVENT_CLOCK_SKEW` | 422 | Event timestamp is outside clock tolerance with `reject` policy. |
| `ANALYTICS_EVENT_TOO_LARGE` | 413 | Event exceeds `ingestion.maxEventBytes`. |
| `ANALYTICS_CONSENT_REQUIRED` | 403 | Explicit consent is missing for ingestion or export. |
| `ANALYTICS_CONSENT_WITHDRAWN` | 403 | Consent was withdrawn; ingestion/export is blocked. |
| `ANALYTICS_SUBJECT_DELETED` | 403 | The subject was deleted or anonymized. |
| `ANALYTICS_IDENTITY_NOT_FOUND` | 404 | Identity not found in the current tenant/organization scope. |
| `ANALYTICS_IDENTITY_CONFLICT` | 409 | Alias merge conflicts with an existing user association. |
| `ANALYTICS_SESSION_NOT_FOUND` | 404 | Session not found in scope. |
| `ANALYTICS_FUNNEL_INVALID` | 422 | Invalid funnel definition or query. |
| `ANALYTICS_FUNNEL_NOT_FOUND` | 404 | Funnel not found in scope. |
| `ANALYTICS_RETENTION_INVALID` | 422 | Invalid retention period, count or date range. |
| `ANALYTICS_COHORT_INVALID` | 422 | Invalid cohort criteria, quota or sample rate. |
| `ANALYTICS_COHORT_NOT_FOUND` | 404 | Cohort not found in scope. |
| `ANALYTICS_SEGMENT_INVALID` | 422 | Invalid segment rules. |
| `ANALYTICS_SEGMENT_NOT_FOUND` | 404 | Segment not found in scope. |
| `ANALYTICS_DESTINATION_INVALID` | 422 | Invalid destination type, mapping or config. |
| `ANALYTICS_DESTINATION_NOT_FOUND` | 404 | Destination not found in scope. |
| `ANALYTICS_DESTINATION_DISABLED` | 409 | Destination is disabled and cannot receive exports. |
| `ANALYTICS_DESTINATION_UNAVAILABLE` | 503 | No transport/provider is available for the destination type. |
| `ANALYTICS_PII_BLOCKED` | 422 | Field mapping includes unauthorized PII. |
| `ANALYTICS_EXPORT_FAILED` | 502 | Export failed after retries; `details.deliveryLog` exposes attempts/error. |
| `ANALYTICS_QUOTA_EXCEEDED` | 429 | Quota reached; `details.dimension`, `limit` and `current` are set. |
| `ANALYTICS_TENANT_FORBIDDEN` | 403 | Multi-tenant mode requires a server-resolved tenant. |
| `ANALYTICS_PERMISSION_DENIED` | 403 | Authentication/authorization refusal. |
| `ANALYTICS_RATE_LIMITED` | 429 | Rate limit exceeded. |
| `ANALYTICS_VALIDATION_FAILED` | 422 | Generic request validation failure. |
| `ANALYTICS_IDEMPOTENCY_CONFLICT` | 409 | Idempotent operation conflicts with existing state/config. |
| `ANALYTICS_NOT_IMPLEMENTED` | 501 | Operation not implemented. |

## Remediation hints

- Configuration: fix fields listed in `details.issues`, then run `raiton analytics doctor`.
- Capabilities: activate the dependency or remove the dependent capability in `raiton-analytics.config.json`.
- Secrets: set the environment variables named in `details.missing` (`ANALYTICS_SIGNING_KEY`, `ANALYTICS_ENCRYPTION_KEY` by default).
- Adapter: implement every operation named in `details.missing` or regenerate with `raiton analytics generate`.
- Consent: record consent via `POST /analytics/consents` before retrying ingestion/export.
- Migrations: run `raiton analytics generate --orm <orm>`; production diagnostics never auto-apply migrations.
