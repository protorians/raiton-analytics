import {defineEvent, t} from "raiton/contracts"
import {sanitizePayload, sanitizeSecrets} from "./utils.ts"

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  actorId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const AnalyticsInstallationCompleted = defineEvent({
  name: "analytics.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const AnalyticsStarted = defineEvent({
  name: "analytics.started",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const AnalyticsSchemaDeclared = defineEvent({
  name: "analytics.schema.declared",
  version: 1,
  payload: t.object({
    ...envelope,
    schemaId: t.string(),
    name: t.string(),
    version: t.number(),
    required: t.array(t.string()),
  }),
})

export const AnalyticsEventIngested = defineEvent({
  name: "analytics.event.ingested",
  version: 1,
  payload: t.object({
    ...envelope,
    storedEventId: t.string(),
    externalEventId: t.string(),
    name: t.string(),
    schemaVersion: t.number(),
    source: t.string(),
    identityId: t.string(),
    duplicate: t.boolean(),
  }),
})

export const AnalyticsEventRejected = defineEvent({
  name: "analytics.event.rejected",
  version: 1,
  payload: t.object({
    ...envelope,
    externalEventId: t.optional(t.string()),
    name: t.optional(t.string()),
    code: t.string(),
    source: t.optional(t.string()),
    reason: t.string(),
  }),
})

export const AnalyticsIdentityAliased = defineEvent({
  name: "analytics.identity.aliased",
  version: 1,
  payload: t.object({
    ...envelope,
    anonymousId: t.string(),
    userId: t.string(),
    sourceIdentityId: t.string(),
    targetIdentityId: t.string(),
    policy: t.string(),
    reassignedEvents: t.number(),
    reassignedSessions: t.number(),
  }),
})

export const AnalyticsConsentRecorded = defineEvent({
  name: "analytics.consent.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    consentId: t.string(),
    subjectId: t.string(),
    purpose: t.string(),
    status: t.string(),
    expiresAt: t.optional(t.string()),
  }),
})

export const AnalyticsConsentWithdrawn = defineEvent({
  name: "analytics.consent.withdrawn",
  version: 1,
  payload: t.object({
    ...envelope,
    consentId: t.string(),
    subjectId: t.string(),
    purpose: t.string(),
  }),
})

export const AnalyticsFunnelComputed = defineEvent({
  name: "analytics.funnel.computed",
  version: 1,
  payload: t.object({
    ...envelope,
    funnelId: t.string(),
    name: t.string(),
    entered: t.number(),
    converted: t.number(),
    conversionRate: t.number(),
    windowSeconds: t.number(),
  }),
})

export const AnalyticsCohortCreated = defineEvent({
  name: "analytics.cohort.created",
  version: 1,
  payload: t.object({
    ...envelope,
    cohortId: t.string(),
    name: t.string(),
    quota: t.number(),
    sampleRate: t.number(),
  }),
})

export const AnalyticsDestinationCreated = defineEvent({
  name: "analytics.destination.created",
  version: 1,
  payload: t.object({
    ...envelope,
    destinationId: t.string(),
    name: t.string(),
    type: t.string(),
    consentPurpose: t.string(),
  }),
})

export const AnalyticsExportSucceeded = defineEvent({
  name: "analytics.export.succeeded",
  version: 1,
  payload: t.object({
    ...envelope,
    deliveryLogId: t.string(),
    destinationId: t.string(),
    kind: t.string(),
    cohortId: t.optional(t.string()),
    eventCount: t.number(),
    subjectCount: t.number(),
    attempts: t.number(),
    idempotent: t.boolean(),
  }),
})

export const AnalyticsExportFailed = defineEvent({
  name: "analytics.export.failed",
  version: 1,
  payload: t.object({
    ...envelope,
    deliveryLogId: t.string(),
    destinationId: t.string(),
    kind: t.string(),
    cohortId: t.optional(t.string()),
    attempts: t.number(),
    code: t.string(),
    reason: t.string(),
  }),
})

