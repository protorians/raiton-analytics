import "reflect-metadata"
import {Every, Hookable, Scheduler} from "raiton/framework"
import {Process, Processor, QUEUE_PROCESSOR_METADATA} from "raiton/queues"
import type {ProcessorMetadataInterface} from "raiton/types"
import {AnalyticsRuntime} from "./kernel.ts"
import type {AnalyticsModuleConfig, CapabilityId} from "./types.ts"

export interface AnalyticsJobDescriptor {
  name: string
  queue: string
  capability: CapabilityId
  schedule: string | null
  dedupeKey: string
  retry: {maxAttempts: number; backoffMs: number}
  dlq: string
  enabled: boolean
}

export const ANALYTICS_JOB_DESCRIPTORS: AnalyticsJobDescriptor[] = []
// Populated below from the canonical descriptor table.

const DESCRIPTORS: Array<Omit<AnalyticsJobDescriptor, "enabled" | "retry"> & {retry?: Partial<AnalyticsJobDescriptor["retry"]>}> = [
  {
    name: "analytics.batch.ingest",
    queue: "analytics-batch",
    capability: "ingestion",
    schedule: null,
    dedupeKey: "analytics:batch:${eventId}",
    dlq: "analytics-batch-dlq",
  },
  {
    name: "analytics.funnel.precompute",
    queue: "analytics-maintenance",
    capability: "funnels",
    schedule: "5m",
    dedupeKey: "analytics:funnel:${funnelId}",
    dlq: "analytics-maintenance-dlq",
  },
  {
    name: "analytics.retention.cleanup",
    queue: "analytics-maintenance",
    capability: "retention",
    schedule: "1h",
    dedupeKey: "analytics:retention:${tenantId}",
    dlq: "analytics-maintenance-dlq",
  },
  {
    name: "analytics.cohort.precompute",
    queue: "analytics-maintenance",
    capability: "cohorts",
    schedule: "15m",
    dedupeKey: "analytics:cohort:${cohortId}",
    dlq: "analytics-maintenance-dlq",
  },
  {
    name: "analytics.cdp.export.retry",
    queue: "analytics-exports",
    capability: "cdp",
    schedule: "1m",
    dedupeKey: "analytics:export:${deliveryLogId}",
    dlq: "analytics-exports-dlq",
  },
  {
    name: "analytics.privacy.deletion",
    queue: "analytics-privacy",
    capability: "privacy",
    schedule: null,
    dedupeKey: "analytics:privacy:${subjectId}",
    dlq: "analytics-privacy-dlq",
  },
]

function resolvedDescriptor(
  descriptor: typeof DESCRIPTORS[number],
  maxAttempts = 3,
  backoffMs = 100,
): AnalyticsJobDescriptor {
  return {
    name: descriptor.name,
    queue: descriptor.queue,
    capability: descriptor.capability,
    schedule: descriptor.schedule,
    dedupeKey: descriptor.dedupeKey,
    retry: {maxAttempts, backoffMs, ...(descriptor.retry ?? {})},
    dlq: descriptor.dlq,
    enabled: true,
  }
}

for (const descriptor of DESCRIPTORS) ANALYTICS_JOB_DESCRIPTORS.push(resolvedDescriptor(descriptor))

/** Descriptors filtered by active capability, with dedupe, retry and DLQ policy. */
export function planAnalyticsJobs(config: Pick<AnalyticsModuleConfig, "capabilities" | "destinations">): AnalyticsJobDescriptor[] {
  const active = new Set<CapabilityId>(config.capabilities)
  return DESCRIPTORS
    .filter(descriptor => active.has(descriptor.capability))
    .map(descriptor => descriptor.capability === "cdp"
      ? resolvedDescriptor(descriptor, config.destinations.maxAttempts, config.destinations.backoffMs)
      : resolvedDescriptor(descriptor))
}

function ProcessCompat(name: string) {
  return (target: any, propertyKey: string): void => {
    const construct = target.constructor
    let metadata = Reflect.getMetadata(QUEUE_PROCESSOR_METADATA, construct) as ProcessorMetadataInterface | undefined
    if (!metadata) {
      metadata = {name: construct.name, queue: "default", processes: [], events: []}
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, construct)
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, target)
    }
    metadata.processes.push({name, propertyKey, options: {}})
  }
}

@Hookable()
@Scheduler({name: "raiton-analytics-maintenance"})
export class AnalyticsMaintenanceScheduler {
  @Every("1m", {name: "analytics:export-retries"})
  async retryExports(): Promise<void> {
    const kernel = AnalyticsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("cdp")) return
    await kernel.cdp.retryFailedDeliveries({})
  }

  @Every("1h", {name: "analytics:retention-cleanup"})
  async cleanupRetention(): Promise<void> {
    const kernel = AnalyticsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("retention")) return
    await kernel.retention.cleanup({})
  }
}

@Hookable()
@Processor("analytics-batch", {concurrency: 5, timeoutMs: 30_000})
export class AnalyticsBatchProcessor {
  @ProcessCompat("batch-ingest")
  async ingest(job: any): Promise<void> {
    const kernel = AnalyticsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("ingestion")) return
    const events = Array.isArray(job?.data?.events) ? job.data.events : []
    await kernel.ingestion.ingestBatch(events, {
      actorId: job?.data?.actorId ?? "queue",
      tenantId: job?.data?.tenantId ?? null,
      organizationId: job?.data?.organizationId ?? null,
      correlationId: job?.data?.correlationId ?? null,
    })
  }
}

@Hookable()
@Processor("analytics-exports", {concurrency: 3, timeoutMs: 30_000})
export class AnalyticsExportProcessor {
  @ProcessCompat("export-retry")
  async retry(job: any): Promise<void> {
    const kernel = AnalyticsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("cdp")) return
    await kernel.cdp.retryFailedDeliveries({
      actorId: job?.data?.actorId ?? "queue",
      tenantId: job?.data?.tenantId ?? null,
      organizationId: job?.data?.organizationId ?? null,
      correlationId: job?.data?.correlationId ?? null,
    })
  }
}

@Hookable()
@Processor("analytics-privacy", {concurrency: 1, timeoutMs: 60_000})
export class AnalyticsPrivacyProcessor {
  @ProcessCompat("privacy-delete")
  async remove(job: any): Promise<void> {
    const kernel = AnalyticsRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("privacy")) return
    const ctx = {
      actorId: job?.data?.actorId ?? "queue",
      tenantId: job?.data?.tenantId ?? null,
      organizationId: job?.data?.organizationId ?? null,
      correlationId: job?.data?.correlationId ?? null,
    }
    if (job?.data?.action === "anonymize") await kernel.privacy.anonymizeSubject(job.data.subjectId, ctx)
    else await kernel.privacy.deleteSubject(job.data.subjectId, ctx)
  }
}

export const ANALYTICS_QUEUE_NAMES = ["analytics-batch", "analytics-exports", "analytics-privacy", "analytics-maintenance"] as const
export type AnalyticsProcessDecorator = ReturnType<typeof Process>
