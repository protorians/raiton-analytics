/**
 * Public domain types of @raiton/analytics.
 *
 * The package is ORM agnostic: these types are the canonical model consumed by
 * the core, the memory adapter and every generated adapter.
 */

export const CAPABILITIES = [
  "foundation",
  "ingestion",
  "identity",
  "funnels",
  "retention",
  "cohorts",
  "cdp",
  "privacy",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  ingestion: "002",
  identity: "003",
  funnels: "004",
  retention: "005",
  cohorts: "006",
  cdp: "007",
  privacy: "008",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]

/** Anything accepted on input: canonical name, legacy code, or alias. */
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration, adaptateur de persistance, plugin Raiton, diagnostic, audit et CLI.",
    requires: [],
    aliases: ["core", "socle", "base"],
    routes: ["/analytics/health"],
    commands: ["raiton analytics init", "raiton analytics doctor", "raiton analytics capabilities"],
    mcpTools: [],
    events: ["analytics.started", "analytics.installation.completed", "analytics.audit.recorded"],
  },
  {
    id: "ingestion",
    code: "002",
    label: "Ingestion d'événements",
    summary: "Schémas versionnés, ingestion serveur et client, validation, déduplication et batch.",
    requires: ["foundation"],
    aliases: ["ingest", "events", "collect", "tracking"],
    routes: ["/analytics/track", "/analytics/batch", "/analytics/schemas"],
    commands: ["raiton analytics track"],
    mcpTools: ["analytics.track"],
    events: ["analytics.schema.declared", "analytics.event.ingested", "analytics.event.rejected"],
  },
  {
    id: "identity",
    code: "003",
    label: "Identités et sessions",
    summary: "Identités, alias, résolution de profil, sessions et consentements.",
    requires: ["foundation", "ingestion"],
    aliases: ["identities", "profile", "sessions"],
    routes: ["/analytics/identities", "/analytics/sessions", "/analytics/consents"],
    commands: ["raiton analytics doctor"],
    mcpTools: [],
    events: ["analytics.identity.aliased", "analytics.consent.recorded", "analytics.consent.withdrawn"],
  },
  {
    id: "funnels",
    code: "004",
    label: "Funnels",
    summary: "Funnels d'étapes ordonnées, fenêtres, conversion, abandon et filtrage par segment.",
    requires: ["foundation", "identity"],
    aliases: ["funnel"],
    routes: ["/analytics/funnels"],
    commands: ["raiton analytics report"],
    mcpTools: ["analytics.query"],
    events: ["analytics.funnel.computed"],
  },
  {
    id: "retention",
    code: "005",
    label: "Rétention",
    summary: "Cohortes par première période vue, rétention par période et segment.",
    requires: ["foundation", "identity"],
    aliases: ["retentions"],
    routes: ["/analytics/retention"],
    commands: ["raiton analytics report"],
    mcpTools: ["analytics.query"],
    events: [],
  },
  {
    id: "cohorts",
    code: "006",
    label: "Cohortes et segments",
    summary: "Cohortes comportementales, segments réutilisables versionnés, quotas, échantillonnage et exports.",
    requires: ["foundation", "retention"],
    aliases: ["cohort", "segments", "segment"],
    routes: ["/analytics/cohorts", "/analytics/segments"],
    commands: ["raiton analytics report"],
    mcpTools: ["analytics.cohort"],
    events: ["analytics.cohort.created"],
  },
  {
    id: "cdp",
    code: "007",
    label: "Destinations CDP",
    summary: "Destinations, mapping, consentement, minimisation des PII, retries et journal de livraison.",
    requires: ["foundation", "cohorts"],
    aliases: ["destinations", "sync", "dest"],
    routes: ["/analytics/destinations"],
    commands: ["raiton analytics doctor"],
    mcpTools: [],
    events: ["analytics.destination.created", "analytics.export.succeeded", "analytics.export.failed"],
  },
  {
    id: "privacy",
    code: "008",
    label: "Privacy",
    summary: "Consentement, minimisation, anonymisation, suppression par sujet, preuve et audit.",
    requires: ["foundation", "ingestion"],
    aliases: ["gdpr", "consent", "dsr", "privacy-first"],
    routes: ["/analytics/privacy"],
    commands: ["raiton analytics privacy"],
    mcpTools: [],
    events: ["analytics.subject.deleted", "analytics.subject.anonymized"],
  },
] as const

