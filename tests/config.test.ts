import "reflect-metadata"
import {beforeEach, describe, expect, it} from "bun:test"
import {PluginScope, RaitonConfig} from "raiton/core"
import {
  DEFAULT_ANALYTICS_CONFIG,
  capabilityCode,
  normalizeCapability,
  resolveAnalyticsConfig,
  resolveCapabilities,
  validateAnalyticsSecrets,
  validateCapabilityComposition,
  writeModuleConfig,
  loadModuleConfig,
} from "../source/config.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../source/errors.ts"
import {MemoryAnalyticsAdapter, validateAnalyticsAdapter} from "../source/adapters/memory.ts"
import {createAnalyticsKernel, setAnalyticsAdapter, AnalyticsRuntime} from "../source/kernel.ts"
import {AnalyticsPlugin, analyticsHealth} from "../source/plugin.ts"
import {ALL_CAPABILITIES, setupKernel, context} from "./helpers.ts"

function expectAnalyticsError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AnalyticsError)
    expect((error as AnalyticsError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

beforeEach(() => {
  AnalyticsRuntime.reset()
  setAnalyticsAdapter(null)
  RaitonConfig.reset()
})

describe("configuration and capabilities", () => {
  it("exposes safe defaults for schemas, policies, PII and quotas", () => {
    expect(DEFAULT_ANALYTICS_CONFIG.capabilities).toEqual(["foundation", "ingestion"])
    expect(DEFAULT_ANALYTICS_CONFIG.eventSchemas.length).toBeGreaterThan(0)
    expect(DEFAULT_ANALYTICS_CONFIG.ingestion.clockSkewPolicy).toBe("reject")
    expect(DEFAULT_ANALYTICS_CONFIG.ingestion.timestampToleranceSeconds).toBe(300)
    expect(DEFAULT_ANALYTICS_CONFIG.ingestion.dedupeWindowSeconds).toBeGreaterThan(0)
    expect(DEFAULT_ANALYTICS_CONFIG.privacy.piiFields).toContain("email")
    expect(DEFAULT_ANALYTICS_CONFIG.privacy.consentPolicy).toBe("reject")
    expect(DEFAULT_ANALYTICS_CONFIG.destinations.maxAttempts).toBe(3)
  })

  it("normalizes canonical names, numeric codes, 3-digit codes and aliases", () => {
    expect(resolveCapabilities(["ingestion"])).toEqual(["foundation", "ingestion"])
    expect(resolveCapabilities("002,003,004")).toEqual(["foundation", "ingestion", "identity", "funnels"])
    expect(resolveCapabilities(["ingest", "profile", "funnel", "retention", "segments", "destinations", "gdpr"])).toEqual([...ALL_CAPABILITIES])
    expect(normalizeCapability("  Privacy_First ")).toBe("privacy")
    expect(capabilityCode("tracking")).toBe("002")
    expect(resolveCapabilities(["2"])).toEqual(["foundation", "ingestion"])
  })

  it("refuses unknown capabilities and missing dependencies (fail-closed)", () => {
    expectAnalyticsError(() => resolveCapabilities(["unknown"]), ANALYTICS_ERRORS.CAPABILITY_UNKNOWN.code)
    expectAnalyticsError(() => resolveCapabilities(["identity"]), ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectAnalyticsError(() => resolveCapabilities(["funnels"]), ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectAnalyticsError(() => resolveCapabilities(["retention"]), ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectAnalyticsError(() => resolveCapabilities(["cohorts", "retention"]), ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectAnalyticsError(() => resolveCapabilities(["cdp", "cohorts"]), ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expect(resolveCapabilities(["privacy", "ingestion"])).toEqual(["foundation", "ingestion", "privacy"])
  })

  it("validates bounds, schemas and composition", () => {
    expectAnalyticsError(
      () => resolveAnalyticsConfig({ingestion: {batchSize: 0}}),
      ANALYTICS_ERRORS.CONFIG_INVALID.code,
    )
    expectAnalyticsError(
      () => resolveAnalyticsConfig({ingestion: {clockSkewPolicy: "nope" as any}}),
      ANALYTICS_ERRORS.CONFIG_INVALID.code,
    )
    expectAnalyticsError(
      () => resolveAnalyticsConfig({cohorts: {sampleRate: 0}}),
      ANALYTICS_ERRORS.CONFIG_INVALID.code,
    )
    expectAnalyticsError(
      () => resolveAnalyticsConfig({eventSchemas: [{name: "bad name!", properties: {}}]}),
      ANALYTICS_ERRORS.CONFIG_INVALID.code,
    )
    expectAnalyticsError(
      () => resolveAnalyticsConfig({eventSchemas: [{name: "x", properties: {a: {type: "nope" as any}}, required: ["missing"]}]}),
      ANALYTICS_ERRORS.CONFIG_INVALID.code,
    )
    expect(() => validateCapabilityComposition(resolveAnalyticsConfig({capabilities: ["ingestion"]}))).not.toThrow()
    expectAnalyticsError(
      () => validateCapabilityComposition({...DEFAULT_ANALYTICS_CONFIG, capabilities: ["foundation", "funnels"]}),
      ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY.code,
    )
  })

  it("fails closed when required secrets are missing", () => {
    const config = resolveAnalyticsConfig({})
    expectAnalyticsError(
      () => validateAnalyticsSecrets(config, {}),
      ANALYTICS_ERRORS.SECRET_MISSING.code,
    )
    expect(() => validateAnalyticsSecrets(config, {
      ANALYTICS_SIGNING_KEY: "a",
      ANALYTICS_ENCRYPTION_KEY: "b",
    })).not.toThrow()
  })

  it("refuses incomplete adapters and names missing operations", () => {
    expect(() => validateAnalyticsAdapter(new MemoryAnalyticsAdapter())).not.toThrow()
    try {
      validateAnalyticsAdapter({name: "broken", version: "1", capabilities: [], transaction: async () => undefined})
      throw new Error("expected failure")
    } catch (error) {
      expect((error as AnalyticsError).code).toBe(ANALYTICS_ERRORS.ADAPTER_INCOMPLETE.code)
      expect((error as AnalyticsError).details?.missing).toContain("events.findById")
      expect((error as AnalyticsError).details?.missing).toContain("consents.clear")
    }
    expectAnalyticsError(() => validateAnalyticsAdapter(null), ANALYTICS_ERRORS.ADAPTER_MISSING.code)
  })

  it("rejects adapters that do not support active capabilities", () => {
    const adapter = new MemoryAnalyticsAdapter()
    ;(adapter as any).capabilities = ["foundation", "ingestion"]
    expectAnalyticsError(
      () => createAnalyticsKernel({capabilities: ["ingestion", "identity"]}, {adapter, validateSecrets: false}),
      ANALYTICS_ERRORS.ADAPTER_INCOMPLETE.code,
    )
  })

  it("does not mount disabled capabilities", async () => {
    const {kernel} = setupKernel({config: {capabilities: ["ingestion"]}})
    await expect(kernel.identity.listIdentities(context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    await expect(kernel.funnels.listFunnels(context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    await expect(kernel.retention.query({}, context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    await expect(kernel.cohorts.listCohorts(context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    await expect(kernel.cdp.listDestinations(context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    await expect(kernel.privacy.deleteSubject("u1", context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.CAPABILITY_DISABLED.code,
    })
    const ingested = await kernel.ingestion.ingestEvent({name: "page_view", properties: {path: "/"}, userId: "u1"}, context())
    expect(ingested.event.identityId).toBeTruthy()
  })

  it("loads and writes the config file and preserves existing config unless forced", async () => {
    const fs = await import("node:fs")
    const os = await import("node:os")
    const path = await import("node:path")
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-analytics-config-"))
    try {
      writeModuleConfig(workdir, {capabilities: ["ingestion"], multiTenant: true})
      const loaded = await loadModuleConfig(workdir)
      expect(loaded?.capabilities).toEqual(["ingestion"])
      expect(loaded?.multiTenant).toBe(true)
      expectAnalyticsError(() => writeModuleConfig(workdir, {capabilities: ["ingestion"]}), ANALYTICS_ERRORS.IDEMPOTENCY_CONFLICT.code)
      expect(() => writeModuleConfig(workdir, {capabilities: ["ingestion"]}, true)).not.toThrow()
    } finally {
      fs.rmSync(workdir, {recursive: true, force: true})
    }
  })
})

describe("AnalyticsPlugin and health", () => {
  it("configures the runtime, adapter and health report", async () => {
    ;(RaitonConfig.current as any).set("analytics", {
      enabled: true,
      module: {capabilities: [...ALL_CAPABILITIES]},
    })
    const scope = new PluginScope()
    await new AnalyticsPlugin().setup(scope)
    const kernel = AnalyticsRuntime.current!
    expect(kernel.adapter.name).toBe("memory")
    const health = await analyticsHealth(kernel)
    expect(health.adapter).toBe("memory")
    expect(health.adapterVersion).toBe("0.1.0-beta.1")
    expect(health.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(health.status).toBe("healthy")
    expect(health.checks.find(check => check.name === "secret:ANALYTICS_SIGNING_KEY")?.status).toBe("pass")
    expect(health.checks.some(check => check.name === "schemas")).toBe(true)
    expect(health.counts?.schemas).toBe(0)
  })

  it("refuses missing secrets when enabled (fail-closed) and is idempotent on hot reload", async () => {
    const previous = process.env.ANALYTICS_SIGNING_KEY
    delete process.env.ANALYTICS_SIGNING_KEY
    try {
      ;(RaitonConfig.current as any).set("analytics", {
        enabled: true,
        module: {capabilities: ["ingestion"]},
      })
      await expect(new AnalyticsPlugin().setup(new PluginScope())).rejects.toMatchObject({
        code: ANALYTICS_ERRORS.SECRET_MISSING.code,
      })
    } finally {
      process.env.ANALYTICS_SIGNING_KEY = previous
    }
    ;(RaitonConfig.current as any).set("analytics", {
      enabled: true,
      module: {capabilities: ["ingestion"]},
    })
    const scope = new PluginScope()
    const plugin = new AnalyticsPlugin()
    await plugin.setup(scope)
    await plugin.setup(scope)
    const hooksBefore = scope.hooks.entries().length
    await plugin.setup(scope)
    expect(scope.hooks.entries().length).toBe(hooksBefore)
    const published = AnalyticsRuntime.current!.events.published().map(event => event.name)
    expect(published).toContain("analytics.installation.completed")
  })

  it("reports an unhealthy diagnostic when no kernel is configured", async () => {
    AnalyticsRuntime.reset()
    const health = await analyticsHealth(null)
    expect(health.status).toBe("unhealthy")
    expect(health.checks[0].remediation).toContain("AnalyticsPlugin")
  })

  it("reports missing migrations with remediation and degraded status", async () => {
    const kernel = createAnalyticsKernel({
      capabilities: ["foundation", "ingestion"],
      persistence: {orm: "drizzle"},
    }, {
      adapter: new MemoryAnalyticsAdapter(),
      validateSecrets: false,
    })
    const health = await analyticsHealth(kernel)
    expect(health.status).toBe("degraded")
    expect(health.pendingMigrations).toContain("drizzle:initial")
    expect(health.checks.find(check => check.name === "migrations")?.remediation).toContain("raiton analytics generate")
  })

  it("reports rejected events and failed exports in health", async () => {
    const {kernel} = setupKernel({
      config: {capabilities: ["foundation", "ingestion", "identity", "funnels", "retention", "cohorts", "cdp", "privacy"]},
    })
    await expect(kernel.ingestion.ingestEvent({name: "bad name!"}, context())).rejects.toBeDefined()
    await kernel.identity.recordConsent({subjectId: "u1", purpose: "analytics"}, context())
    await kernel.ingestion.ingestEvent({name: "page_view", properties: {path: "/"}, userId: "u1"}, context())
    const cohort = await kernel.cohorts.createCohort({
      name: "c-health",
      criteria: {events: [{name: "page_view"}]},
    }, context())
    await kernel.cohorts.computeCohort(cohort.id, context())
    const destination = await kernel.cdp.createDestination({
      name: "d-health",
      type: "mock",
      config: {alwaysFail: true},
      fieldMapping: {id: "id"},
    }, context())
    await expect(kernel.cohorts.exportCohort(cohort.id, destination.id, {}, context())).rejects.toMatchObject({
      code: ANALYTICS_ERRORS.EXPORT_FAILED.code,
    })
    const health = await analyticsHealth(kernel)
    expect(health.status).toBe("degraded")
    expect(health.counts?.rejectedEvents).toBeGreaterThan(0)
    expect(health.counts?.pendingExports).toBeGreaterThan(0)
    expect(health.checks.find(check => check.name === "exports:pending")?.status).toBe("warn")
    expect(health.checks.find(check => check.name === "destinations")?.status).toBe("warn")
  })
})
