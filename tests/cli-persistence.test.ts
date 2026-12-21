import "reflect-metadata"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import "./helpers.ts"
import {AnalyticsCliService} from "../source/cli/service.ts"
import {applyPlan, buildPlan, checkAgainstManifest, generationCatalog, MANIFEST_FILE, readManifest} from "../source/persistence/generator.ts"
import {planAnalyticsJobs} from "../source/jobs.ts"
import {resolveAnalyticsConfig} from "../source/config.ts"
import {AnalyticsRuntime} from "../source/kernel.ts"
import {setupKernel, grantConsent, context, ALL_CAPABILITIES} from "./helpers.ts"

let workdir: string

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-analytics-cli-"))
  fs.writeFileSync(path.join(workdir, "package.json"), JSON.stringify({name: "fixture", dependencies: {}}))
})

afterEach(() => {
  AnalyticsRuntime.reset()
  fs.rmSync(workdir, {recursive: true, force: true})
})

describe("persistence model and generation", () => {
  it("generates only entities of active capabilities with multi-dialect SQL and ORM skeletons", () => {
    const options = {
      workdir,
      orm: "drizzle" as const,
      dialect: "postgres" as const,
      capabilities: ["foundation", "ingestion", "identity", "funnels", "retention", "cohorts"],
      artifacts: ["schema", "model", "repository", "migration", "adapter"] as any,
    }
    const plan = buildPlan(options)
    expect(plan.entities).toContain("Event")
    expect(plan.entities).toContain("Identity")
    expect(plan.entities).toContain("Funnel")
    expect(plan.entities).toContain("Cohort")
    expect(plan.entities).not.toContain("Destination")
    expect(plan.entities).not.toContain("Consent")
    expect(plan.files.some(file => file.capability === "cdp")).toBe(false)
    const migration = plan.files.find(file => file.artifact === "migration" && file.entity === "Event")!
    expect(migration.content).toContain("CREATE TABLE IF NOT EXISTS analytics_event")
    expect(migration.content).toContain("occurred_at timestamptz")
    const applied = applyPlan(options, plan)
    expect(applied.conflicts).toEqual([])
    for (const file of plan.files) expect(fs.existsSync(path.join(workdir, file.path))).toBe(true)
    const manifest = readManifest(workdir).manifest!
    expect(manifest.orm).toBe("drizzle")
    expect(manifest.entities.some(entity => entity.name === "Event")).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
  })

  it("covers all canonical entities, every ORM and never emits secrets", () => {
    const allPlan = buildPlan({
      workdir,
      orm: "generic",
      dialect: "sqlite",
      capabilities: [...ALL_CAPABILITIES],
      artifacts: ["migration"],
    })
    expect(allPlan.entities.sort()).toEqual([
      "Audit", "Cohort", "Consent", "Destination", "Event", "Funnel", "Identity", "Segment", "Session",
    ])
    const sqliteMigration = allPlan.files.find(file => file.entity === "Event")!.content
    expect(sqliteMigration).toContain("occurred_at text")
    for (const orm of ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"] as const) {
      const plan = buildPlan({
        workdir,
        orm,
        dialect: "mysql",
        capabilities: [...ALL_CAPABILITIES],
        artifacts: ["schema", "model", "repository", "migration", "adapter"],
      })
      expect(plan.files.length).toBeGreaterThan(0)
      expect(plan.files.every(file => file.content.includes("@raiton-analytics-generated"))).toBe(true)
      expect(plan.files.some(file => /password\s*[:=]\s*["'][^"']+["']/.test(file.content))).toBe(false)
      if (orm === "prisma") expect(plan.files.some(file => file.content.includes("model Event"))).toBe(true)
      if (orm === "generic") expect(plan.files.some(file => file.content.includes("createAnalyticsAdapter"))).toBe(true)
    }
  })

  it("preserves extension zones in patch mode, detects conflicts and checks manifests", () => {
    const base = {
      workdir,
      orm: "drizzle" as const,
      dialect: "postgres" as const,
      capabilities: ["foundation", "ingestion"],
      entities: ["Event"],
      artifacts: ["repository" as const],
      mode: "patch" as const,
    }
    const plan = buildPlan(base)
    applyPlan(base, plan)
    const target = path.join(workdir, plan.files[0].path)
    fs.writeFileSync(target, fs.readFileSync(target, "utf-8").replace(
      "// Zone d'extension conservée lors des régénérations.",
      "// CUSTOM ENRICHMENT",
    ))
    const applied = applyPlan(base, buildPlan(base))
    expect(applied.conflicts).toEqual([])
    expect(fs.readFileSync(target, "utf-8")).toContain("// CUSTOM ENRICHMENT")

    fs.writeFileSync(target, "export const manual = true\n")
    const conflict = applyPlan(base, buildPlan(base))
    expect(conflict.conflicts.some(item => item.path === plan.files[0].path)).toBe(true)

    const manifestBase = {
      workdir,
      orm: "prisma" as const,
      dialect: "postgres" as const,
      capabilities: ["foundation", "ingestion"],
      entities: ["Event"],
      artifacts: ["model" as const],
      mode: "create" as const,
    }
    applyPlan(manifestBase, buildPlan(manifestBase))
    expect(() => checkAgainstManifest(workdir, "prisma")).not.toThrow()
    expect(() => checkAgainstManifest(workdir, "drizzle")).toThrow()
    const catalog = generationCatalog(["ingestion", "identity"], "Session")
    expect(catalog).toHaveLength(1)
    expect(catalog[0].capability).toBe("identity")
    expect(catalog[0].entities[0].dependencies).toContain("Identity")
  })
})

