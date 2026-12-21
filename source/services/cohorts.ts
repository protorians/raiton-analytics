import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {ExportResult} from "./cdp.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {NAME_PATTERN, checksumOf, deepEqual, deterministicSelected, matchesSubset} from "../utils.ts"
import type {
  AnalyticsOperationContext,
  CohortComputation,
  CohortCriteria,
  CohortRecord,
  CreateCohortInput,
  CreateSegmentInput,
  EventRecord,
  IdentityRecord,
  SegmentPropertyOperator,
  SegmentRecord,
  SegmentRule,
} from "../types.ts"

const OPERATORS: SegmentPropertyOperator[] = ["eq", "neq", "contains", "gt", "lt", "gte", "lte"]

export class CohortsService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("cohorts")
  }

  private validateSegmentRules(rules: SegmentRule[]): string[] {
    const issues: string[] = []
    if (!Array.isArray(rules) || rules.length === 0) return ["rules doit contenir au moins une règle."]
    for (const [index, rule] of rules.entries()) {
      if (!rule || typeof rule !== "object") {
        issues.push(`rules[${index}] est invalide.`)
        continue
      }
      if (rule.type === "event") {
        if (typeof rule.event !== "string" || !NAME_PATTERN.test(rule.event)) issues.push(`rules[${index}].event est invalide.`)
        if (rule.minCount !== undefined && (!Number.isInteger(rule.minCount) || rule.minCount < 1)) {
          issues.push(`rules[${index}].minCount doit être un entier positif.`)
        }
        if (rule.withinDays !== undefined && (!Number.isFinite(rule.withinDays) || rule.withinDays <= 0)) {
          issues.push(`rules[${index}].withinDays doit être un nombre positif.`)
        }
      } else if (rule.type === "property") {
        if (typeof rule.property !== "string" || !rule.property) issues.push(`rules[${index}].property est requis.`)
        if (!OPERATORS.includes(rule.operator)) issues.push(`rules[${index}].operator est inconnu.`)
      } else if (rule.type === "consent") {
        if (!["granted", "withdrawn"].includes(rule.status)) issues.push(`rules[${index}].status doit valoir granted ou withdrawn.`)
      } else {
        issues.push(`rules[${index}].type est inconnu.`)
      }
    }
    return issues
  }

  async createSegment(input: CreateSegmentInput, ctx: AnalyticsOperationContext = {}): Promise<SegmentRecord> {
    this.assertEnabled()
    const issues: string[] = []
    if (!input || typeof input !== "object") throw new AnalyticsError(ANALYTICS_ERRORS.SEGMENT_INVALID, {issues: ["Segment absent."]})
    if (typeof input.name !== "string" || !NAME_PATTERN.test(input.name)) issues.push("name doit être un identifiant non vide.")
    issues.push(...this.validateSegmentRules(input.rules))
    if (issues.length) throw new AnalyticsError(ANALYTICS_ERRORS.SEGMENT_INVALID, {issues})
    const scope = this.kernel.scopeOf(ctx)
    const existing = await this.kernel.adapter.segments.findMany({
      name: input.name,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const latest = [...existing].sort((left, right) => right.version - left.version)[0] ?? null
    if (latest && checksumOf(latest.rules) === checksumOf(input.rules)) return latest
    const segment = await this.kernel.adapter.segments.create({
      name: input.name,
      description: input.description ?? null,
      rules: input.rules,
      version: (latest?.version ?? 0) + 1,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    await this.kernel.recordAudit("segment", segment.id, "segment.create", "allowed", ctx, {
      name: segment.name,
      version: segment.version,
      rules: segment.rules.length,
    })
    return segment
  }

  async listSegments(ctx: AnalyticsOperationContext = {}, filter: {name?: string} = {}): Promise<SegmentRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const segments = await this.kernel.adapter.segments.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return segments
      .filter(segment => !filter.name || segment.name === filter.name)
      .sort((left, right) => left.name.localeCompare(right.name) || right.version - left.version)
  }

  async resolveSegment(idOrName: string, ctx: AnalyticsOperationContext = {}): Promise<SegmentRecord> {
    const scope = this.kernel.scopeOf(ctx)
    const byId = await this.kernel.adapter.segments.findById(idOrName)
    if (byId && (byId.tenantId ?? null) === scope.tenantId && (byId.organizationId ?? null) === scope.organizationId) return byId
    const byName = await this.kernel.adapter.segments.findMany({
      name: idOrName,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const latest = [...byName].sort((left, right) => right.version - left.version)[0]
    if (!latest) throw new AnalyticsError(ANALYTICS_ERRORS.SEGMENT_NOT_FOUND, {segment: idOrName})
    return latest
  }

  private ruleSatisfied(
    rule: SegmentRule,
    identity: IdentityRecord,
    events: EventRecord[],
    nowMs: number,
    scope: ReturnType<AnalyticsKernel["scopeOf"]>,
    consents: Map<string, {status: "granted" | "withdrawn" | "missing"}>,
  ): boolean {
    if (rule.type === "event") {
      const cutoff = rule.withinDays !== undefined ? nowMs - rule.withinDays * 86400_000 : Number.NEGATIVE_INFINITY
      const count = events.filter(event =>
        event.name === rule.event
        && Date.parse(event.occurredAt) >= cutoff
        && matchesSubset(event.properties, rule.properties),
      ).length
      return count >= (rule.minCount ?? 1)
    }
    if (rule.type === "property") {
      const actual = identity.profile?.[rule.property] ?? identity.properties?.[rule.property] ?? (identity as any)[rule.property]
      switch (rule.operator) {
        case "eq": return deepEqual(actual, rule.value)
        case "neq": return !deepEqual(actual, rule.value)
        case "contains":
          if (typeof actual === "string" && typeof rule.value === "string") return actual.includes(rule.value)
          if (Array.isArray(actual)) return actual.some(item => deepEqual(item, rule.value))
          return false
        case "gt": return typeof actual === "number" && typeof rule.value === "number" && actual > rule.value
        case "lt": return typeof actual === "number" && typeof rule.value === "number" && actual < rule.value
        case "gte": return typeof actual === "number" && typeof rule.value === "number" && actual >= rule.value
        case "lte": return typeof actual === "number" && typeof rule.value === "number" && actual <= rule.value
      }
    }
    if (rule.type === "consent") {
      const purpose = rule.purpose ?? this.kernel.config.privacy.defaultPurpose
      const state = consents.get(`${identity.id}:${purpose}`) ?? {status: "missing" as const}
      if (rule.status === "withdrawn") return state.status === "withdrawn"
      return state.status === "granted"
    }
    return false
  }

  async segmentMemberIds(segmentIdOrName: string, ctx: AnalyticsOperationContext = {}): Promise<Set<string>> {
    this.assertEnabled()
    const segment = await this.resolveSegment(segmentIdOrName, ctx)
    const scope = this.kernel.scopeOf(ctx)
    const nowMs = this.kernel.now()
    const identities = (await this.kernel.adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })).filter(identity => !["deleted", "anonymized", "merged"].includes(identity.status))
    const events = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const eventsByIdentity = new Map<string, EventRecord[]>()
    const seen = new Set<string>()
    for (const event of events.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))) {
      const key = `${event.identityId}:${event.eventId}`
      if (seen.has(key)) continue
      seen.add(key)
      const list = eventsByIdentity.get(event.identityId) ?? []
      list.push(event)
      eventsByIdentity.set(event.identityId, list)
    }
    const consentCache = new Map<string, {status: "granted" | "withdrawn" | "missing"}>()
    const purpose = this.kernel.config.privacy.defaultPurpose
    for (const identity of identities) {
      const state = await this.kernel.identity.consentState(this.kernel.identity.identityKeys(identity), purpose, nowMs, scope)
      consentCache.set(`${identity.id}:${purpose}`, {status: state.status})
    }
    const members = new Set<string>()
    for (const identity of identities) {
      const authorized = await this.kernel.identity.isAuthorized(identity, purpose, nowMs)
      if (!authorized) continue
      const subjectEvents = eventsByIdentity.get(identity.id) ?? []
      if (!segment.rules.every(rule => this.ruleSatisfied(rule, identity, subjectEvents, nowMs, scope, consentCache))) continue
      members.add(identity.id)
    }
    return members
  }

  private validateCohort(input: CreateCohortInput): string[] {
    const issues: string[] = []
    if (!input || typeof input !== "object") return ["Cohorte absente."]
    if (typeof input.name !== "string" || !NAME_PATTERN.test(input.name)) issues.push("name doit être un identifiant non vide.")
    const criteria = input.criteria
    if (!criteria || typeof criteria !== "object") {
      issues.push("criteria est requis.")
    } else {
      if (criteria.events !== undefined) {
        if (!Array.isArray(criteria.events)) issues.push("criteria.events doit être un tableau.")
        else for (const [index, condition] of criteria.events.entries()) {
          if (!condition || typeof condition.name !== "string" || !NAME_PATTERN.test(condition.name)) {
            issues.push(`criteria.events[${index}].name est invalide.`)
          }
          if (condition.minCount !== undefined && (!Number.isInteger(condition.minCount) || condition.minCount < 1)) {
            issues.push(`criteria.events[${index}].minCount doit être un entier positif.`)
          }
        }
      }
      if (criteria.match !== undefined && !["all", "any"].includes(criteria.match)) issues.push("criteria.match doit valoir all ou any.")
      if (criteria.from !== undefined && Number.isNaN(Date.parse(criteria.from))) issues.push("criteria.from doit être une date ISO valide.")
      if (criteria.to !== undefined && Number.isNaN(Date.parse(criteria.to))) issues.push("criteria.to doit être une date ISO valide.")
      const hasEvents = Array.isArray(criteria.events) && criteria.events.length > 0
      const hasSegment = Boolean(input.segmentId ?? criteria.segmentId)
      if (!hasEvents && !hasSegment) issues.push("criteria exige au moins une condition event ou un segment.")
    }
    if (input.quota !== undefined && (!Number.isInteger(input.quota) || input.quota < 1)) issues.push("quota doit être un entier positif.")
    if (input.sampleRate !== undefined && (!Number.isFinite(input.sampleRate) || input.sampleRate <= 0 || input.sampleRate > 1)) {
      issues.push("sampleRate doit être entre 0 (exclu) et 1.")
    }
    return issues
  }

  async createCohort(input: CreateCohortInput, ctx: AnalyticsOperationContext = {}): Promise<CohortRecord> {
    this.assertEnabled()
    const issues = this.validateCohort(input)
    if (issues.length) throw new AnalyticsError(ANALYTICS_ERRORS.COHORT_INVALID, {issues})
    const scope = this.kernel.scopeOf(ctx)
    const segmentId = input.segmentId ?? input.criteria.segmentId ?? null
    const cohort = await this.kernel.adapter.cohorts.create({
      name: input.name,
      description: input.description ?? null,
      criteria: input.criteria,
      segmentId,
      quota: input.quota ?? this.kernel.config.cohorts.quota,
      sampleRate: input.sampleRate ?? this.kernel.config.cohorts.sampleRate,
      subjects: [],
      size: 0,
      eligibleSize: null,
      sampled: false,
      computedAt: null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    await this.kernel.recordAudit("cohort", cohort.id, "cohort.create", "allowed", ctx, {
      name: cohort.name,
      quota: cohort.quota,
      sampleRate: cohort.sampleRate,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsCohortCreated, {
      eventId: crypto.randomUUID(),
      cohortId: cohort.id,
      name: cohort.name,
      quota: cohort.quota,
      sampleRate: cohort.sampleRate,
    }, ctx)
    return cohort
  }

  async listCohorts(ctx: AnalyticsOperationContext = {}): Promise<CohortRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const cohorts = await this.kernel.adapter.cohorts.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return cohorts.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.name.localeCompare(right.name))
  }

  async getCohort(idOrName: string, ctx: AnalyticsOperationContext = {}): Promise<CohortRecord> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const byId = await this.kernel.adapter.cohorts.findById(idOrName)
    if (byId && (byId.tenantId ?? null) === scope.tenantId && (byId.organizationId ?? null) === scope.organizationId) return byId
    const byName = await this.kernel.adapter.cohorts.findOne({
      name: idOrName,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    if (!byName) throw new AnalyticsError(ANALYTICS_ERRORS.COHORT_NOT_FOUND, {cohort: idOrName})
    return byName
  }

  private matchesCohortCriteria(
    criteria: CohortCriteria,
    events: EventRecord[],
  ): boolean {
    const conditions = criteria.events ?? []
    if (!conditions.length) return true
    const fromMs = criteria.from !== undefined ? Date.parse(criteria.from) : Number.NEGATIVE_INFINITY
    const toMs = criteria.to !== undefined ? Date.parse(criteria.to) : Number.POSITIVE_INFINITY
    const inRange = events.filter(event => {
      const time = Date.parse(event.occurredAt)
      return time >= fromMs && time <= toMs
    })
    const evaluate = (condition: NonNullable<CohortCriteria["events"]>[number]) =>
      inRange.filter(event => event.name === condition.name && matchesSubset(event.properties, condition.properties)).length >= (condition.minCount ?? 1)
    return (criteria.match ?? "all") === "any" ? conditions.some(evaluate) : conditions.every(evaluate)
  }

  async computeCohort(idOrName: string, ctx: AnalyticsOperationContext = {}): Promise<CohortComputation> {
    this.assertEnabled()
    const cohort = await this.getCohort(idOrName, ctx)
    const scope = this.kernel.scopeOf(ctx)
    const nowMs = this.kernel.now()
    const purpose = this.kernel.config.privacy.defaultPurpose
    const requireConsent = this.kernel.config.capabilities.includes("privacy")
    const segmentId = cohort.segmentId ?? cohort.criteria.segmentId ?? null
    const segmentMembers = segmentId ? await this.segmentMemberIds(segmentId, ctx) : null
    const identities = (await this.kernel.adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })).filter(identity => !["deleted", "anonymized", "merged"].includes(identity.status))
    const events = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const eventsByIdentity = new Map<string, EventRecord[]>()
    const seen = new Set<string>()
    for (const event of events.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))) {
      const key = `${event.identityId}:${event.eventId}`
      if (seen.has(key)) continue
      seen.add(key)
      const list = eventsByIdentity.get(event.identityId) ?? []
      list.push(event)
      eventsByIdentity.set(event.identityId, list)
    }
    const eligible: string[] = []
    for (const identity of identities) {
      if (segmentMembers && !segmentMembers.has(identity.id)) continue
      if (!(await this.kernel.identity.isAuthorized(identity, purpose, nowMs, this.kernel.adapter, requireConsent))) continue
      if (!this.matchesCohortCriteria(cohort.criteria, eventsByIdentity.get(identity.id) ?? [])) continue
      eligible.push(identity.id)
    }
    eligible.sort()
    const totalEligible = eligible.length
    const sampledIds = eligible.filter(id => deterministicSelected(`${cohort.id}:${id}`, cohort.sampleRate))
    const quota = Math.min(cohort.quota, this.kernel.config.cohorts.quota)
    const subjects = sampledIds.slice(0, quota)
    const sampled = cohort.sampleRate < 1 || subjects.length < totalEligible
    const computedAt = this.kernel.iso()
    const updated = await this.kernel.adapter.cohorts.update(cohort.id, {
      subjects,
      size: subjects.length,
      eligibleSize: totalEligible,
      sampled,
      computedAt,
    }) ?? cohort
    await this.kernel.recordAudit("cohort", cohort.id, "cohort.compute", "allowed", ctx, {
      size: subjects.length,
      totalEligible,
      sampled,
      sampleRate: cohort.sampleRate,
      quota,
    })
    return {
      cohortId: cohort.id,
      name: cohort.name,
      size: updated.size,
      totalEligible,
      sampled,
      sampleRate: cohort.sampleRate,
      quota,
      subjects,
      computedAt,
    }
  }

  async exportCohort(
    cohortId: string,
    destinationId: string,
    options: {idempotencyKey?: string} = {},
    ctx: AnalyticsOperationContext = {},
  ): Promise<ExportResult> {
    this.assertEnabled()
    return this.kernel.cdp.exportCohort(cohortId, destinationId, options, ctx)
  }
}