export type ErrorPolicy = "reject" | "clamp"

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
  organizationId?: string | null
}

/* -------------------------------------------------------------------------- */
/* Event schemas                                                              */
/* -------------------------------------------------------------------------- */

export type EventPropertyType = "string" | "number" | "boolean" | "object" | "array" | "date"

export interface EventPropertyDefinition {
  type: EventPropertyType
  required?: boolean
  description?: string
  pii?: boolean
  enum?: readonly unknown[]
}

export interface EventSchemaDefinition extends BaseRecord {
  name: string
  version: number
  description?: string | null
  properties: Record<string, EventPropertyDefinition>
  required: string[]
  allowAdditional: boolean
}

export interface DefineEventSchemaInput {
  name: string
  version?: number
  description?: string
  properties: Record<string, EventPropertyDefinition>
  required?: string[]
  allowAdditional?: boolean
}

/* -------------------------------------------------------------------------- */
/* Events, identities, sessions                                               */
/* -------------------------------------------------------------------------- */

export type EventSource = "server" | "client"

export interface EventRecord extends BaseRecord {
  eventId: string
  name: string
  schemaVersion: number
  properties: Record<string, unknown>
  occurredAt: string
  clientTimestamp?: string | null
  receivedAt: string
  source: EventSource
  identityId: string
  anonymousId?: string | null
  userId?: string | null
  sessionId?: string | null
  actorId?: string | null
  correlationId?: string | null
  minimized?: boolean
  timestampClamped?: boolean
}

export interface IngestEventInput {
  eventId?: string
  name: string
  version?: number
  properties?: Record<string, unknown>
  occurredAt?: string
  source?: EventSource
  identityId?: string
  anonymousId?: string
  userId?: string
  sessionId?: string
}

export interface IngestEventResult {
  event: EventRecord
  duplicate: boolean
  schemaVersion: number
  minimized: boolean
  timestampClamped: boolean
}

export interface IngestBatchResult {
  accepted: string[]
  rejected: Array<{index: number; eventId?: string; name?: string; code: string; message: string}>
  duplicates: number
  total: number
}

export type IdentityStatus = "anonymous" | "identified" | "merged" | "deleted" | "anonymized"
export type AliasPolicy = "merge" | "separate"

export interface IdentityRecord extends BaseRecord {
  anonymousId?: string | null
  userId?: string | null
  aliases: string[]
  profile: Record<string, unknown>
  properties: Record<string, unknown>
  status: IdentityStatus
  firstSeenAt: string
  lastSeenAt: string
  mergedIntoId?: string | null
}

export interface SessionRecord extends BaseRecord {
  identityId: string
  startedAt: string
  endedAt?: string | null
  lastActivityAt: string
  source: EventSource
  eventCount: number
}

/* -------------------------------------------------------------------------- */
/* Funnels, retention, cohorts, segments                                      */
/* -------------------------------------------------------------------------- */

export interface FunnelRecord extends BaseRecord {
  name: string
  description?: string | null
  steps: string[]
  windowSeconds: number
  segmentId?: string | null
  lastComputedAt?: string | null
  size?: number | null
  conversionRate?: number | null
}

export interface CreateFunnelInput {
  name: string
  description?: string
  steps: string[]
  windowSeconds?: number
  segmentId?: string
}

export interface FunnelStepStats {
  step: number
  event: string
  reached: number
  reachedRate: number
  dropoff: number
  dropoffRate: number
  medianTimeFromStartSeconds: number | null
  totalTimeFromStartSeconds: number
}

