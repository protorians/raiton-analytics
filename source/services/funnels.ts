import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AnalyticsOperationContext,
  CreateFunnelInput,
  EventRecord,
  FunnelComputeOptions,
  FunnelRecord,
  FunnelResult,
  FunnelStepStats,
} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {NAME_PATTERN, median} from "../utils.ts"

export class FunnelsService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("funnels")
  }

  private validate(input: CreateFunnelInput): void {
    const issues: string[] = []
    if (!input || typeof input !== "object") throw new AnalyticsError(ANALYTICS_ERRORS.FUNNEL_INVALID, {issues: ["Funnel absent."]})
    if (typeof input.name !== "string" || !NAME_PATTERN.test(input.name)) {
      issues.push("name doit être un identifiant non vide.")
    }
    if (!Array.isArray(input.steps) || input.steps.length === 0) {
      issues.push("steps doit contenir au moins une étape.")
    } else {
      if (input.steps.length > this.kernel.config.funnels.maxSteps) {
        issues.push(`steps ne peut pas dépasser ${this.kernel.config.funnels.maxSteps} étapes.`)
      }
      const seen = new Set<string>()
      for (const [index, step] of input.steps.entries()) {
        if (typeof step !== "string" || !NAME_PATTERN.test(step)) issues.push(`steps[${index}] est invalide.`)
        else if (seen.has(step)) issues.push(`steps[${index}] "${step}" est dupliqué.`)
        else seen.add(step)
      }
    }
    if (input.windowSeconds !== undefined && (!Number.isFinite(input.windowSeconds) || input.windowSeconds <= 0)) {
      issues.push("windowSeconds doit être un nombre positif.")
    }
    if (issues.length) throw new AnalyticsError(ANALYTICS_ERRORS.FUNNEL_INVALID, {issues})
  }

  async createFunnel(input: CreateFunnelInput, ctx: AnalyticsOperationContext = {}): Promise<FunnelRecord> {
    this.assertEnabled()
    this.validate(input)
    const scope = this.kernel.scopeOf(ctx)
    const funnel = await this.kernel.adapter.funnels.create({
      name: input.name,
      description: input.description ?? null,
      steps: [...input.steps],
      windowSeconds: input.windowSeconds ?? this.kernel.config.funnels.defaultWindowSeconds,
      segmentId: input.segmentId ?? null,
      lastComputedAt: null,
      size: null,
      conversionRate: null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    await this.kernel.recordAudit("funnel", funnel.id, "funnel.create", "allowed", ctx, {
      name: funnel.name,
      steps: funnel.steps,
      windowSeconds: funnel.windowSeconds,
    })
    return funnel
  }

  async listFunnels(ctx: AnalyticsOperationContext = {}): Promise<FunnelRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const funnels = await this.kernel.adapter.funnels.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return funnels.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.name.localeCompare(right.name))
  }

  async resolveFunnel(idOrName: string, ctx: AnalyticsOperationContext = {}): Promise<FunnelRecord> {
    const scope = this.kernel.scopeOf(ctx)
    const byId = await this.kernel.adapter.funnels.findById(idOrName)
    if (byId && (byId.tenantId ?? null) === scope.tenantId && (byId.organizationId ?? null) === scope.organizationId) return byId
    const byName = await this.kernel.adapter.funnels.findOne({
      name: idOrName,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    if (!byName) throw new AnalyticsError(ANALYTICS_ERRORS.FUNNEL_NOT_FOUND, {funnel: idOrName})
    return byName
  }

  async computeFunnel(idOrName: string, options: FunnelComputeOptions = {}, ctx: AnalyticsOperationContext = {}): Promise<FunnelResult> {
    this.assertEnabled()
    const funnel = await this.resolveFunnel(idOrName, ctx)
    const windowSeconds = options.windowSeconds ?? funnel.windowSeconds ?? this.kernel.config.funnels.defaultWindowSeconds
    if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
      throw new AnalyticsError(ANALYTICS_ERRORS.FUNNEL_INVALID, {issues: ["windowSeconds doit être un nombre positif."]})
    }
    const startMs = options.start !== undefined ? Date.parse(options.start) : null
    const endMs = options.end !== undefined ? Date.parse(options.end) : null
    if ((startMs !== null && Number.isNaN(startMs)) || (endMs !== null && Number.isNaN(endMs))) {
      throw new AnalyticsError(ANALYTICS_ERRORS.FUNNEL_INVALID, {issues: ["start et end doivent être des dates ISO valides."]})
    }
    const scope = this.kernel.scopeOf(ctx)
    const segmentId = options.segmentId ?? funnel.segmentId ?? null
    let allowedSubjects: Set<string> | null = null
    if (segmentId) {
      allowedSubjects = await this.kernel.cohorts.segmentMemberIds(segmentId, ctx)
    }
    const stepSet = new Set(funnel.steps)
    const rawEvents = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const deduped = new Set<string>()
    const events = rawEvents
      .filter(event => stepSet.has(event.name))
      .filter(event => {
        const time = Date.parse(event.occurredAt)
        if (startMs !== null && time < startMs) return false
        if (endMs !== null && time > endMs) return false
        if (allowedSubjects && !allowedSubjects.has(event.identityId)) return false
        return true
      })
      .sort((left, right) =>
        left.occurredAt.localeCompare(right.occurredAt)
        || left.receivedAt.localeCompare(right.receivedAt)
        || left.id.localeCompare(right.id),
      )
      .filter(event => {
        const key = `${event.identityId}:${event.eventId}`
        if (deduped.has(key)) return false
        deduped.add(key)
        return true
      })

    const byIdentity = new Map<string, EventRecord[]>()
    for (const event of events) {
      const list = byIdentity.get(event.identityId) ?? []
      list.push(event)
      byIdentity.set(event.identityId, list)
    }

    const stepCounts = funnel.steps.map(() => 0)
    const stepOffsets: number[][] = funnel.steps.map(() => [])
    const conversionTimes: number[] = []
    const windowMs = windowSeconds * 1000

    for (const subjectEvents of byIdentity.values()) {
      const reached: boolean[] = funnel.steps.map(() => false)
      const offsets: Array<number | null> = funnel.steps.map(() => null)
      let cursor = -1
      let currentTime = Number.NEGATIVE_INFINITY
      for (let stepIndex = 0; stepIndex < funnel.steps.length; stepIndex += 1) {
        const expected = funnel.steps[stepIndex]
        for (let index = cursor + 1; index < subjectEvents.length; index += 1) {
          const event = subjectEvents[index]
          const eventMs = Date.parse(event.occurredAt)
          if (stepIndex === 0) {
            if (event.name !== expected) continue
            reached[0] = true
            offsets[0] = 0
            cursor = index
            currentTime = eventMs
            break
          }
          const firstMs = Date.parse(subjectEvents[cursor].occurredAt)
          if (eventMs - firstMs > windowMs) break
          if (eventMs < currentTime) continue
          if (event.name !== expected) continue
          reached[stepIndex] = true
          offsets[stepIndex] = (eventMs - firstMs) / 1000
          cursor = index
          currentTime = eventMs
          break
        }
        if (!reached[stepIndex]) break
      }
      for (let stepIndex = 0; stepIndex < funnel.steps.length; stepIndex += 1) {
        if (!reached[stepIndex]) continue
        stepCounts[stepIndex] += 1
        const offset = offsets[stepIndex]
        if (offset !== null) stepOffsets[stepIndex].push(offset)
      }
      const lastIndex = funnel.steps.length - 1
      if (reached[lastIndex]) {
        const lastOffset = offsets[lastIndex]
        if (lastOffset !== null) conversionTimes.push(lastOffset)
      }
    }

    const entered = stepCounts[0] ?? 0
    const converted = stepCounts[stepCounts.length - 1] ?? 0
    const steps: FunnelStepStats[] = funnel.steps.map((eventName, index) => {
      const reached = stepCounts[index]
      const previous = index === 0 ? reached : (stepCounts[index - 1] ?? 0)
      const dropoff = index === 0 ? 0 : Math.max(0, previous - reached)
      const offsets = stepOffsets[index]
      return {
        step: index,
        event: eventName,
        reached,
        reachedRate: entered > 0 ? reached / entered : 0,
        dropoff,
        dropoffRate: index === 0 ? 0 : (previous > 0 ? dropoff / previous : 0),
        medianTimeFromStartSeconds: median(offsets),
        totalTimeFromStartSeconds: offsets.reduce((sum, value) => sum + value, 0),
      }
    })
    const totalConversionTimeSeconds = conversionTimes.reduce((sum, value) => sum + value, 0)
    const computedAt = this.kernel.iso()
    const conversionRate = entered > 0 ? converted / entered : 0
    await this.kernel.adapter.funnels.update(funnel.id, {
      lastComputedAt: computedAt,
      size: entered,
      conversionRate,
    })
    await this.kernel.recordAudit("funnel", funnel.id, "funnel.compute", "allowed", ctx, {
      entered,
      converted,
      conversionRate,
      windowSeconds,
      segmentId,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsFunnelComputed, {
      eventId: crypto.randomUUID(),
      funnelId: funnel.id,
      name: funnel.name,
      entered,
      converted,
      conversionRate,
      windowSeconds,
    }, ctx)
    return {
      funnelId: funnel.id,
      name: funnel.name,
      windowSeconds,
      segmentId,
      totalEvents: events.length,
      totalUsers: byIdentity.size,
      entered,
      converted,
      conversionRate,
      dropoff: Math.max(0, entered - converted),
      medianTimeToConvertSeconds: median(conversionTimes),
      averageTimeToConvertSeconds: converted > 0 ? totalConversionTimeSeconds / converted : null,
      totalConversionTimeSeconds,
      steps,
      computedAt,
    }
  }
}