describe("CLI service", () => {
  it("initializes configuration, CLI manifest and persistence, supports dry-run and refuses overwrite", async () => {
    const dry = new AnalyticsCliService(workdir)
    const dryInit = await dry.init({
      capabilities: "ingestion,identity,funnels,retention,cohorts",
      orm: "drizzle",
      dryRun: true,
      withPersistence: true,
    })
    expect(dryInit.code).toBe(0)
    expect((dryInit.data as any).dryRun).toBe(true)
    expect(fs.existsSync(path.join(workdir, "raiton-analytics.config.json"))).toBe(false)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(false)

    const cli = new AnalyticsCliService(workdir)
    const init = await cli.init({
      capabilities: "ingestion,identity,funnels,retention,cohorts",
      orm: "drizzle",
      withPersistence: true,
    })
    expect(init.code).toBe(0)
    const config = JSON.parse(fs.readFileSync(path.join(workdir, "raiton-analytics.config.json"), "utf-8"))
    expect(config.capabilities).toEqual(["foundation", "ingestion", "identity", "funnels", "retention", "cohorts"])
    expect(config.persistence.orm).toBe("drizzle")
    expect(fs.existsSync(path.join(workdir, "main.console.ts"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
    expect((init.data as any).files).toContain(MANIFEST_FILE)

    const second = await cli.init({capabilities: "ingestion"})
    expect(second.code).toBe(2)
    expect((second.data as any).code).toBe("ANALYTICS_IDEMPOTENCY_CONFLICT")
    const forced = await cli.init({force: true, capabilities: "ingestion,identity,funnels,retention,cohorts", orm: "drizzle"})
    expect(forced.code).toBe(0)

    const emptyWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-analytics-empty-"))
    try {
      const missingProject = new AnalyticsCliService(emptyWorkdir)
      const refused = await missingProject.init({yes: true})
      expect(refused.code).toBe(2)
    } finally {
      fs.rmSync(emptyWorkdir, {recursive: true, force: true})
    }
  })

  it("tracks events and produces funnel, retention and cohort reports in JSON mode", async () => {
    const cli = new AnalyticsCliService(workdir)
    await cli.init({yes: true, capabilities: "ingestion,identity,funnels,retention,cohorts"})
    const now = Date.now()
    const first = await cli.track({
      name: "page_view",
      eventId: "cli-evt-1",
      properties: JSON.stringify({path: "/cli"}),
      occurredAt: new Date(now - 1000).toISOString(),
      userId: "u-cli",
    })
    expect(first.code).toBe(0)
    expect((first.data as any).event.name).toBe("page_view")
    const second = await cli.track({
      name: "purchase_completed",
      eventId: "cli-evt-2",
      properties: JSON.stringify({orderId: "o-cli", amount: 20}),
      occurredAt: new Date(now).toISOString(),
      userId: "u-cli",
    })
    expect(second.code).toBe(0)
    const replay = await cli.track({
      name: "page_view",
      eventId: "cli-evt-1",
      properties: JSON.stringify({path: "/cli"}),
      occurredAt: new Date(now - 1000).toISOString(),
      userId: "u-cli",
    })
    expect(replay.code).toBe(0)
    expect((replay.data as any).duplicate).toBe(true)
    expect((await cli.track({properties: "{}"})).code).toBe(1)
    expect((await cli.track({name: "page_view", properties: JSON.stringify({path: "/cli"}), userId: "u-cli", eventId: "bad", occurredAt: new Date(now + 999999).toISOString()})).code).toBe(1)

    const funnel = await cli.report({kind: "funnel", steps: "page_view,purchase_completed", name: "cli-funnel"})
    expect(funnel.code).toBe(0)
    expect((funnel.data as any).entered).toBe(1)
    expect((funnel.data as any).converted).toBe(1)
    expect(funnel.message).toContain("Funnel cli-funnel")
    const funnelById = await cli.report({kind: "funnel", funnel: "cli-funnel"})
    expect(funnelById.code).toBe(0)

    const retention = await cli.report({kind: "retention", period: "day", periods: "2"})
    expect(retention.code).toBe(0)
    expect((retention.data as any).totalSubjects).toBe(1)

    const cohort = await cli.report({kind: "cohort", events: "purchase_completed", name: "cli-cohort"})
    expect(cohort.code).toBe(0)
    expect((cohort.data as any).size).toBe(1)
    expect((await cli.report({kind: "cohort", cohort: "cli-cohort"})).code).toBe(0)
    expect((await cli.report({kind: "unknown"})).code).toBe(1)
  })

  it("reports doctor diagnostics with migrations remediation, generates dry-run then artifacts and lists capabilities", async () => {
    const cli = new AnalyticsCliService(workdir)
    await cli.init({yes: true, capabilities: "ingestion,identity", orm: "drizzle"})
    const doctor = await cli.doctor({})
    expect(doctor.code).toBe(2)
    expect((doctor.data as any).status).toBe("degraded")
    expect((doctor.data as any).pendingMigrations).toContain("drizzle:initial")
    expect((doctor.data as any).checks.find((check: any) => check.name === "migrations").remediation).toContain("raiton analytics generate")

    const dryGenerate = await cli.generate({orm: "drizzle", dryRun: true})
    expect(dryGenerate.code).toBe(0)
    expect((dryGenerate.data as any).dryRun).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(false)

    const generated = await cli.generate({orm: "drizzle", dialect: "sqlite"})
    expect(generated.code).toBe(0)
    expect((generated.data as any).files.length).toBeGreaterThan(0)
    expect((generated.data as any).manifest).toBe(MANIFEST_FILE)
    const healthy = await new AnalyticsCliService(workdir).doctor({orm: "drizzle"})
    expect(healthy.code).toBe(0)
    expect((healthy.data as any).status).toBe("healthy")

    const capabilities = await cli.capabilities({})
    expect(capabilities.code).toBe(0)
    expect((capabilities.data as any).capabilities).toHaveLength(8)
    expect((capabilities.data as any).capabilities.find((item: any) => item.id === "foundation").active).toBe(true)
    expect(capabilities.message).toContain("foundation")

    const unknown = await cli.init({force: true, capabilities: "nope"})
    expect(unknown.code).toBe(2)
    expect((unknown.data as any).code).toBe("ANALYTICS_CAPABILITY_UNKNOWN")
  })

  it("requires explicit confirmation for destructive privacy operations and supports dry-run", async () => {
    const cli = new AnalyticsCliService(workdir)
    await cli.init({yes: true, capabilities: "ingestion,identity,privacy"})
    const {kernel, adapter} = setupKernel()
    await grantConsent(kernel, "u-cli-del")
    await kernel.ingestion.ingestEvent({
      eventId: "cli-del-1",
      name: "page_view",
      userId: "u-cli-del",
      properties: {path: "/"},
      occurredAt: kernel.iso(),
    }, context())
    cli.useKernel(kernel)

    const refused = await cli.privacy({subject: "u-cli-del"})
    expect(refused.code).toBe(2)
    expect((refused.data as any).code).toBe("ANALYTICS_CONFIRMATION_REQUIRED")
    expect(await adapter.events.count()).toBe(1)

    const dry = await cli.privacy({subject: "u-cli-del", confirm: true, dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).applied).toBe(false)
    expect(await adapter.events.count()).toBe(1)

    const deleted = await cli.privacy({subject: "u-cli-del", confirm: true})
    expect(deleted.code).toBe(0)
    expect((deleted.data as any).action).toBe("delete")
    expect(await adapter.events.count()).toBe(0)
    expect((await cli.privacy({})).code).toBe(1)
  })
})

describe("analytics jobs planning", () => {
  it("filters job descriptors by capability and applies dedupe, retry and DLQ policies", () => {
    const ingestionOnly = planAnalyticsJobs(resolveAnalyticsConfig({capabilities: ["ingestion"]}))
    expect(ingestionOnly.map(job => job.name)).toEqual(["analytics.batch.ingest"])
    expect(ingestionOnly[0].dedupeKey).toBeTruthy()
    expect(ingestionOnly[0].dlq).toBe("analytics-batch-dlq")
    expect(ingestionOnly[0].retry).toEqual({maxAttempts: 3, backoffMs: 100})

    const all = planAnalyticsJobs(resolveAnalyticsConfig({
      capabilities: [...ALL_CAPABILITIES],
      destinations: {maxAttempts: 5, backoffMs: 250},
    }))
    expect(all.map(job => job.name)).toEqual([
      "analytics.batch.ingest",
      "analytics.funnel.precompute",
      "analytics.retention.cleanup",
      "analytics.cohort.precompute",
      "analytics.cdp.export.retry",
      "analytics.privacy.deletion",
    ])
    const cdp = all.find(job => job.name === "analytics.cdp.export.retry")!
    expect(cdp.retry).toEqual({maxAttempts: 5, backoffMs: 250})
    expect(cdp.queue).toBe("analytics-exports")
    expect(cdp.schedule).toBe("1m")
    expect(all.every(job => job.enabled && job.dedupeKey && job.dlq)).toBe(true)
  })
})
