import fs from "node:fs"
import path from "node:path"
import {
  DEFAULT_ANALYTICS_CONFIG,
  MANIFEST_FILE,
  configPath,
  resolveAnalyticsConfig,
  resolveCapabilities,
  writeModuleConfig,
} from "../config.ts"
import {CAPABILITY_DEFINITIONS} from "../types.ts"
import {isAnalyticsError, ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {MemoryAnalyticsAdapter} from "../adapters/memory.ts"
import {createAnalyticsKernel, AnalyticsKernel, AnalyticsRuntime} from "../kernel.ts"
import {analyticsHealth} from "../plugin.ts"
import {applyPlan, buildPlan, checkAgainstManifest} from "../persistence/generator.ts"
import type {AnalyticsModuleConfigInput} from "../types.ts"
import {
  boolean,
  list,
  loadModuleConfig,
  loadResolvedConfig,
  parseInput,
  projectExists,
  writeModuleConfig as writeConfig,
} from "./runtime.ts"

export interface CliResult {
  code: number
  data?: unknown
  message?: string
}

const EXIT = {success: 0, usage: 1, refused: 2}

function result(code: number, data?: unknown, message?: string): CliResult {
  return {code, data, message}
}

function errorResult(error: unknown): CliResult {
  if (isAnalyticsError(error)) {
    const usageCodes = new Set<string>([
      ANALYTICS_ERRORS.VALIDATION_FAILED.code,
      ANALYTICS_ERRORS.EVENT_INVALID.code,
      ANALYTICS_ERRORS.EVENT_SCHEMA_INVALID.code,
      ANALYTICS_ERRORS.EVENT_CLOCK_SKEW.code,
    ])
    const code = usageCodes.has(error.code) ? EXIT.usage : EXIT.refused
    return result(code, {error: true, ...error.toJSON()}, error.message)
  }
  const anyError = error as any
  return result(EXIT.refused, {
    error: true,
    code: "ANALYTICS_INTERNAL_ERROR",
    message: anyError?.message ?? String(error),
  }, anyError?.message ?? String(error))
}

function formatPercent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

export class AnalyticsCliService {
  private kernels = new Map<string, AnalyticsKernel>()

  constructor(private readonly workdir: string) {}

  /** Inject a configured kernel (useful for tests and embedded usage). */
  useKernel(kernel: AnalyticsKernel): this {
    this.kernels.set(this.workdir, kernel)
    AnalyticsRuntime.use(kernel)
    return this
  }

  private async kernel(options: {fresh?: boolean; validateSecrets?: boolean} = {}): Promise<AnalyticsKernel> {
    if (!options.fresh) {
      const cached = this.kernels.get(this.workdir)
      if (cached) return cached
    }
    const config = await loadResolvedConfig(this.workdir)
    const kernel = createAnalyticsKernel(config, {
      adapter: new MemoryAnalyticsAdapter(),
      validateSecrets: options.validateSecrets ?? false,
    })
    this.kernels.set(this.workdir, kernel)
    AnalyticsRuntime.use(kernel)
    return kernel
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      if (!projectExists(this.workdir)) {
        return result(EXIT.refused, {error: true, code: "NOT_A_PROJECT"}, "package.json introuvable dans le répertoire courant.")
      }
      const existing = configPath(this.workdir)
      if (existing && !boolean(options.force) && !boolean(options.yes)) {
        return result(EXIT.refused, {
          error: true,
          code: ANALYTICS_ERRORS.IDEMPOTENCY_CONFLICT.code,
          file: path.relative(this.workdir, existing),
        }, "Une configuration existe déjà. Relancez avec --yes ou --force pour la fusionner.")
      }
      const current = await loadModuleConfig(this.workdir)
      const capabilities = resolveCapabilities(
        options.capabilities ? list(options.capabilities)
          : current?.capabilities ? current.capabilities
            : DEFAULT_ANALYTICS_CONFIG.capabilities,
      )
      const orm = options.orm ?? current?.persistence?.orm
      const dialect = options.dialect ?? current?.persistence?.dialect ?? "postgres"
      const config: AnalyticsModuleConfigInput = {
        ...(current ?? {}),
        capabilities,
        multiTenant: options.multiTenant !== undefined ? boolean(options.multiTenant) : current?.multiTenant ?? false,
        persistence: {
          ...(current?.persistence ?? {}),
          ...(orm ? {orm} : {}),
          dialect,
          directory: options.directory ?? current?.persistence?.directory ?? "source/database",
          tablePrefix: "analytics_",
          strategy: "row",
          manifest: MANIFEST_FILE,
        },
      }
      const resolved = resolveAnalyticsConfig(config)
      const dryRun = boolean(options.dryRun)
      const outputs: string[] = []
      if (!dryRun) writeConfig(this.workdir, config, true)
      outputs.push("raiton-analytics.config.json")
      const cliManifest = path.join(this.workdir, "main.console.ts")
      if (!fs.existsSync(cliManifest) && !dryRun) {
        fs.writeFileSync(cliManifest, [
          "import {defineCli} from \"raiton/core\"",
          "import AnalyticsCommand from \"@raiton/analytics/commands/definitions\"",
          "",
          "export default defineCli({",
          "  packages: [],",
          "  commands: [AnalyticsCommand],",
          "})",
          "",
        ].join("\n"), "utf-8")
        outputs.push("main.console.ts")
      } else if (fs.existsSync(cliManifest) && !fs.readFileSync(cliManifest, "utf-8").includes("@raiton/analytics")) {
        outputs.push("main.console.ts (à compléter: packages: [\"@raiton/analytics\"])")
      }
      if (boolean(options.withPersistence)) {
        const planOptions = {
          workdir: this.workdir,
          orm: (orm ?? "generic") as any,
          dialect: dialect as any,
          capabilities: resolved.capabilities,
          artifacts: ["schema", "model", "repository", "migration", "adapter"] as any,
          mode: "create" as const,
        }
        const plan = buildPlan(planOptions)
        const applied = applyPlan(planOptions, plan, dryRun)
        outputs.push(...applied.applied.map(file => file.path), MANIFEST_FILE)
      }
      return result(EXIT.success, {
        config: "raiton-analytics.config.json",
        capabilities: resolved.capabilities,
        orm: orm ?? null,
        dialect,
        files: outputs,
        dryRun,
      }, `Initialisation terminée. Capacités actives: ${capabilities.join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async track(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const name = options.name ?? options.event
      if (!name) {
        return result(EXIT.usage, {error: true, code: "ANALYTICS_EVENT_NAME_REQUIRED"}, "Indiquez --name <événement>.")
      }
      const kernel = await this.kernel()
      const parsed = parseInput(options.properties)
      const properties = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
      const ingested = await kernel.ingestion.ingestEvent({
        name: String(name),
        eventId: options.eventId ? String(options.eventId) : undefined,
        properties,
        occurredAt: options.occurredAt ? String(options.occurredAt) : undefined,
        source: options.source === "client" ? "client" : "server",
        identityId: options.identityId ? String(options.identityId) : undefined,
        anonymousId: options.anonymousId ? String(options.anonymousId) : undefined,
        userId: options.userId ? String(options.userId) : undefined,
      }, {
        actorId: options.actorId ?? "cli",
        tenantId: options.tenantId ?? null,
        organizationId: options.organizationId ?? null,
        correlationId: options.correlationId ?? null,
      })
      return result(EXIT.success, ingested, ingested.duplicate
        ? `Événement ${ingested.event.name} déjà ingéré (dédupliqué: ${ingested.event.id}).`
        : `Événement ${ingested.event.name} ingéré (${ingested.event.id}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async report(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const kind = String(options.kind ?? "funnel")
      const ctx = {
        actorId: options.actorId ?? "cli",
        tenantId: options.tenantId ?? null,
        organizationId: options.organizationId ?? null,
        correlationId: options.correlationId ?? null,
      }
      if (kind === "funnel") {
        const steps = list(options.steps ?? options.events)
        let funnelId = options.funnel ?? options.funnelId
        if (!funnelId && steps.length) {
          const name = options.name ? String(options.name) : "cli-funnel"
          try {
            await kernel.funnels.resolveFunnel(name, ctx)
          } catch (error) {
            if (!isAnalyticsError(error) || error.code !== ANALYTICS_ERRORS.FUNNEL_NOT_FOUND.code) throw error
            await kernel.funnels.createFunnel({name, steps, windowSeconds: options.windowSeconds ? Number(options.windowSeconds) : undefined}, ctx)
          }
          funnelId = name
        }
        if (!funnelId) return result(EXIT.usage, {error: true, code: "ANALYTICS_FUNNEL_REQUIRED"}, "Indiquez --funnel <id|nom> ou --steps a,b,c.")
        const funnel = await kernel.funnels.computeFunnel(String(funnelId), {
          start: options.start ? String(options.start) : undefined,
          end: options.end ? String(options.end) : undefined,
          segmentId: options.segmentId ? String(options.segmentId) : undefined,
          windowSeconds: options.windowSeconds ? Number(options.windowSeconds) : undefined,
        }, ctx)
        return result(EXIT.success, funnel,
          `Funnel ${funnel.name}: ${funnel.converted}/${funnel.entered} conversions (${formatPercent(funnel.conversionRate)}), abandon ${funnel.dropoff}.`)
      }
      if (kind === "retention") {
        const retention = await kernel.retention.query({
          period: options.period === "week" || options.period === "day" ? options.period : undefined,
          periods: options.periods ? Number(options.periods) : undefined,
          start: options.start ? String(options.start) : undefined,
          end: options.end ? String(options.end) : undefined,
          segmentId: options.segmentId ? String(options.segmentId) : undefined,
        }, ctx)
        return result(EXIT.success, retention,
          `Rétention (${retention.period}): ${retention.cohorts.length} cohorte(s), ${retention.totalSubjects} sujet(s).`)
      }
      if (kind === "cohort") {
        let cohortId = options.cohort ?? options.cohortId
        const events = list(options.events)
        if (!cohortId && events.length) {
          const name = options.name ? String(options.name) : "cli-cohort"
          try {
            cohortId = (await kernel.cohorts.getCohort(name, ctx)).id
          } catch (error) {
            if (!isAnalyticsError(error) || error.code !== ANALYTICS_ERRORS.COHORT_NOT_FOUND.code) throw error
            const created = await kernel.cohorts.createCohort({
              name,
              criteria: {events: events.map(event => ({name: event, minCount: 1}))},
              quota: options.quota ? Number(options.quota) : undefined,
              sampleRate: options.sampleRate ? Number(options.sampleRate) : undefined,
            }, ctx)
            cohortId = created.id
          }
        }
        if (!cohortId) return result(EXIT.usage, {error: true, code: "ANALYTICS_COHORT_REQUIRED"}, "Indiquez --cohort <id|nom> ou --events a,b.")
        const cohort = await kernel.cohorts.computeCohort(String(cohortId), ctx)
        return result(EXIT.success, cohort,
          `Cohorte ${cohort.name}: ${cohort.size}/${cohort.totalEligible} sujet(s)${cohort.sampled ? " (échantillonnée)" : ""}.`)
      }
      return result(EXIT.usage, {error: true, code: "ANALYTICS_REPORT_KIND_INVALID"}, "Indiquez --kind funnel, retention ou cohort.")
    } catch (error) {
      return errorResult(error)
    }
  }

  async doctor(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      if (options.orm) config.persistence.orm = options.orm
      const kernel = await this.kernel()
      if (options.orm) {
        // Recreate the kernel with the overridden ORM so pending migrations reflect --orm.
        const fresh = createAnalyticsKernel(config, {adapter: new MemoryAnalyticsAdapter(), validateSecrets: false})
        this.kernels.set(this.workdir, fresh)
        AnalyticsRuntime.use(fresh)
      }
      const active = AnalyticsRuntime.require()
      const health = await analyticsHealth(active, {workdir: this.workdir})
      const code = health.status === "healthy" ? EXIT.success : EXIT.refused
      return result(code, health, `Diagnostic @raiton/analytics: ${health.status}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async capabilities(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      let active: string[]
      try {
        active = (await loadResolvedConfig(this.workdir)).capabilities
      } catch (error) {
        if (!isAnalyticsError(error)) throw error
        active = [...DEFAULT_ANALYTICS_CONFIG.capabilities]
      }
      const capabilities = CAPABILITY_DEFINITIONS.map(definition => ({
        id: definition.id,
        code: definition.code,
        label: definition.label,
        summary: definition.summary,
        requires: definition.requires,
        aliases: definition.aliases,
        active: active.includes(definition.id),
        routes: definition.routes,
        commands: definition.commands,
        mcpTools: definition.mcpTools,
        events: definition.events,
      }))
      const lines = capabilities.map(capability => `${capability.active ? "●" : "○"} ${capability.code} ${capability.id} — ${capability.label}`)
      return result(EXIT.success, {capabilities, active}, options.json ? undefined : lines.join("\n"))
    } catch (error) {
      return errorResult(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      const orm = (options.orm ?? config.persistence.orm ?? "generic") as any
      const dialect = (options.dialect ?? config.persistence.dialect ?? "postgres") as any
      checkAgainstManifest(this.workdir, orm)
      const planOptions = {
        workdir: this.workdir,
        orm,
        dialect,
        capabilities: config.capabilities,
        entities: options.entity ? list(options.entity) : undefined,
        artifacts: options.artifact ? list(options.artifact) as any : undefined,
        tablePrefix: config.persistence.tablePrefix,
        tenantStrategy: config.persistence.strategy,
        mode: (options.patch ? "patch" : "create") as "create" | "patch",
      }
      const plan = buildPlan(planOptions)
      const applied = applyPlan(planOptions, plan, boolean(options.dryRun))
      if (applied.conflicts.length) {
        return result(EXIT.refused, {conflicts: applied.conflicts, applied: applied.applied}, "Conflits de génération détectés.")
      }
      return result(EXIT.success, {
        orm,
        dialect,
        files: applied.applied.map(file => file.path),
        manifest: MANIFEST_FILE,
        dryRun: boolean(options.dryRun),
      }, `${applied.applied.length} fichier(s) généré(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async privacy(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const subject = options.subject
      if (!subject) {
        return result(EXIT.usage, {error: true, code: "ANALYTICS_SUBJECT_REQUIRED"}, "Indiquez --subject <identifiant>.")
      }
      const action = options.action === "anonymize" ? "anonymize" : "delete"
      const confirmed = boolean(options.confirm) || boolean(options.yes)
      if (!confirmed) {
        return result(EXIT.refused, {
          error: true,
          code: "ANALYTICS_CONFIRMATION_REQUIRED",
          action,
          subject,
          hint: "Opération destructrice : relancez avec --confirm (ou --yes).",
        }, "Opération destructrice refusée : ajoutez --confirm pour supprimer ou anonymiser les données du sujet.")
      }
      if (boolean(options.dryRun)) {
        return result(EXIT.success, {action, subject, dryRun: true, applied: false}, `Simulation: ${action} du sujet ${subject} (aucune écriture).`)
      }
      const kernel = await this.kernel()
      const ctx = {
        actorId: options.actorId ?? "cli",
        tenantId: options.tenantId ?? null,
        organizationId: options.organizationId ?? null,
        correlationId: options.correlationId ?? null,
      }
      const proof = action === "anonymize"
        ? await kernel.privacy.anonymizeSubject(String(subject), ctx)
        : await kernel.privacy.deleteSubject(String(subject), ctx)
      return result(EXIT.success, proof, `Sujet ${subject} ${action === "anonymize" ? "anonymisé" : "supprimé"} (preuve ${proof.proofId}).`)
    } catch (error) {
      return errorResult(error)
    }
  }
}
