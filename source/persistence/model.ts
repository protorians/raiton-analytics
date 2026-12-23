import type {CapabilityId} from "../types.ts"

export const MODEL_VERSION = 1
export const GENERATOR_VERSION = "0.1.0-beta.2"

export type EntityArtifact = "schema" | "model" | "repository" | "migration" | "adapter"
export const DEFAULT_ARTIFACTS: EntityArtifact[] = ["schema", "model", "repository", "migration", "adapter"]

export type FieldType = "uuid" | "string" | "text" | "number" | "boolean" | "timestamp" | "json" | "enum"

export interface CanonicalField {
  name: string
  type: FieldType
  nullable?: boolean
  unique?: boolean
  index?: boolean
  reference?: string
  sensitivity?: "public" | "personal" | "encrypted"
}

export interface CanonicalEntity {
  name: string
  table: string
  capability: CapabilityId
  fields: CanonicalField[]
  constraints: string[]
  indexes: string[]
  dependencies: string[]
}

export interface GenerationOptions {
  workdir: string
  orm: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"
  dialect: "postgres" | "mysql" | "sqlite"
  capabilities?: string[]
  entities?: string[]
  artifacts?: EntityArtifact[]
  tablePrefix?: string
  tenantStrategy?: "row" | "schema" | "database"
  mode?: "create" | "patch"
}

export interface GeneratedFilePlan {
  path: string
  artifact: EntityArtifact
  capability: CapabilityId
  entity: string
  content: string
  hash: string
  status?: "create" | "update" | "conflict"
}

export interface GenerationPlan {
  orm: GenerationOptions["orm"]
  dialect: GenerationOptions["dialect"]
  tablePrefix: string
  capabilities: string[]
  entities: string[]
  files: GeneratedFilePlan[]
}

