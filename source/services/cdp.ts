import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AnalyticsOperationContext,
  CreateDestinationInput,
  DeliveryLogRecord,
  DestinationRecord,
  EventRecord,
  IdentityRecord,
} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError, isAnalyticsError} from "../errors.ts"
import {NAME_PATTERN, checksumOf, isPiiKey, piiBaseKey, stripPii} from "../utils.ts"

export interface DestinationTransportInput {
  destination: DestinationRecord
  records: unknown[]
  attempt: number
  tenantId?: string | null
  organizationId?: string | null
}

export type DestinationTransport = (input: DestinationTransportInput) => Promise<void> | void

export interface ExportResult {
  deliveryLog: DeliveryLogRecord
  status: "delivered"
  idempotent: boolean
  attempts: number
  recordCount: number
}

export class CdpService {
  private readonly transports = new Map<string, DestinationTransport>()

  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("cdp")
  }

  /** Register a deterministic transport for a destination id or type (tests, custom adapters). */
  registerTransport(key: string, transport: DestinationTransport): this {
    this.transports.set(key, transport)
    return this
  }

  async createDestination(input: CreateDestinationInput, ctx: AnalyticsOperationContext = {}): Promise<DestinationRecord> {
    this.assertEnabled()
    const issues: string[] = []
    if (!input || typeof input !== "object") throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_INVALID, {issues: ["Destination absente."]})
    if (typeof input.name !== "string" || !NAME_PATTERN.test(input.name)) issues.push("name doit être un identifiant non vide.")
    if (!["webhook", "mock", "custom"].includes(input.type)) issues.push("type doit valoir webhook, mock ou custom.")
    const mapping = input.fieldMapping ?? {id: "id"}
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) issues.push("fieldMapping doit être un objet.")
    else for (const [source, target] of Object.entries(mapping)) {
      if (typeof source !== "string" || !source) issues.push("fieldMapping contient une source vide.")
      if (typeof target !== "string" || !target) issues.push("fieldMapping contient une cible vide.")
    }
    if (input.config !== undefined && (!input.config || typeof input.config !== "object" || Array.isArray(input.config))) {
      issues.push("config doit être un objet.")
    }
    if (input.piiAllowed !== undefined && (!Array.isArray(input.piiAllowed) || input.piiAllowed.some(field => typeof field !== "string"))) {
      issues.push("piiAllowed doit être un tableau de chaînes.")
    }
    if (issues.length) throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_INVALID, {issues})
    const scope = this.kernel.scopeOf(ctx)
    const enabled = input.enabled ?? true
    const destination = await this.kernel.adapter.destinations.create({
      name: input.name,
      type: input.type,
      config: input.config ?? {},
      fieldMapping: mapping,
      consentPurpose: input.consentPurpose ?? this.kernel.config.privacy.defaultPurpose,
      legalBasis: input.legalBasis ?? "consent",
      piiAllowed: input.piiAllowed ?? [],
      enabled,
      status: enabled ? "active" : "disabled",
      failures: 0,
      deliveries: 0,
      lastDeliveryAt: null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    await this.kernel.recordAudit("destination", destination.id, "destination.create", "allowed", ctx, {
      name: destination.name,
      type: destination.type,
      consentPurpose: destination.consentPurpose,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsDestinationCreated, {
      eventId: crypto.randomUUID(),
      destinationId: destination.id,
      name: destination.name,
      type: destination.type,
      consentPurpose: destination.consentPurpose,
    }, ctx)
    return destination
  }

  async listDestinations(ctx: AnalyticsOperationContext = {}): Promise<DestinationRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const destinations = await this.kernel.adapter.destinations.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return destinations.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.name.localeCompare(right.name))
  }

  async getDestination(id: string, ctx: AnalyticsOperationContext = {}): Promise<DestinationRecord> {
    const scope = this.kernel.scopeOf(ctx)
    const destination = await this.kernel.adapter.destinations.findById(id)
    if (!destination || (destination.tenantId ?? null) !== scope.tenantId || (destination.organizationId ?? null) !== scope.organizationId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_NOT_FOUND, {destinationId: id})
    }
    return destination
  }

  async disableDestination(id: string, ctx: AnalyticsOperationContext = {}): Promise<DestinationRecord> {
    this.assertEnabled()
    const destination = await this.getDestination(id, ctx)
    const updated = await this.kernel.adapter.destinations.update(destination.id, {
      enabled: false,
      status: "disabled",
    }) ?? destination
    await this.kernel.recordAudit("destination", destination.id, "destination.disable", "allowed", ctx)
    return updated
  }

  async listDeliveries(ctx: AnalyticsOperationContext = {}, filter: {destinationId?: string; kind?: DeliveryLogRecord["kind"]; status?: DeliveryLogRecord["status"]} = {}): Promise<DeliveryLogRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const logs = await this.kernel.adapter.deliveries.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return logs
      .filter(log => !filter.destinationId || log.destinationId === filter.destinationId)
      .filter(log => !filter.kind || log.kind === filter.kind)
      .filter(log => !filter.status || log.status === filter.status)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  private assertMappingAllowed(destination: DestinationRecord, mapping: Record<string, string>, builtInSources: string[] = []): void {
    const piiFields = this.kernel.config.privacy.piiFields
    const allowed = new Set(destination.piiAllowed.map(field => piiBaseKey(field)))
    const builtIns = new Set(builtInSources)
    for (const [source, target] of Object.entries(mapping)) {
      const piiSource = !builtIns.has(source) && isPiiKey(source, piiFields)
      const piiTarget = isPiiKey(target, piiFields)
      if (!piiSource && !piiTarget) continue
      const sourceBase = piiBaseKey(source)
      const targetBase = piiBaseKey(target)
      if ((piiSource && !allowed.has(sourceBase)) || (piiTarget && !allowed.has(targetBase))) {
        throw new AnalyticsError(ANALYTICS_ERRORS.PII_BLOCKED, {
          destinationId: destination.id,
          field: piiSource ? sourceBase : targetBase,
          source,
          target,
          piiAllowed: destination.piiAllowed,
          hint: "Ajoutez explicitement le champ PII à destination.piiAllowed ou retirez-le du mapping.",
        })
      }
    }
  }

  private resolveProfileSource(identity: IdentityRecord, source: string): unknown {
    if (source === "$subjectId" || source === "id" || source === "identity.id") return identity.id
    const normalized = source.replace(/^(identity|profile)\./, "")
    if (normalized === "id") return identity.id
    if (normalized === "userId") return identity.userId
    if (normalized === "anonymousId") return identity.anonymousId
    if (identity.profile && normalized in identity.profile) return identity.profile[normalized]
    if (identity.properties && normalized in identity.properties) return identity.properties[normalized]
    return (identity as any)[normalized]
  }

  private mapProfileRecord(identity: IdentityRecord, destination: DestinationRecord): Record<string, unknown> {
    const output: Record<string, unknown> = {}
    for (const [source, target] of Object.entries(destination.fieldMapping)) {
      const value = this.resolveProfileSource(identity, source)
      if (value === undefined) continue
      output[target] = value
    }
    return output
  }

  private resolveEventSource(event: EventRecord, source: string): unknown {
    if (source === "name" || source === "eventName" || source === "event.name") return event.name
    if (source === "eventId" || source === "event.eventId") return event.eventId
    if (source === "occurredAt" || source === "event.occurredAt") return event.occurredAt
    if (source === "identityId" || source === "event.identityId") return event.identityId
    if (source === "source" || source === "event.source") return event.source
    const property = source.replace(/^(properties|property)\./, "")
    return event.properties?.[property]
  }

  private mapEventRecord(event: EventRecord, destination: DestinationRecord, properties: Record<string, unknown>): Record<string, unknown> {
    const output: Record<string, unknown> = {}
    for (const [source, target] of Object.entries(destination.fieldMapping)) {
      let value: unknown
      if (source.startsWith("properties.") || source.startsWith("property.")) {
        const property = source.replace(/^(properties|property)\./, "")
        value = properties[property]
      } else if (source in properties) {
        value = properties[source]
      } else {
        value = this.resolveEventSource(event, source)
      }
      if (value === undefined) continue
      output[target] = value
    }
    return output
  }

  private async deliverOnce(destination: DestinationRecord, records: unknown[], attempt: number, ctx: AnalyticsOperationContext): Promise<void> {
    const scope = this.kernel.scopeOf(ctx)
    if (this.kernel.hooks.destinations?.deliver) {
      await this.kernel.hooks.destinations.deliver({
        destination,
        records,
        attempt,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })
      return
    }
    const transport = this.transports.get(destination.id) ?? this.transports.get(destination.type)
    if (transport) {
      await transport({destination, records, attempt, tenantId: scope.tenantId, organizationId: scope.organizationId})
      return
    }
    if (destination.type === "mock") {
      const config = destination.config ?? {}
      if (config.alwaysFail || config.simulateFailure) {
        throw new Error(`Destination mock "${destination.name}" en échec simulé.`)
      }
      const failAttempts = typeof config.failAttempts === "number" ? config.failAttempts : 0
      if (attempt <= failAttempts) {
        throw new Error(`Destination mock "${destination.name}" échec simulé tentative ${attempt}.`)
      }
      return
    }
    throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_UNAVAILABLE, {
      destinationId: destination.id,
      type: destination.type,
      hint: "Aucun transport réseau intégré : enregistrez un transport ou le hook destinations.deliver.",
    })
  }

  private async deliverWithRetries(
    destination: DestinationRecord,
    records: unknown[],
    ctx: AnalyticsOperationContext,
    meta: {kind: DeliveryLogRecord["kind"]; cohortId?: string | null; idempotencyKey?: string | null; subjectCount: number; eventCount: number},
  ): Promise<DeliveryLogRecord> {
    const scope = this.kernel.scopeOf(ctx)
    const maxAttempts = typeof destination.config?.maxAttempts === "number"
      ? Math.max(1, Math.min(20, Math.floor(destination.config.maxAttempts as number)))
      : this.kernel.config.destinations.maxAttempts
    const startedAt = this.kernel.now()
    let lastError: unknown = null
    let attempts = 0
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt
      try {
        await this.deliverOnce(destination, records, attempt, ctx)
        lastError = null
        break
      } catch (error) {
        lastError = error
      }
    }
    const delivered = lastError === null
    const nowIso = this.kernel.iso()
    this.kernel.metrics.recordDestination(destination.id, {
      success: delivered,
      attempts,
      latencyMs: this.kernel.now() - startedAt,
    })
    const log = await this.kernel.adapter.deliveries.create({
      destinationId: destination.id,
      kind: meta.kind,
      cohortId: meta.cohortId ?? null,
      eventCount: meta.eventCount,
      subjectCount: meta.subjectCount,
      status: delivered ? "delivered" : "failed",
      attempts,
      error: delivered ? null : (lastError instanceof Error ? lastError.message : String(lastError)),
      idempotencyKey: meta.idempotencyKey ?? null,
      payloadHash: checksumOf(records),
      deliveredAt: delivered ? nowIso : null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    if (delivered) {
      await this.kernel.adapter.destinations.update(destination.id, {
        deliveries: destination.deliveries + 1,
        lastDeliveryAt: nowIso,
        failures: destination.failures + Math.max(0, attempts - 1),
      })
      await this.kernel.recordAudit("destination", destination.id, `export.${meta.kind}.succeeded`, "allowed", ctx, {
        deliveryLogId: log.id,
        cohortId: meta.cohortId ?? null,
        eventCount: meta.eventCount,
        subjectCount: meta.subjectCount,
        attempts,
      })
      await this.kernel.publish(this.kernel.eventsModule.AnalyticsExportSucceeded, {
        eventId: crypto.randomUUID(),
        deliveryLogId: log.id,
        destinationId: destination.id,
        kind: meta.kind,
        cohortId: meta.cohortId ?? undefined,
        eventCount: meta.eventCount,
        subjectCount: meta.subjectCount,
        attempts,
        idempotent: false,
      }, ctx)
      return log
    }
    await this.kernel.adapter.destinations.update(destination.id, {
      failures: destination.failures + attempts,
    })
    await this.kernel.recordAudit("destination", destination.id, `export.${meta.kind}.failed`, "denied", ctx, {
      deliveryLogId: log.id,
      cohortId: meta.cohortId ?? null,
      attempts,
      error: log.error,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsExportFailed, {
      eventId: crypto.randomUUID(),
      deliveryLogId: log.id,
      destinationId: destination.id,
      kind: meta.kind,
      cohortId: meta.cohortId ?? undefined,
      attempts,
      code: ANALYTICS_ERRORS.EXPORT_FAILED.code,
      reason: log.error ?? "unknown",
    }, ctx)
    throw new AnalyticsError(ANALYTICS_ERRORS.EXPORT_FAILED, {
      deliveryLogId: log.id,
      destinationId: destination.id,
      attempts,
      error: log.error,
      deliveryLog: log,
    })
  }

  private async checkExportQuota(ctx: AnalyticsOperationContext): Promise<void> {
    const scope = this.kernel.scopeOf(ctx)
    const logs = await this.kernel.adapter.deliveries.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    if (logs.length >= this.kernel.config.quotas.maxExports) {
      throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxExports",
        limit: this.kernel.config.quotas.maxExports,
        current: logs.length,
      })
    }
  }

  private findDeliveredIdempotent(key: string | undefined, destinationId: string, kind: DeliveryLogRecord["kind"], cohortId: string | null, ctx: AnalyticsOperationContext): Promise<DeliveryLogRecord | null> {
    if (!key) return Promise.resolve(null)
    const scope = this.kernel.scopeOf(ctx)
    return this.kernel.adapter.deliveries.findOne({
      idempotencyKey: key,
      destinationId,
      kind,
      cohortId,
      status: "delivered",
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
  }

  async exportCohort(
    cohortId: string,
    destinationId: string,
    options: {idempotencyKey?: string} = {},
    ctx: AnalyticsOperationContext = {},
  ): Promise<ExportResult> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const destination = await this.getDestination(destinationId, ctx)
    if (!destination.enabled) {
      throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_DISABLED, {destinationId: destination.id})
    }
    if (!destination.legalBasis || !destination.consentPurpose) {
      throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_INVALID, {issues: ["consentPurpose et legalBasis sont requis pour exporter."]})
    }
    const existing = await this.findDeliveredIdempotent(options.idempotencyKey, destination.id, "cohort", cohortId, ctx)
    if (existing) {
      return {deliveryLog: existing, status: "delivered", idempotent: true, attempts: existing.attempts, recordCount: existing.subjectCount}
    }
    let cohort = await this.kernel.cohorts.getCohort(cohortId, ctx)
    if (!cohort.computedAt) {
      await this.kernel.cohorts.computeCohort(cohort.id, ctx)
      cohort = await this.kernel.cohorts.getCohort(cohort.id, ctx)
    }
    this.assertMappingAllowed(destination, destination.fieldMapping)
    const nowMs = this.kernel.now()
    const identities = await this.kernel.adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const identityMap = new Map(identities.map(identity => [identity.id, identity]))
    const records: unknown[] = []
    for (const subjectId of cohort.subjects) {
      const identity = identityMap.get(subjectId)
      if (!identity) continue
      if (!(await this.kernel.identity.isAuthorized(identity, destination.consentPurpose, nowMs, this.kernel.adapter, true))) continue
      records.push(this.mapProfileRecord(identity, destination))
    }
    if (records.length > this.kernel.config.cohorts.maxExportSize) {
      throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxExportSize",
        limit: this.kernel.config.cohorts.maxExportSize,
        current: records.length,
      })
    }
    if (!records.length && cohort.subjects.length > 0) {
      throw new AnalyticsError(ANALYTICS_ERRORS.CONSENT_REQUIRED, {
        destinationId: destination.id,
        purpose: destination.consentPurpose,
        hint: "Aucun sujet de la cohorte ne dispose d'un consentement valide pour cette destination.",
      })
    }
    await this.checkExportQuota(ctx)
    const log = await this.deliverWithRetries(destination, records, ctx, {
      kind: "cohort",
      cohortId: cohort.id,
      idempotencyKey: options.idempotencyKey ?? null,
      subjectCount: records.length,
      eventCount: cohort.subjects.length,
    })
    return {deliveryLog: log, status: "delivered", idempotent: false, attempts: log.attempts, recordCount: records.length}
  }

  async exportEvents(
    input: {
      destinationId: string
      names?: string[]
      from?: string
      to?: string
      identityId?: string
      idempotencyKey?: string
    },
    ctx: AnalyticsOperationContext = {},
  ): Promise<ExportResult> {
    this.assertEnabled()
    if (!input?.destinationId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["destinationId est requis."]})
    }
    const scope = this.kernel.scopeOf(ctx)
    const destination = await this.getDestination(input.destinationId, ctx)
    if (!destination.enabled) {
      throw new AnalyticsError(ANALYTICS_ERRORS.DESTINATION_DISABLED, {destinationId: destination.id})
    }
    const existing = await this.findDeliveredIdempotent(input.idempotencyKey, destination.id, "events", null, ctx)
    if (existing) {
      return {deliveryLog: existing, status: "delivered", idempotent: true, attempts: existing.attempts, recordCount: existing.eventCount}
    }
    this.assertMappingAllowed(destination, destination.fieldMapping, [
      "name", "eventName", "event.name", "eventId", "event.eventId", "occurredAt", "event.occurredAt",
      "identityId", "event.identityId", "source", "event.source",
    ])
    const fromMs = input.from !== undefined ? Date.parse(input.from) : Number.NEGATIVE_INFINITY
    const toMs = input.to !== undefined ? Date.parse(input.to) : Number.POSITIVE_INFINITY
    if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["from et to doivent être des dates ISO valides."]})
    }
    const names = input.names?.length ? new Set(input.names) : null
    const events = (await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    }))
      .filter(event => !names || names.has(event.name))
      .filter(event => !input.identityId || event.identityId === input.identityId)
      .filter(event => {
        const time = Date.parse(event.occurredAt)
        return time >= fromMs && time <= toMs
      })
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))
    const identities = await this.kernel.adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const identityMap = new Map(identities.map(identity => [identity.id, identity]))
    const nowMs = this.kernel.now()
    const records: unknown[] = []
    for (const event of events) {
      const identity = identityMap.get(event.identityId)
      let authorized = false
      if (identity) {
        authorized = await this.kernel.identity.isAuthorized(identity, destination.consentPurpose, nowMs, this.kernel.adapter, true)
      } else {
        const keys = [event.identityId, event.userId, event.anonymousId].filter((value): value is string => Boolean(value))
        const state = await this.kernel.identity.consentState(keys, destination.consentPurpose, nowMs, scope)
        authorized = state.status === "granted"
      }
      if (!authorized) continue
      const minimizedProperties = stripPii(event.properties, this.kernel.config.privacy.piiFields, destination.piiAllowed)
      records.push(this.mapEventRecord(event, destination, minimizedProperties))
    }
    if (!records.length && events.length > 0) {
      throw new AnalyticsError(ANALYTICS_ERRORS.CONSENT_REQUIRED, {
        destinationId: destination.id,
        purpose: destination.consentPurpose,
        hint: "Aucun événement ne dispose d'un consentement valide pour cette destination.",
      })
    }
    if (records.length > this.kernel.config.destinations.batchSize) {
      throw new AnalyticsError(ANALYTICS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "batchSize",
        limit: this.kernel.config.destinations.batchSize,
        current: records.length,
      })
    }
    await this.checkExportQuota(ctx)
    const log = await this.deliverWithRetries(destination, records, ctx, {
      kind: "events",
      cohortId: null,
      idempotencyKey: input.idempotencyKey ?? null,
      subjectCount: new Set(events.map(event => event.identityId)).size,
      eventCount: records.length,
    })
    return {deliveryLog: log, status: "delivered", idempotent: false, attempts: log.attempts, recordCount: records.length}
  }

  async retryFailedDeliveries(ctx: AnalyticsOperationContext = {}): Promise<{retried: number; delivered: number; failed: number}> {
    this.assertEnabled()
    const failed = await this.listDeliveries(ctx, {status: "failed"})
    let delivered = 0
    let failedAgain = 0
    for (const log of failed) {
      try {
        const destination = await this.getDestination(log.destinationId, ctx)
        if (!destination.enabled) continue
        // Retrying a failed delivery requires its original payload; reject
        // safely instead of inventing a payload.
        failedAgain += 1
      } catch (error) {
        if (!isAnalyticsError(error)) throw error
        failedAgain += 1
      }
    }
    return {retried: failed.length, delivered, failed: failedAgain}
  }
}