export interface FunnelResult {
  funnelId: string
  name: string
  windowSeconds: number
  segmentId: string | null
  totalEvents: number
  totalUsers: number
  entered: number
  converted: number
  conversionRate: number
  dropoff: number
  medianTimeToConvertSeconds: number | null
  averageTimeToConvertSeconds: number | null
  totalConversionTimeSeconds: number
  steps: FunnelStepStats[]
  computedAt: string
}

export interface FunnelComputeOptions {
  start?: string
  end?: string
  segmentId?: string
  windowSeconds?: number
}

export type RetentionPeriod = "day" | "week"

export interface RetentionQueryOptions {
  period?: RetentionPeriod
  periods?: number
  start?: string
  end?: string
  segmentId?: string
}

export interface RetentionCohortStats {
  cohort: string
  start: string
  size: number
  values: number[]
  rates: number[]
}

export interface RetentionResult {
  period: RetentionPeriod
  periods: number
  cohorts: RetentionCohortStats[]
  totalSubjects: number
  segmentId: string | null
  generatedAt: string
}

export type SegmentPropertyOperator = "eq" | "neq" | "contains" | "gt" | "lt" | "gte" | "lte"

export type SegmentRule =
  | {
    type: "event"
    event: string
    minCount?: number
    withinDays?: number
    properties?: Record<string, unknown>
  }
  | {
    type: "property"
    property: string
    operator: SegmentPropertyOperator
    value: unknown
  }
  | {
    type: "consent"
    purpose?: string
    status: "granted" | "withdrawn"
  }

export interface SegmentRecord extends BaseRecord {
  name: string
  description?: string | null
  rules: SegmentRule[]
  version: number
}

export interface CreateSegmentInput {
  name: string
  description?: string
  rules: SegmentRule[]
}

export interface CohortCriteria {
  events?: Array<{
    name: string
    minCount?: number
    properties?: Record<string, unknown>
  }>
  match?: "all" | "any"
  from?: string
  to?: string
  segmentId?: string
}

export interface CreateCohortInput {
  name: string
  description?: string
  criteria: CohortCriteria
  segmentId?: string
  quota?: number
  sampleRate?: number
}

export interface CohortRecord extends BaseRecord {
  name: string
  description?: string | null
  criteria: CohortCriteria
  segmentId?: string | null
  quota: number
  sampleRate: number
  subjects: string[]
  size: number
  eligibleSize?: number | null
  sampled: boolean
  computedAt?: string | null
}

export interface CohortComputation {
  cohortId: string
  name: string
  size: number
  totalEligible: number
  sampled: boolean
  sampleRate: number
  quota: number
  subjects: string[]
  computedAt: string
}

/* -------------------------------------------------------------------------- */
/* Consents, CDP, audit, deliveries                                           */
/* -------------------------------------------------------------------------- */

export type ConsentStatus = "granted" | "withdrawn"

export interface ConsentRecord extends BaseRecord {
  subjectId: string
  identityId?: string | null
  purpose: string
  status: ConsentStatus
  proof?: unknown
  source?: string | null
  grantedAt?: string | null
  withdrawnAt?: string | null
  expiresAt?: string | null
}

export interface RecordConsentInput {
  subjectId: string
  identityId?: string
  purpose?: string
  status?: ConsentStatus
  proof?: unknown
  source?: string
  expiresAt?: string
}

export type DestinationType = "webhook" | "mock" | "custom"

export interface DestinationRecord extends BaseRecord {
  name: string
  type: DestinationType
  config: Record<string, unknown>
  fieldMapping: Record<string, string>
  consentPurpose: string
  legalBasis: string
  piiAllowed: string[]
  enabled: boolean
  status: "active" | "disabled"
  failures: number
  deliveries: number
  lastDeliveryAt?: string | null
}

export interface CreateDestinationInput {
  name: string
  type: DestinationType
  config?: Record<string, unknown>
  fieldMapping?: Record<string, string>
  consentPurpose?: string
  legalBasis?: string
  piiAllowed?: string[]
  enabled?: boolean
}

