import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AnalyticsAdapter,
  AnalyticsOperationContext,
  DefineEventSchemaInput,
  EventPropertyDefinition,
  EventRecord,
  EventSchemaDefinition,
  EventSource,
  IngestBatchResult,
  IngestEventInput,
  IngestEventResult,
  IdentityRecord,
} from "../types.ts"
import {validateEventSchemaInput} from "../config.ts"
import {ANALYTICS_ERRORS, AnalyticsError, isAnalyticsError} from "../errors.ts"
import {NAME_PATTERN, checksumOf, deepEqual, stripPii} from "../utils.ts"

const EVENT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

export class IngestionService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("ingestion")
  }

  async defineSchema(input: DefineEventSchemaInput, ctx: AnalyticsOperationContext = {}): Promise<EventSchemaDefinition> {
    this.assertEnabled()
    const issues = validateEventSchemaInput(input)
    if (issues.length) throw new AnalyticsError(ANALYTICS_ERRORS.SCHEMA_INVALID, {issues})
    const scope = this.kernel.scopeOf(ctx)
    const version = input.version ?? 1
    const existing = await this.kernel.adapter.schemas.findOne({
      name: input.name,
      version,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const definition = {
      name: input.name,
      version,
      description: input.description ?? null,
      properties: input.properties,
      required: input.required ?? Object.entries(input.properties)
        .filter(([, property]) => property.required)
        .map(([key]) => key),
      allowAdditional: input.allowAdditional ?? true,
    }
    if (existing) {
      const comparable = {
        name: existing.name,
        version: existing.version,
        description: existing.description ?? null,
        properties: existing.properties,
        required: existing.required,
        allowAdditional: existing.allowAdditional,
      }
      if (checksumOf(comparable) === checksumOf(definition)) return existing
      throw new AnalyticsError(ANALYTICS_ERRORS.SCHEMA_CONFLICT, {name: input.name, version})
    }
    if ((input.required ?? []).some(field => !(field in input.properties))) {
      throw new AnalyticsError(ANALYTICS_ERRORS.SCHEMA_INVALID, {issues: ["required référence un champ inconnu."]})
    }
    const schema = await this.kernel.adapter.schemas.create({
      ...definition,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    await this.kernel.recordAudit("event_schema", schema.id, "schema.declare", "allowed", ctx, {
      name: schema.name,
      version: schema.version,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsSchemaDeclared, {
      eventId: crypto.randomUUID(),
      schemaId: schema.id,
      name: schema.name,
      version: schema.version,
      required: schema.required,
    }, ctx)
    return schema
  }

  async listSchemas(ctx: AnalyticsOperationContext = {}): Promise<EventSchemaDefinition[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const schemas = await this.kernel.adapter.schemas.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return schemas.sort((left, right) => left.name.localeCompare(right.name) || left.version - right.version)
  }

  private async findSchema(name: string, version: number | undefined, scope: ReturnType<AnalyticsKernel["scopeOf"]>, adapter: AnalyticsAdapter): Promise<EventSchemaDefinition | null> {
    const schemas = await adapter.schemas.findMany({
      name,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    if (version !== undefined) return schemas.find(schema => schema.version === version) ?? null
    return [...schemas].sort((left, right) => right.version - left.version)[0] ?? null
  }

  private propertyTypeValid(property: EventPropertyDefinition, value: unknown): boolean {
    switch (property.type) {
      case "string": return typeof value === "string"
      case "number": return typeof value === "number" && Number.isFinite(value)
      case "boolean": return typeof value === "boolean"
      case "object": return Boolean(value) && typeof value === "object" && !Array.isArray(value)
      case "array": return Array.isArray(value)
      case "date": return typeof value === "string" && !Number.isNaN(Date.parse(value))
    }
  }

  private validateProperties(schema: EventSchemaDefinition, properties: Record<string, unknown>): string[] {
    const issues: string[] = []
    const required = new Set([
      ...schema.required,
      ...Object.entries(schema.properties).filter(([, definition]) => definition.required).map(([key]) => key),
    ])
    for (const field of required) {
      if (properties[field] === undefined || properties[field] === null) {
        issues.push(`Le champ requis "${field}" est absent.`)
      }
    }
    for (const [key, value] of Object.entries(properties)) {
      const definition = schema.properties[key]
      if (!definition) {
        if (!schema.allowAdditional) issues.push(`Le champ "${key}" n'est pas autorisé par le schéma.`)
        continue
      }
      if (value === undefined || value === null) continue
      if (!this.propertyTypeValid(definition, value)) {
        issues.push(`Le champ "${key}" doit être de type ${definition.type}.`)
        continue
      }
      if (definition.enum && !definition.enum.some(allowed => deepEqual(allowed, value))) {
        issues.push(`Le champ "${key}" doit appartenir à l'énumération déclarée.`)
      }
    }
    return issues
  }

  private async reject(input: {name?: string; eventId?: string; source?: string}, code: string, reason: string, error: AnalyticsError, ctx: AnalyticsOperationContext, startedAt: number): Promise<never> {
    this.kernel.metrics.recordIngest(input.name ?? "unknown", {
      rejected: true,
      code,
      latencyMs: this.kernel.now() - startedAt,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsEventRejected, {
      eventId: crypto.randomUUID(),
      externalEventId: input.eventId,
      name: input.name,
      code,
      source: input.source,
      reason,
    }, ctx)
    throw error
  }

  private async checkQuota(scope: ReturnType<AnalyticsKernel["scopeOf"]>, adapter: AnalyticsAdapter): Promise<void> {
    const quotas = this.kernel.config.quotas
    const total = await adapter.events.count()
    if (total >= quotas.maxEvents) {
      throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxEvents",
        limit: quotas.maxEvents,
        current: total,
      })
    }
    if (quotas.maxEventsPerTenant !== null && scope.tenantId !== null) {
      const current = await adapter.events.count({tenantId: scope.tenantId})
      if (current >= quotas.maxEventsPerTenant) {
        throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
          dimension: "maxEventsPerTenant",
          limit: quotas.maxEventsPerTenant,
          current,
          tenantId: scope.tenantId,
        })
      }
    }
    if (quotas.maxEventsPerOrganization !== null && scope.organizationId !== null) {
      const current = await adapter.events.count({organizationId: scope.organizationId})
      if (current >= quotas.maxEventsPerOrganization) {
        throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
          dimension: "maxEventsPerOrganization",
          limit: quotas.maxEventsPerOrganization,
          current,
          organizationId: scope.organizationId,
        })
      }
    }
  }

  async ingestEvent(input: IngestEventInput, ctx: AnalyticsOperationContext = {}): Promise<IngestEventResult> {
    this.assertEnabled()
    const startedAt = this.kernel.now()
    const nowMs = this.kernel.now()
    const nowIso = this.kernel.iso(nowMs)
    const meta = {
      name: typeof input?.name === "string" ? input.name : undefined,
      eventId: typeof input?.eventId === "string" ? input.eventId : undefined,
      source: input?.source ?? this.kernel.config.ingestion.defaultSource,
    }
    try {
      if (!input || typeof input !== "object") {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["Événement absent."]})
      }
      if (typeof input.name !== "string" || !EVENT_NAME.test(input.name)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["name doit être un identifiant non vide."]})
      }
      if (input.eventId !== undefined && (typeof input.eventId !== "string" || !input.eventId.trim())) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["eventId doit être une chaîne non vide."]})
      }
      const eventId = input.eventId ?? crypto.randomUUID()
      const source: EventSource = input.source ?? this.kernel.config.ingestion.defaultSource
      if (!["server", "client"].includes(source)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["source doit valoir server ou client."]})
      }
      const properties = input.properties ?? {}
      if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["properties doit être un objet."]})
      }
      const bytes = Buffer.byteLength(JSON.stringify({name: input.name, properties, occurredAt: input.occurredAt ?? nowIso}))
      if (bytes > this.kernel.config.ingestion.maxEventBytes) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_TOO_LARGE, {
          bytes,
          maxEventBytes: this.kernel.config.ingestion.maxEventBytes,
        })
      }
      const rawOccurredAt = input.occurredAt ?? nowIso
      const occurredMs = Date.parse(rawOccurredAt)
      if (Number.isNaN(occurredMs)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_INVALID, {issues: ["occurredAt doit être une date ISO valide."]})
      }
      let occurredAt = new Date(occurredMs).toISOString()
      let timestampClamped = false
      const toleranceMs = this.kernel.config.ingestion.timestampToleranceSeconds * 1000
      const skew = occurredMs - nowMs
      if (Math.abs(skew) > toleranceMs) {
        if (this.kernel.config.ingestion.clockSkewPolicy === "clamp") {
          const clampedMs = skew > 0 ? nowMs : nowMs - toleranceMs
          occurredAt = new Date(clampedMs).toISOString()
          timestampClamped = true
        } else {
          throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_CLOCK_SKEW, {
            occurredAt: rawOccurredAt,
            now: nowIso,
            toleranceSeconds: this.kernel.config.ingestion.timestampToleranceSeconds,
            policy: "reject",
          })
        }
      }
      const scope = this.kernel.scopeOf(ctx)
      const schema = await this.findSchema(input.name, input.version, scope, this.kernel.adapter)
      let schemaVersion = input.version ?? 1
      if (schema) {
        schemaVersion = schema.version
        const issues = this.validateProperties(schema, properties)
        if (issues.length) {
          throw new AnalyticsError(ANALYTICS_ERRORS.EVENT_SCHEMA_INVALID, {
            name: input.name,
            version: schema.version,
            issues,
          })
        }
      } else if (this.kernel.config.ingestion.requireSchema) {
        throw new AnalyticsError(ANALYTICS_ERRORS.SCHEMA_NOT_FOUND, {
          name: input.name,
          version: input.version ?? null,
          hint: "Déclarez le schéma ou désactivez ingestion.requireSchema.",
        })
      } else if (input.version !== undefined) {
        schemaVersion = input.version
      }

      const existing = (await this.kernel.adapter.events.findMany({
        eventId,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })).find(event => nowMs - Date.parse(event.receivedAt) <= this.kernel.config.ingestion.dedupeWindowSeconds * 1000)
      if (existing) {
        this.kernel.metrics.recordIngest(input.name, {duplicate: true, latencyMs: this.kernel.now() - startedAt})
        await this.kernel.publish(this.kernel.eventsModule.AnalyticsEventIngested, {
          eventId: crypto.randomUUID(),
          storedEventId: existing.id,
          externalEventId: existing.eventId,
          name: existing.name,
          schemaVersion: existing.schemaVersion,
          source: existing.source,
          identityId: existing.identityId,
          duplicate: true,
        }, ctx)
        return {event: existing, duplicate: true, schemaVersion: existing.schemaVersion, minimized: Boolean(existing.minimized), timestampClamped: false}
      }

      await this.checkQuota(scope, this.kernel.adapter)

      const committed = await this.kernel.adapter.transaction(async adapter => {
        let identity: IdentityRecord | null = null
        let identityId: string
        let effectiveProperties = properties
        let minimized = false
        if (this.kernel.config.capabilities.includes("identity")) {
          identity = await this.kernel.identity.ensureForIngest(input, scope, nowIso, adapter)
          identityId = identity.id
          if (this.kernel.config.capabilities.includes("privacy")) {
            const consent = await this.kernel.identity.evaluateIngestConsent(identity, input, properties, ctx, nowMs, adapter)
            effectiveProperties = consent.properties
            minimized = consent.minimized
          }
        } else {
          identityId = input.identityId ?? (input.userId ? `user_${input.userId}` : undefined) ?? (input.anonymousId ? `anon_${input.anonymousId}` : `anon_${crypto.randomUUID()}`)
          if (this.kernel.config.capabilities.includes("privacy")) {
            const usage = crypto.randomUUID()
            const pseudoIdentity: IdentityRecord = {
              id: identityId,
              anonymousId: input.anonymousId ?? null,
              userId: input.userId ?? null,
              aliases: [],
              profile: {},
              properties: {},
              status: input.userId ? "identified" : "anonymous",
              firstSeenAt: nowIso,
              lastSeenAt: nowIso,
              mergedIntoId: null,
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              createdAt: nowIso,
              updatedAt: nowIso,
            }
            void usage
            const consent = await this.kernel.identity.evaluateIngestConsent(pseudoIdentity, input, properties, ctx, nowMs, adapter)
            effectiveProperties = consent.properties
            minimized = consent.minimized
          }
        }
        const eventDraft = {
          occurredAt,
          source,
          sessionId: input.sessionId,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
        }
        let sessionId: string | null = input.sessionId ?? null
        if (identity && this.kernel.config.capabilities.includes("identity") && identity.status !== "deleted" && identity.status !== "anonymized") {
          const session = await this.kernel.identity.touchSessionForEvent(identity, eventDraft, nowMs, adapter)
          sessionId = session.id
        }
        const event = await adapter.events.create({
          eventId,
          name: input.name,
          schemaVersion,
          properties: effectiveProperties,
          occurredAt,
          clientTimestamp: input.occurredAt ?? null,
          receivedAt: nowIso,
          source,
          identityId,
          anonymousId: input.anonymousId ?? identity?.anonymousId ?? null,
          userId: input.userId ?? identity?.userId ?? null,
          sessionId,
          actorId: ctx.actorId ?? null,
          correlationId: ctx.correlationId ?? ctx.requestId ?? null,
          minimized,
          timestampClamped,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
        })
        return {event, identity, minimized, timestampClamped}
      })

      this.kernel.metrics.recordIngest(input.name, {latencyMs: this.kernel.now() - startedAt})
      await this.kernel.publish(this.kernel.eventsModule.AnalyticsEventIngested, {
        eventId: crypto.randomUUID(),
        storedEventId: committed.event.id,
        externalEventId: committed.event.eventId,
        name: committed.event.name,
        schemaVersion: committed.event.schemaVersion,
        source: committed.event.source,
        identityId: committed.event.identityId,
        duplicate: false,
      }, ctx)
      const flagKey = typeof properties.flagKey === "string"
        ? properties.flagKey
        : committed.event.name === "flag_exposure" && typeof committed.event.properties.flagKey === "string"
          ? committed.event.properties.flagKey
          : undefined
      if (flagKey && this.kernel.hooks.flags?.exposure) {
        try {
          await this.kernel.hooks.flags.exposure({
            eventId: committed.event.id,
            flagKey,
            variant: committed.event.properties.variant,
            subjectId: committed.event.identityId,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            occurredAt: committed.event.occurredAt,
          })
        } catch {
          // Flag exposure consumers cannot break ingestion.
        }
      }
      return {
        event: committed.event,
        duplicate: false,
        schemaVersion: committed.event.schemaVersion,
        minimized: committed.minimized,
        timestampClamped: committed.timestampClamped,
      }
    } catch (error) {
      if (isAnalyticsError(error)) {
        return this.reject(meta, error.code, error.message, error, ctx, startedAt)
      }
      throw error
    }
  }

  async ingestBatch(events: IngestEventInput[], ctx: AnalyticsOperationContext = {}): Promise<IngestBatchResult> {
    this.assertEnabled()
    if (!Array.isArray(events)) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["events doit être un tableau."]})
    }
    if (events.length > this.kernel.config.ingestion.batchSize) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {
        issues: [`Le batch dépasse la taille maximale de ${this.kernel.config.ingestion.batchSize} événements.`],
        maxBatchSize: this.kernel.config.ingestion.batchSize,
      })
    }
    const result: IngestBatchResult = {accepted: [], rejected: [], duplicates: 0, total: events.length}
    for (const [index, input] of events.entries()) {
      try {
        const ingested = await this.ingestEvent(input, ctx)
        if (ingested.duplicate) {
          result.duplicates += 1
          result.accepted.push(ingested.event.id)
        } else {
          result.accepted.push(ingested.event.id)
        }
      } catch (error) {
        if (!isAnalyticsError(error)) throw error
        result.rejected.push({
          index,
          eventId: typeof input?.eventId === "string" ? input.eventId : undefined,
          name: typeof input?.name === "string" ? input.name : undefined,
          code: error.code,
          message: error.message,
        })
      }
    }
    return result
  }

  async listEvents(ctx: AnalyticsOperationContext = {}, filter: {name?: string; identityId?: string; limit?: number} = {}): Promise<EventRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const events = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const filtered = events
      .filter(event => !filter.name || event.name === filter.name)
      .filter(event => !filter.identityId || event.identityId === filter.identityId)
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))
    return filter.limit ? filtered.slice(0, filter.limit) : filtered
  }
}