export const AnalyticsSubjectDeleted = defineEvent({
  name: "analytics.subject.deleted",
  version: 1,
  payload: t.object({
    ...envelope,
    proofId: t.string(),
    subjectId: t.string(),
    events: t.number(),
    identities: t.number(),
    sessions: t.number(),
    cohortMemberships: t.number(),
  }),
})

export const AnalyticsSubjectAnonymized = defineEvent({
  name: "analytics.subject.anonymized",
  version: 1,
  payload: t.object({
    ...envelope,
    proofId: t.string(),
    subjectId: t.string(),
    events: t.number(),
    identities: t.number(),
    sessions: t.number(),
    cohortMemberships: t.number(),
  }),
})

export const AnalyticsAuditRecorded = defineEvent({
  name: "analytics.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    resourceType: t.string(),
    resourceId: t.string(),
    action: t.string(),
    decision: t.string(),
  }),
})

export const ANALYTICS_EVENTS = {
  InstallationCompleted: AnalyticsInstallationCompleted,
  Started: AnalyticsStarted,
  SchemaDeclared: AnalyticsSchemaDeclared,
  EventIngested: AnalyticsEventIngested,
  EventRejected: AnalyticsEventRejected,
  IdentityAliased: AnalyticsIdentityAliased,
  ConsentRecorded: AnalyticsConsentRecorded,
  ConsentWithdrawn: AnalyticsConsentWithdrawn,
  FunnelComputed: AnalyticsFunnelComputed,
  CohortCreated: AnalyticsCohortCreated,
  DestinationCreated: AnalyticsDestinationCreated,
  ExportSucceeded: AnalyticsExportSucceeded,
  ExportFailed: AnalyticsExportFailed,
  SubjectDeleted: AnalyticsSubjectDeleted,
  SubjectAnonymized: AnalyticsSubjectAnonymized,
  AuditRecorded: AnalyticsAuditRecorded,
} as const

export interface PublishedAnalyticsEvent {
  name: string
  version: number
  occurredAt: string
  payload: Record<string, unknown>
  metadata: {
    actorId?: string | null
    tenantId?: string | null
    organizationId?: string | null
    correlationId?: string | null
  }
}

type EventListener = (event: PublishedAnalyticsEvent) => void | Promise<void>

/**
 * Lifecycle event publisher. It publishes typed, timestamped envelopes to
 * local subscribers and never fails when no listener is registered. It creates
 * no second event bus: an optional host publisher (for example Raiton's
 * EventBus) receives the same contract definition and sanitized payload.
 */
export class AnalyticsEventPublisher {
  private readonly listeners = new Set<EventListener>()
  private readonly history: PublishedAnalyticsEvent[] = []
  private host?: (definition: any, payload: any, metadata: any) => Promise<unknown>
  private piiFields: string[] = []

  constructor(host?: (definition: any, payload: any, metadata: any) => Promise<unknown>, piiFields: string[] = []) {
    this.host = host
    this.piiFields = piiFields
  }

  setHost(host: ((definition: any, payload: any, metadata: any) => Promise<unknown>) | undefined): this {
    this.host = host
    return this
  }

  setPiiFields(fields: string[]): this {
    this.piiFields = fields
    return this
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  published(): PublishedAnalyticsEvent[] {
    return this.history.map(event => structuredClone(event))
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    metadata: PublishedAnalyticsEvent["metadata"] = {},
    occurredAt: string = new Date().toISOString(),
  ): Promise<PublishedAnalyticsEvent> {
    const safePayload = sanitizePayload({...payload, occurredAt}, this.piiFields) as Record<string, unknown>
    const event: PublishedAnalyticsEvent = {
      name: definition.name,
      version: definition.version ?? 1,
      occurredAt,
      payload: safePayload,
      metadata: {...metadata},
    }
    this.history.push(event)
    for (const listener of this.listeners) {
      try {
        await listener(event)
      } catch {
        // A failing consumer never breaks the analytics transition.
      }
    }
    if (this.host) {
      try {
        await this.host(definition, event.payload, metadata)
      } catch {
        // The host bus outage is retried by the host; local consistency remains.
      }
    }
    return event
  }
}

export {sanitizeSecrets, sanitizePayload}