export interface DeliveryLogRecord extends BaseRecord {
  destinationId: string
  kind: "cohort" | "events"
  cohortId?: string | null
  eventCount: number
  subjectCount: number
  status: "delivered" | "failed"
  attempts: number
  error?: string | null
  idempotencyKey?: string | null
  payloadHash?: string | null
  deliveredAt?: string | null
}

export interface AnalyticsAuditRecord extends BaseRecord {
  actorId?: string | null
  resourceType: string
  resourceId: string
  action: string
  decision: string
  correlationId?: string | null
  at: string
  metadata?: Record<string, unknown>
}

export interface SubjectActionCounts {
  events: number
  identities: number
  sessions: number
  cohortMemberships: number
  consents: number
}

export interface SubjectActionProof {
  proofId: string
  subjectId: string
  action: "delete" | "anonymize"
  at: string
  counts: SubjectActionCounts
  signature?: string
  metadata?: Record<string, unknown>
}

/* -------------------------------------------------------------------------- */
/* Operation context, repositories, adapter                                   */
/* -------------------------------------------------------------------------- */

export interface AnalyticsOperationContext {
  actorId?: string | null
  tenantId?: string | null
  organizationId?: string | null
  correlationId?: string | null
  requestId?: string | null
  ip?: string | null
  metadata?: Record<string, unknown>
}

export interface RepositoryQuery {
  limit?: number
  offset?: number
  orderBy?: string
  order?: "asc" | "desc"
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
  clear(): Promise<void>
}

export interface AnalyticsAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: CapabilityId[]
  schemas: Repository<EventSchemaDefinition>
  events: Repository<EventRecord>
  identities: Repository<IdentityRecord>
  sessions: Repository<SessionRecord>
  funnels: Repository<FunnelRecord>
  cohorts: Repository<CohortRecord>
  segments: Repository<SegmentRecord>
  destinations: Repository<DestinationRecord>
  consents: Repository<ConsentRecord>
  audits: Repository<AnalyticsAuditRecord>
  deliveries: Repository<DeliveryLogRecord>
  transaction<T>(fn: (adapter: AnalyticsAdapter) => Promise<T>): Promise<T>
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

export interface AnalyticsIngestionConfig {
  timestampToleranceSeconds: number
  clockSkewPolicy: ErrorPolicy
  dedupeWindowSeconds: number
  batchSize: number
  maxEventBytes: number
  requireSchema: boolean
  defaultSource: EventSource
}

export interface AnalyticsIdentityConfig {
  aliasPolicy: AliasPolicy
  sessionTimeoutSeconds: number
}

export interface AnalyticsFunnelsConfig {
  defaultWindowSeconds: number
  maxSteps: number
}

export interface AnalyticsRetentionConfig {
  period: RetentionPeriod
  periods: number
  cleanupAfterDays: number
}

export interface AnalyticsCohortsConfig {
  quota: number
  sampleRate: number
  maxExportSize: number
}

export interface AnalyticsDestinationsConfig {
  maxAttempts: number
  backoffMs: number
  timeoutMs: number
  batchSize: number
}

export interface AnalyticsPrivacyConfig {
  defaultPurpose: string
  consentPolicy: "reject" | "minimize" | "off"
  piiFields: string[]
  piiMappings: Record<string, string>
  anonymizeSalt: string
}

export interface AnalyticsSecretsConfig {
  signingKeyEnv: string
  encryptionKeyEnv: string
}

export interface AnalyticsPersistenceConfig {
  orm?: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"
  dialect: "postgres" | "mysql" | "sqlite"
  directory: string
  tablePrefix: string
  strategy: "row" | "schema" | "database"
  manifest: string
}

export interface AnalyticsObservabilityConfig {
  logLevel: "debug" | "info" | "warn" | "error" | "silent"
  metrics: boolean
  traces: boolean
}

export interface AnalyticsQuotasConfig {
  maxEvents: number
  maxEventsPerTenant: number | null
  maxEventsPerOrganization: number | null
  maxExports: number
}

