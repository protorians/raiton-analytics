import "reflect-metadata"
import {MemoryAnalyticsAdapter} from "../source/adapters/memory.ts"
import {createAnalyticsKernel, AnalyticsKernel, AnalyticsRuntime} from "../source/kernel.ts"
import type {
  AnalyticsHooks,
  AnalyticsModuleConfigInput,
  AnalyticsOperationContext,
  EventPropertyDefinition,
} from "../source/types.ts"

process.env.ANALYTICS_SIGNING_KEY = "test-analytics-signing-key"
process.env.ANALYTICS_ENCRYPTION_KEY = "test-analytics-encryption-key"

export const ALL_CAPABILITIES = [
  "foundation",
  "ingestion",
  "identity",
  "funnels",
  "retention",
  "cohorts",
  "cdp",
  "privacy",
] as const

export interface TestClock {
  value: number
  now: () => number
  advance: (seconds: number) => void
}

export function createClock(start = Date.parse("2026-01-01T00:00:00.000Z")): TestClock {
  const clock: TestClock = {
    value: start,
    now: () => clock.value,
    advance: (seconds: number) => {
      clock.value += seconds * 1000
    },
  }
  return clock
}

export function context(overrides: AnalyticsOperationContext = {}): AnalyticsOperationContext {
  return {
    actorId: "actor-1",
    tenantId: null,
    organizationId: null,
    correlationId: "corr-1",
    ...overrides,
  }
}

export function setupKernel(options: {
  config?: AnalyticsModuleConfigInput
  adapter?: MemoryAnalyticsAdapter
  clock?: TestClock
  hooks?: AnalyticsHooks
} = {}): {kernel: AnalyticsKernel; adapter: MemoryAnalyticsAdapter; clock: TestClock} {
  AnalyticsRuntime.reset()
  const adapter = options.adapter ?? new MemoryAnalyticsAdapter()
  const clock = options.clock ?? createClock()
  const kernel = createAnalyticsKernel({
    capabilities: [...ALL_CAPABILITIES],
    ...options.config,
  }, {
    adapter,
    now: clock.now,
    validateSecrets: false,
    hooks: options.hooks,
  })
  AnalyticsRuntime.use(kernel)
  return {kernel, adapter, clock}
}

export async function grantConsent(
  kernel: AnalyticsKernel,
  subjectId: string,
  purpose = "analytics",
  ctx: AnalyticsOperationContext = context(),
): Promise<void> {
  await kernel.identity.recordConsent({subjectId, purpose, proof: "test-proof", source: "test"}, ctx)
}

export function schema(
  name: string,
  properties: Record<string, EventPropertyDefinition> = {},
  required: string[] = [],
  version = 1,
) {
  return {name, version, properties, required}
}
