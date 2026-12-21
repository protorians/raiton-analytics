import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AnalyticsOperationContext,
  EventRecord,
  RetentionCohortStats,
  RetentionPeriod,
  RetentionQueryOptions,
  RetentionResult,
} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {periodLabel, periodLengthMs, periodStart} from "../utils.ts"

export class RetentionService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("retention")
  }

  async query(options: RetentionQueryOptions = {}, ctx: AnalyticsOperationContext = {}): Promise<RetentionResult> {
    this.assertEnabled()
    const period: RetentionPeriod = options.period ?? this.kernel.config.retention.period
    if (!["day", "week"].includes(period)) {
      throw new AnalyticsError(ANALYTICS_ERRORS.RETENTION_INVALID, {issues: ["period doit valoir day ou week."]})
    }
    const periods = options.periods ?? this.kernel.config.retention.periods
    if (!Number.isInteger(periods) || periods < 1 || periods > 365) {
      throw new AnalyticsError(ANALYTICS_ERRORS.RETENTION_INVALID, {issues: ["periods doit être un entier entre 1 et 365."]})
    }
    const endMs = options.end !== undefined ? Date.parse(options.end) : null
    if ((options.end !== undefined && Number.isNaN(endMs)) || (options.start !== undefined && Number.isNaN(Date.parse(options.start)))) {
      throw new AnalyticsError(ANALYTICS_ERRORS.RETENTION_INVALID, {issues: ["start et end doivent être des dates ISO valides."]})
    }
    const scope = this.kernel.scopeOf(ctx)
    let allowedSubjects: Set<string> | null = null
    if (options.segmentId) {
      allowedSubjects = await this.kernel.cohorts.segmentMemberIds(options.segmentId, ctx)
    }
    const rawEvents = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const deduped = new Set<string>()
    const events = rawEvents
      .filter(event => !allowedSubjects || allowedSubjects.has(event.identityId))
      .filter(event => endMs === null || Date.parse(event.occurredAt) <= endMs)
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))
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

    const length = periodLengthMs(period)
    const cohorts = new Map<number, {subjects: string[]; activity: Map<string, number[]>}>()
    for (const [identityId, subjectEvents] of byIdentity) {
      const times = subjectEvents.map(event => Date.parse(event.occurredAt)).filter(Number.isFinite).sort((a, b) => a - b)
      if (!times.length) continue
      const firstSeenBucket = periodStart(times[0], period)
      let cohort = cohorts.get(firstSeenBucket)
      if (!cohort) {
        cohort = {subjects: [], activity: new Map()}
        cohorts.set(firstSeenBucket, cohort)
      }
      cohort.subjects.push(identityId)
      cohort.activity.set(identityId, times)
    }

    const result: RetentionCohortStats[] = [...cohorts.entries()]
      .sort(([left], [right]) => left - right)
      .map(([bucketStart, cohort]) => {
        const size = cohort.subjects.length
        const values: number[] = []
        for (let offset = 0; offset < periods; offset += 1) {
          const periodStartMs = bucketStart + offset * length
          const periodEndMs = periodStartMs + length
          let retained = 0
          for (const subjectId of cohort.subjects) {
            const times = cohort.activity.get(subjectId) ?? []
            if (times.some(time => time >= periodStartMs && time < periodEndMs)) retained += 1
          }
          values.push(retained)
        }
        return {
          cohort: periodLabel(bucketStart),
          start: new Date(bucketStart).toISOString(),
          size,
          values,
          rates: values.map(value => size > 0 ? value / size : 0),
        }
      })

    return {
      period,
      periods,
      cohorts: result,
      totalSubjects: byIdentity.size,
      segmentId: options.segmentId ?? null,
      generatedAt: this.kernel.iso(),
    }
  }

  /** Remove events older than the retention cleanup window. */
  async cleanup(ctx: AnalyticsOperationContext = {}): Promise<{deleted: number; cutoff: string}> {
    this.assertEnabled()
    const cutoffMs = this.kernel.now() - this.kernel.config.retention.cleanupAfterDays * 86400_000
    const cutoff = new Date(cutoffMs).toISOString()
    const scope = this.kernel.scopeOf(ctx)
    const events = await this.kernel.adapter.events.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    let deleted = 0
    for (const event of events) {
      if (Date.parse(event.occurredAt) < cutoffMs) {
        await this.kernel.adapter.events.delete(event.id)
        deleted += 1
      }
    }
    if (deleted > 0) {
      await this.kernel.recordAudit("event", "*", "retention.cleanup", "allowed", ctx, {deleted, cutoff})
    }
    return {deleted, cutoff}
  }
}
