import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig, type PluginScope} from "raiton/core"
import {
  loadModuleConfig,
  normalizeCapability,
  resolveAnalyticsConfig,
  validateCapabilityComposition,
  validateAnalyticsSecrets,
} from "./config.ts"
import {MemoryAnalyticsAdapter} from "./adapters/memory.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "./errors.ts"
import {getAnalyticsAdapter, getAnalyticsKernel, setAnalyticsAdapter, AnalyticsKernel, AnalyticsRuntime} from "./kernel.ts"
import type {
  AnalyticsAdapter,
  AnalyticsHealthCheck,
  AnalyticsHealthReport,
  AnalyticsModuleConfigInput,
  CapabilityId,
} from "./types.ts"

let lastKernel: AnalyticsKernel | null = getAnalyticsKernel()
let pendingMigrations: string[] = []
const hookedScopes = new WeakSet<object>()

async function generatedAdapter(config: ReturnType<typeof resolveAnalyticsConfig>, project: Record<string, any>): Promise<AnalyticsAdapter | undefined> {
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "analytics", "persistence", orm, "adapter.ts"),
    path.join(config.persistence.directory, "analytics", "persistence", orm, "adapter.ts"),
    path.join("source", "analytics", "persistence", "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*AnalyticsAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && typeof module.default.transaction === "function") return module.default as AnalyticsAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        const adapter = module[factoryName](db)
        if (adapter && typeof adapter.transaction === "function") return adapter as AnalyticsAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new AnalyticsError(ANALYTICS_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez l'adaptateur ORM et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

async function moduleConfig(project: Record<string, any>): Promise<AnalyticsModuleConfigInput> {
  const analytics = project.analytics ?? {}
  const nested = analytics.module ?? project.analyticsModule ?? {}
  const adapter = analytics.adapter
  if (adapter && typeof adapter === "object" && typeof adapter.transaction === "function") {
    setAnalyticsAdapter(adapter as AnalyticsAdapter)
  }
  let fileConfig: AnalyticsModuleConfigInput | null = null
  try {
    fileConfig = await loadModuleConfig(process.cwd())
  } catch {
    fileConfig = null
  }
  return {...(fileConfig ?? {}), ...nested} as AnalyticsModuleConfigInput
}

function pendingMigrationList(config: ReturnType<typeof resolveAnalyticsConfig>, workdir: string = process.cwd()): string[] {
  const orm = config.persistence.orm
  if (!orm) return []
  const manifestPath = path.join(workdir, config.persistence.manifest)
  if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    const missing = config.capabilities.filter(capability => !Array.isArray(manifest.capabilities) || !manifest.capabilities.includes(capability))
    return missing.map(capability => `${orm}:${capability}`)
  } catch {
    return [`${orm}:manifest-invalid`]
  }
}

/**
 * Idempotent module plugin. It configures the analytics runtime, exposes the
 * health report and publishes lifecycle events. It creates no second router,
 * no second scheduler and no second event bus.
 */
@Plugin({name: "raiton-analytics"})
export class AnalyticsPlugin {
  async setup(scope: PluginScope): Promise<void> {
    const project = RaitonConfig.toObject() as Record<string, any>
    const input = await moduleConfig(project)
    const config = resolveAnalyticsConfig(input)
    validateCapabilityComposition(config)
    const enabled = Boolean(project.analytics?.enabled)
    if (enabled) validateAnalyticsSecrets(config)

    const configuredAdapter = await generatedAdapter(config, project)
    if (!configuredAdapter && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new AnalyticsError(ANALYTICS_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via analytics.adapter / setAnalyticsAdapter().",
      })
    }
    const adapter = configuredAdapter ?? getAnalyticsAdapter()
    const kernel = new AnalyticsKernel(config, adapter, undefined, project.analytics?.hooks ?? {})
    try {
      kernel.events.setHost((definition, payload, metadata) => EventBus.current.publish(definition, payload, metadata) as any)
    } catch {
      // The host event bus may not be configured outside a full Raiton app.
    }
    lastKernel = kernel
    AnalyticsRuntime.use(kernel)
    pendingMigrations = pendingMigrationList(config)
    await kernel.publish(kernel.eventsModule.AnalyticsInstallationCompleted, {
      eventId: crypto.randomUUID(),
      capabilities: config.capabilities,
      adapter: kernel.adapter.name,
    }, {})

    if (!hookedScopes.has(scope)) {
      hookedScopes.add(scope)
      if (typeof (scope as any).use === "function") {
        scope.use(async ({context, next}: any) => {
          context.state.analyticsModule = {
            name: "@raiton/analytics",
            capabilities: config.capabilities,
            adapter: kernel.adapter.name,
          }
          return next()
        })
      }
      scope.addHook("onStart", async () => {
        await kernel.publish(kernel.eventsModule.AnalyticsStarted, {
          eventId: crypto.randomUUID(),
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
        }, {})
      })
    }
  }
}

