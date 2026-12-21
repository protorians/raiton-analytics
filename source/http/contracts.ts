import {t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const DeclareSchemaBody = t.object({
  name: t.string().min(1),
  version: t.optional(t.number()),
  description: t.optional(t.string()),
  properties: t.any(),
  required: t.optional(t.array(t.string())),
  allowAdditional: t.optional(t.boolean()),
})

export const TrackEventBody = t.object({
  name: t.string().min(1),
  eventId: t.optional(t.string()),
  version: t.optional(t.number()),
  properties: t.optional(t.any()),
  occurredAt: t.optional(t.string()),
  source: t.optional(t.string()),
  identityId: t.optional(t.string()),
  anonymousId: t.optional(t.string()),
  userId: t.optional(t.string()),
  sessionId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
})

export const BatchTrackBody = t.object({
  events: t.array(TrackEventBody),
  correlationId: t.optional(t.string()),
})

export const AliasIdentityBody = t.object({
  anonymousId: t.optional(t.string()),
  identityId: t.optional(t.string()),
  userId: t.optional(t.string()),
  alias: t.optional(t.string()),
})

export const RecordConsentBody = t.object({
  subjectId: t.string().min(1),
  identityId: t.optional(t.string()),
  purpose: t.optional(t.string()),
  status: t.optional(t.string()),
  proof: t.optional(t.any()),
  source: t.optional(t.string()),
  expiresAt: t.optional(t.string()),
})

export const WithdrawConsentBody = t.object({
  subjectId: t.string().min(1),
  purpose: t.optional(t.string()),
  proof: t.optional(t.any()),
})

export const CreateFunnelBody = t.object({
  name: t.string().min(1),
  description: t.optional(t.string()),
  steps: t.array(t.string()),
  windowSeconds: t.optional(t.number()),
  segmentId: t.optional(t.string()),
})

export const ComputeFunnelBody = t.object({
  start: t.optional(t.string()),
  end: t.optional(t.string()),
  segmentId: t.optional(t.string()),
  windowSeconds: t.optional(t.number()),
})

export const RetentionQueryBody = t.object({
  period: t.optional(t.string()),
  periods: t.optional(t.number()),
  start: t.optional(t.string()),
  end: t.optional(t.string()),
  segmentId: t.optional(t.string()),
})

export const CreateCohortBody = t.object({
  name: t.string().min(1),
  description: t.optional(t.string()),
  criteria: t.any(),
  segmentId: t.optional(t.string()),
  quota: t.optional(t.number()),
  sampleRate: t.optional(t.number()),
})

export const ExportCohortBody = t.object({
  destinationId: t.string().min(1),
  idempotencyKey: t.optional(t.string()),
})

export const CreateSegmentBody = t.object({
  name: t.string().min(1),
  description: t.optional(t.string()),
  rules: t.array(t.any()),
})

export const CreateDestinationBody = t.object({
  name: t.string().min(1),
  type: t.string().min(1),
  config: t.optional(t.any()),
  fieldMapping: t.optional(t.any()),
  consentPurpose: t.optional(t.string()),
  legalBasis: t.optional(t.string()),
  piiAllowed: t.optional(t.array(t.string())),
  enabled: t.optional(t.boolean()),
})

export const PrivacySubjectBody = t.object({
  subject: t.string().min(1),
})

export const ListQuery = t.object({
  status: t.optional(t.string()),
  identityId: t.optional(t.string()),
  name: t.optional(t.string()),
  limit: t.optional(t.number()),
  offset: t.optional(t.number()),
})

export const View = t.any()

export const RequestContextSchema = t.object(ctx)

export const ANALYTICS_HTTP_CONTRACTS = {
  health: {method: "GET", path: "/analytics/health", output: View},
  declareSchema: {method: "POST", path: "/analytics/schemas", body: DeclareSchemaBody, output: View},
  listSchemas: {method: "GET", path: "/analytics/schemas", output: View},
  track: {method: "POST", path: "/analytics/track", body: TrackEventBody, output: View},
  trackBatch: {method: "POST", path: "/analytics/batch", body: BatchTrackBody, output: View},
  aliasIdentity: {method: "POST", path: "/analytics/identities/alias", body: AliasIdentityBody, output: View},
  resolveIdentity: {method: "GET", path: "/analytics/identities/resolve", output: View},
  listIdentities: {method: "GET", path: "/analytics/identities", output: View},
  recordConsent: {method: "POST", path: "/analytics/consents", body: RecordConsentBody, output: View},
  withdrawConsent: {method: "POST", path: "/analytics/consents/withdraw", body: WithdrawConsentBody, output: View},
  listSessions: {method: "GET", path: "/analytics/sessions", output: View},
  createFunnel: {method: "POST", path: "/analytics/funnels", body: CreateFunnelBody, output: View},
  listFunnels: {method: "GET", path: "/analytics/funnels", output: View},
  computeFunnel: {method: "POST", path: "/analytics/funnels/:id/compute", body: ComputeFunnelBody, output: View},
  queryRetention: {method: "POST", path: "/analytics/retention/query", body: RetentionQueryBody, output: View},
  createCohort: {method: "POST", path: "/analytics/cohorts", body: CreateCohortBody, output: View},
  listCohorts: {method: "GET", path: "/analytics/cohorts", output: View},
  computeCohort: {method: "POST", path: "/analytics/cohorts/:id/compute", output: View},
  exportCohort: {method: "POST", path: "/analytics/cohorts/:id/export", body: ExportCohortBody, output: View},
  createSegment: {method: "POST", path: "/analytics/segments", body: CreateSegmentBody, output: View},
  listSegments: {method: "GET", path: "/analytics/segments", output: View},
  createDestination: {method: "POST", path: "/analytics/destinations", body: CreateDestinationBody, output: View},
  listDestinations: {method: "GET", path: "/analytics/destinations", output: View},
  disableDestination: {method: "POST", path: "/analytics/destinations/:id/disable", output: View},
  deleteSubject: {method: "POST", path: "/analytics/privacy/delete", body: PrivacySubjectBody, output: View},
  anonymizeSubject: {method: "POST", path: "/analytics/privacy/anonymize", body: PrivacySubjectBody, output: View},
} as const