const base: CanonicalField[] = [
  {name: "id", type: "uuid", unique: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
  {name: "tenant_id", type: "uuid", nullable: true, index: true},
  {name: "organization_id", type: "uuid", nullable: true, index: true},
]

function entity(
  name: string,
  table: string,
  capability: CapabilityId,
  fields: CanonicalField[],
  options: Partial<Pick<CanonicalEntity, "constraints" | "indexes" | "dependencies">> = {},
): CanonicalEntity {
  return {
    name,
    table,
    capability,
    fields: [...base, ...fields],
    constraints: options.constraints ?? [],
    indexes: options.indexes ?? [],
    dependencies: options.dependencies ?? [],
  }
}

export const CANONICAL_ENTITIES: CanonicalEntity[] = [
  entity("Event", "analytics_event", "ingestion", [
    {name: "event_id", type: "string", index: true},
    {name: "name", type: "string", index: true},
    {name: "schema_version", type: "number"},
    {name: "properties", type: "json", sensitivity: "personal"},
    {name: "occurred_at", type: "timestamp", index: true},
    {name: "client_timestamp", type: "timestamp", nullable: true},
    {name: "received_at", type: "timestamp"},
    {name: "source", type: "enum"},
    {name: "identity_id", type: "uuid", reference: "Identity", index: true},
    {name: "anonymous_id", type: "string", nullable: true, sensitivity: "personal"},
    {name: "user_id", type: "string", nullable: true, sensitivity: "personal"},
    {name: "session_id", type: "uuid", nullable: true, reference: "Session"},
    {name: "actor_id", type: "string", nullable: true},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "minimized", type: "boolean"},
    {name: "timestamp_clamped", type: "boolean"},
  ], {constraints: ["uq(tenant_id, organization_id, event_id, received_at)"], dependencies: ["Identity", "Session"]}),
  entity("Identity", "analytics_identity", "identity", [
    {name: "anonymous_id", type: "string", nullable: true, index: true, sensitivity: "personal"},
    {name: "user_id", type: "string", nullable: true, index: true, sensitivity: "personal"},
    {name: "aliases", type: "json"},
    {name: "profile", type: "json", sensitivity: "personal"},
    {name: "properties", type: "json"},
    {name: "status", type: "enum", index: true},
    {name: "first_seen_at", type: "timestamp"},
    {name: "last_seen_at", type: "timestamp"},
    {name: "merged_into_id", type: "uuid", nullable: true, reference: "Identity"},
  ]),
  entity("Session", "analytics_session", "identity", [
    {name: "identity_id", type: "uuid", reference: "Identity", index: true},
    {name: "started_at", type: "timestamp"},
    {name: "ended_at", type: "timestamp", nullable: true},
    {name: "last_activity_at", type: "timestamp"},
    {name: "source", type: "enum"},
    {name: "event_count", type: "number"},
  ], {dependencies: ["Identity"]}),
  entity("Funnel", "analytics_funnel", "funnels", [
    {name: "name", type: "string", index: true},
    {name: "description", type: "text", nullable: true},
    {name: "steps", type: "json"},
    {name: "window_seconds", type: "number"},
    {name: "segment_id", type: "uuid", nullable: true, reference: "Segment"},
    {name: "last_computed_at", type: "timestamp", nullable: true},
    {name: "size", type: "number", nullable: true},
    {name: "conversion_rate", type: "number", nullable: true},
  ], {constraints: ["uq(tenant_id, organization_id, name)"], dependencies: ["Segment"]}),
  entity("Cohort", "analytics_cohort", "cohorts", [
    {name: "name", type: "string", index: true},
    {name: "description", type: "text", nullable: true},
    {name: "criteria", type: "json"},
    {name: "segment_id", type: "uuid", nullable: true, reference: "Segment"},
    {name: "quota", type: "number"},
    {name: "sample_rate", type: "number"},
    {name: "subjects", type: "json", sensitivity: "personal"},
    {name: "size", type: "number"},
    {name: "eligible_size", type: "number", nullable: true},
    {name: "sampled", type: "boolean"},
    {name: "computed_at", type: "timestamp", nullable: true},
  ], {dependencies: ["Segment"]}),
  entity("Segment", "analytics_segment", "cohorts", [
    {name: "name", type: "string", index: true},
    {name: "description", type: "text", nullable: true},
    {name: "rules", type: "json"},
    {name: "version", type: "number"},
  ], {constraints: ["uq(tenant_id, organization_id, name, version)"]}),
  entity("Destination", "analytics_destination", "cdp", [
    {name: "name", type: "string", index: true},
    {name: "type", type: "enum"},
    {name: "config", type: "json", sensitivity: "encrypted"},
    {name: "field_mapping", type: "json"},
    {name: "consent_purpose", type: "string"},
    {name: "legal_basis", type: "string"},
    {name: "pii_allowed", type: "json"},
    {name: "enabled", type: "boolean"},
    {name: "status", type: "enum"},
    {name: "failures", type: "number"},
    {name: "deliveries", type: "number"},
    {name: "last_delivery_at", type: "timestamp", nullable: true},
  ]),
  entity("Consent", "analytics_consent", "privacy", [
    {name: "subject_id", type: "string", index: true, sensitivity: "personal"},
    {name: "identity_id", type: "uuid", nullable: true, reference: "Identity"},
    {name: "purpose", type: "string", index: true},
    {name: "status", type: "enum", index: true},
    {name: "proof", type: "json", nullable: true, sensitivity: "encrypted"},
    {name: "source", type: "string", nullable: true},
    {name: "granted_at", type: "timestamp", nullable: true},
    {name: "withdrawn_at", type: "timestamp", nullable: true},
    {name: "expires_at", type: "timestamp", nullable: true},
  ], {constraints: ["uq(tenant_id, organization_id, subject_id, purpose)"], dependencies: ["Identity"]}),
  entity("Audit", "analytics_audit", "foundation", [
    {name: "actor_id", type: "string", nullable: true},
    {name: "resource_type", type: "string"},
    {name: "resource_id", type: "string"},
    {name: "action", type: "string", index: true},
    {name: "decision", type: "enum"},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "at", type: "timestamp"},
    {name: "metadata", type: "json", nullable: true},
  ]),
]

export function entityForCapabilities(capabilities: string[]): CanonicalEntity[] {
  const set = new Set(capabilities)
  return CANONICAL_ENTITIES.filter(entity => set.has(entity.capability))
}