export async function analyticsHealth(
  kernel: AnalyticsKernel | null = AnalyticsRuntime.current ?? lastKernel,
  options: {workdir?: string} = {},
): Promise<AnalyticsHealthReport> {
  const checks: AnalyticsHealthCheck[] = []
  if (!kernel) {
    return {
      status: "unhealthy",
      adapter: "none",
      adapterVersion: "none",
      capabilities: [],
      pendingMigrations: [],
      checks: [{
        name: "kernel",
        status: "fail",
        message: "Kernel non configuré",
        remediation: "Montez AnalyticsPlugin ou appelez AnalyticsRuntime.configure().",
      }],
    }
  }
  const supported = kernel.adapter.capabilities.map(capability => normalizeCapability(capability) as CapabilityId)
  if (supported.length) checks.push({name: "adapter", status: "pass", message: `${kernel.adapter.name}@${kernel.adapter.version}`})
  else checks.push({name: "adapter", status: "fail", message: "Adaptateur sans capacités", remediation: "Régénérez l'adaptateur."})
  for (const capability of kernel.config.capabilities) {
    if (!supported.includes(capability)) {
      checks.push({
        name: `capability:${capability}`,
        status: "fail",
        message: "Capacité non prise en charge par l'adaptateur",
        remediation: "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
      })
    } else {
      checks.push({name: `capability:${capability}`, status: "pass"})
    }
  }
  for (const [label, name] of [
    ["signature", kernel.config.secrets.signingKeyEnv],
    ["chiffrement", kernel.config.secrets.encryptionKeyEnv],
  ] as const) {
    checks.push(process.env[name]
      ? {name: `secret:${name}`, status: "pass"}
      : {
        name: `secret:${name}`,
        status: "fail",
        message: `Secret de ${label} absent`,
        remediation: `Définissez ${name} dans l'environnement.`,
      })
  }
  const schemas = await kernel.adapter.schemas.count()
  const declaredSchemas = schemas + kernel.config.eventSchemas.length
  if (declaredSchemas > 0) {
    checks.push({name: "schemas", status: "pass", message: `${declaredSchemas} schéma(s) déclaré(s)`})
  } else {
    checks.push({
      name: "schemas",
      status: "warn",
      message: "Aucun schéma d'événement déclaré",
      remediation: "Déclarez un schéma via `POST /analytics/schemas` ou `raiton analytics init`.",
    })
  }
  const metrics = kernel.metrics.snapshot()
  const rejectedEvents = metrics.totals.rejected
  if (rejectedEvents > 0) {
    checks.push({
      name: "events:rejected",
      status: "warn",
      message: `${rejectedEvents} événement(s) rejeté(s)`,
      remediation: "Inspectez les codes de rejet via `GET /analytics/health` ou `raiton analytics doctor --json`.",
    })
  } else {
    checks.push({name: "events:rejected", status: "pass"})
  }
  const deliveries = await kernel.adapter.deliveries.findMany()
  const pendingExports = deliveries.filter(log => log.status === "failed").length
  if (pendingExports > 0) {
    checks.push({
      name: "exports:pending",
      status: "warn",
      message: `${pendingExports} export(s) en échec`,
      remediation: "Corrigez la destination puis relancez l'export avec une nouvelle clé d'idempotence.",
    })
  } else {
    checks.push({name: "exports:pending", status: "pass"})
  }
  const destinations = await kernel.adapter.destinations.findMany()
  const failedDestinations = destinations.filter(destination => destination.enabled && destination.failures > 0)
  if (failedDestinations.length > 0) {
    checks.push({
      name: "destinations",
      status: "warn",
      message: `${failedDestinations.length} destination(s) avec des échecs`,
      remediation: "Vérifiez le transport de destination ou désactivez-la.",
    })
  } else {
    checks.push({name: "destinations", status: "pass", message: `${destinations.length} destination(s)`})
  }
  const consents = await kernel.adapter.consents.findMany()
  const granted = consents.filter(consent => consent.status === "granted").length
  const withdrawn = consents.filter(consent => consent.status === "withdrawn").length
  const events = await kernel.adapter.events.count()
  if (kernel.config.capabilities.includes("privacy") && events > 0 && granted === 0) {
    checks.push({
      name: "consents",
      status: "warn",
      message: `${withdrawn} consentement(s) retiré(s), aucun consentement accordé`,
      remediation: "Enregistrez les consentements via `/analytics/consents`.",
    })
  } else {
    checks.push({name: "consents", status: "pass", message: `${granted} accordé(s), ${withdrawn} retiré(s)`})
  }
  const migrations = pendingMigrationList(kernel.config, options.workdir)
  if (migrations.length) {
    checks.push({
      name: "migrations",
      status: "warn",
      message: `Migrations en attente: ${migrations.join(", ")}`,
      remediation: `Exécutez \`raiton analytics generate --orm ${kernel.config.persistence.orm ?? "generic"}\` (aucune application automatique en production).`,
    })
  } else if (kernel.config.persistence.orm) {
    checks.push({name: "migrations", status: "pass"})
  }
  const status = checks.some(check => check.status === "fail")
    ? "unhealthy"
    : checks.some(check => check.status === "warn")
      ? "degraded"
      : "healthy"
  return {
    status,
    adapter: kernel.adapter.name,
    adapterVersion: kernel.adapter.version,
    capabilities: kernel.config.capabilities,
    pendingMigrations: migrations,
    checks,
    counts: {
      schemas,
      events,
      rejectedEvents,
      pendingExports,
      destinations: destinations.length,
      consents: consents.length,
    },
  }
}

export {MemoryAnalyticsAdapter, setAnalyticsAdapter}