export interface AnalyticsModuleConfig {
  capabilities: CapabilityId[]
  multiTenant: boolean
  eventSchemas: DefineEventSchemaInput[]
  ingestion: AnalyticsIngestionConfig
  identity: AnalyticsIdentityConfig
  funnels: AnalyticsFunnelsConfig
  retention: AnalyticsRetentionConfig
  cohorts: AnalyticsCohortsConfig
  destinations: AnalyticsDestinationsConfig
  privacy: AnalyticsPrivacyConfig
  secrets: AnalyticsSecretsConfig
  persistence: AnalyticsPersistenceConfig
  observability: AnalyticsObservabilityConfig
  quotas: AnalyticsQuotasConfig
}

export interface AnalyticsModuleConfigInput {
  capabilities?: CapabilityInput[] | string
  multiTenant?: boolean
  eventSchemas?: DefineEventSchemaInput[]
  ingestion?: Partial<AnalyticsIngestionConfig>
  identity?: Partial<AnalyticsIdentityConfig>
  funnels?: Partial<AnalyticsFunnelsConfig>
  retention?: Partial<AnalyticsRetentionConfig>
  cohorts?: Partial<AnalyticsCohortsConfig>
  destinations?: Partial<AnalyticsDestinationsConfig>
  privacy?: Partial<AnalyticsPrivacyConfig>
  secrets?: Partial<AnalyticsSecretsConfig>
  persistence?: Partial<AnalyticsPersistenceConfig>
  observability?: Partial<AnalyticsObservabilityConfig>
  quotas?: Partial<AnalyticsQuotasConfig>
  adapter?: unknown
  [key: string]: unknown
}

/* -------------------------------------------------------------------------- */
/* Health, hooks                                                              */
/* -------------------------------------------------------------------------- */

export interface AnalyticsHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message?: string
  remediation?: string
}

export interface AnalyticsHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  adapter: string
  adapterVersion: string
  capabilities: CapabilityId[]
  pendingMigrations: string[]
  checks: AnalyticsHealthCheck[]
  counts?: {
    schemas: number
    events: number
    rejectedEvents: number
    pendingExports: number
    destinations: number
    consents: number
  }
}

export interface HostEventInput {
  name: string
  eventId?: string
  properties?: Record<string, unknown>
  occurredAt?: string
  identityId?: string
  anonymousId?: string
  userId?: string
  source?: EventSource
  actorId?: string | null
  tenantId?: string | null
  organizationId?: string | null
  correlationId?: string | null
}

export interface AnalyticsHooks {
  vault?: {
    encrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    sign?(value: unknown): Promise<string> | string
    decrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
  }
  compliance?: {
    evidence?(entry: {
      resourceType: string
      resourceId: string
      action: string
      decision: string
      actorId?: string | null
      tenantId?: string | null
      organizationId?: string | null
      correlationId?: string | null
      metadata?: Record<string, unknown>
    }): Promise<void> | void
    dsr?(entry: {
      proofId: string
      subjectId: string
      action: "delete" | "anonymize"
      at: string
      counts: SubjectActionCounts
      actorId?: string | null
      tenantId?: string | null
      organizationId?: string | null
    }): Promise<void> | void
  }
  flags?: {
    exposure?(entry: {
      eventId: string
      flagKey: string
      variant?: unknown
      subjectId: string
      tenantId?: string | null
      organizationId?: string | null
      occurredAt: string
    }): Promise<void> | void
  }
  agents?: {
    resources?(): unknown[]
  }
  destinations?: {
    deliver?(input: {
      destination: DestinationRecord
      records: unknown[]
      attempt: number
      tenantId?: string | null
      organizationId?: string | null
    }): Promise<void> | void
    onConsentWithdrawn?(entry: {
      subjectId: string
      purpose: string
      tenantId?: string | null
      organizationId?: string | null
      at: string
      actorId?: string | null
    }): Promise<void> | void
  }
  hostEvents?: {
    ingestEvent?(event: HostEventInput, ctx: AnalyticsOperationContext): Promise<IngestEventResult> | IngestEventResult
  }
}
