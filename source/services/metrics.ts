export interface EventMetricSnapshot {
  ingested: number
  duplicates: number
  rejected: number
  totalLatencyMs: number
  lastLatencyMs: number
  rejectionsByCode: Record<string, number>
}

export interface DestinationMetricSnapshot {
  deliveries: number
  successes: number
  failures: number
  retries: number
  totalLatencyMs: number
}

/**
 * In-process metrics registry. Volume, rejections and latency are tracked per
 * event name and per destination without any external dependency.
 */
export class AnalyticsMetrics {
  private readonly eventMetrics = new Map<string, EventMetricSnapshot>()
  private readonly destinationMetrics = new Map<string, DestinationMetricSnapshot>()

  private eventMetric(name: string): EventMetricSnapshot {
    let metric = this.eventMetrics.get(name)
    if (!metric) {
      metric = {ingested: 0, duplicates: 0, rejected: 0, totalLatencyMs: 0, lastLatencyMs: 0, rejectionsByCode: {}}
      this.eventMetrics.set(name, metric)
    }
    return metric
  }

  private destinationMetric(id: string): DestinationMetricSnapshot {
    let metric = this.destinationMetrics.get(id)
    if (!metric) {
      metric = {deliveries: 0, successes: 0, failures: 0, retries: 0, totalLatencyMs: 0}
      this.destinationMetrics.set(id, metric)
    }
    return metric
  }

  recordIngest(name: string, outcome: {
    duplicate?: boolean
    rejected?: boolean
    code?: string
    latencyMs?: number
  } = {}): void {
    const metric = this.eventMetric(name || "unknown")
    const latency = Math.max(0, outcome.latencyMs ?? 0)
    if (outcome.rejected) {
      metric.rejected += 1
      if (outcome.code) metric.rejectionsByCode[outcome.code] = (metric.rejectionsByCode[outcome.code] ?? 0) + 1
    } else if (outcome.duplicate) {
      metric.duplicates += 1
    } else {
      metric.ingested += 1
    }
    metric.totalLatencyMs += latency
    metric.lastLatencyMs = latency
  }

  recordDestination(destinationId: string, outcome: {
    success?: boolean
    attempts?: number
    latencyMs?: number
  } = {}): void {
    const metric = this.destinationMetric(destinationId)
    metric.deliveries += 1
    metric.totalLatencyMs += Math.max(0, outcome.latencyMs ?? 0)
    if (outcome.success) metric.successes += 1
    else metric.failures += 1
    const attempts = outcome.attempts ?? 1
    if (attempts > 1) metric.retries += attempts - 1
  }

  snapshot(): {
    events: Record<string, EventMetricSnapshot>
    destinations: Record<string, DestinationMetricSnapshot>
    totals: {ingested: number; duplicates: number; rejected: number}
  } {
    const events = Object.fromEntries([...this.eventMetrics.entries()].map(([key, value]) => [key, structuredClone(value)]))
    const destinations = Object.fromEntries([...this.destinationMetrics.entries()].map(([key, value]) => [key, structuredClone(value)]))
    const totals = {ingested: 0, duplicates: 0, rejected: 0}
    for (const metric of this.eventMetrics.values()) {
      totals.ingested += metric.ingested
      totals.duplicates += metric.duplicates
      totals.rejected += metric.rejected
    }
    return {events, destinations, totals}
  }
}
