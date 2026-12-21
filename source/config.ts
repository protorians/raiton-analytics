import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_CODES,
  CAPABILITY_DEFINITIONS,
  type AnalyticsModuleConfig,
  type AnalyticsModuleConfigInput,
  type CapabilityCode,
  type CapabilityId,
  type CapabilityInput,
  type DefineEventSchemaInput,
  type EventPropertyType,
} from "./types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "./errors.ts"

const DEPENDENCIES: Record<CapabilityId, CapabilityId[]> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, [...definition.requires]]),
) as Record<CapabilityId, CapabilityId[]>

const CAPABILITY_ALIASES: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.flatMap(definition => [
    [definition.id, definition.id],
    ...definition.aliases.map(alias => [alias, definition.id]),
  ]),
) as Record<string, CapabilityId>

const CAPABILITY_BY_CODE: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition.id]),
) as Record<string, CapabilityId>

export const MODULE_CONFIG_STEMS = [
  "raiton-analytics.config.json",
  "raiton-analytics.config.mjs",
  "raiton-analytics.config.js",
]
export const MANIFEST_FILE = "raiton-analytics.persistence.json"
export const CONFIG_FILE = "raiton-analytics.config.json"

export const DEFAULT_EVENT_SCHEMAS: DefineEventSchemaInput[] = [
  {
    name: "page_view",
    version: 1,
    description: "Page consultée par un visiteur.",
    properties: {
      path: {type: "string", required: true, description: "Chemin ou URL de la page."},
      referrer: {type: "string", description: "Référent optionnel."},
    },
    required: ["path"],
  },
  {
    name: "identify",
    version: 1,
    description: "Identification d'un visiteur.",
    properties: {
      email: {type: "string", pii: true},
      name: {type: "string", pii: true},
      plan: {type: "string"},
    },
  },
  {
    name: "signup_completed",
    version: 1,
    description: "Inscription terminée.",
    properties: {
      plan: {type: "string"},
      source: {type: "string"},
    },
  },
  {
    name: "purchase_completed",
    version: 1,
    description: "Achat terminé.",
    properties: {
      orderId: {type: "string", required: true},
      amount: {type: "number", required: true},
      currency: {type: "string"},
      email: {type: "string", pii: true},
    },
    required: ["orderId", "amount"],
  },
  {
    name: "flag_exposure",
    version: 1,
    description: "Exposition à un feature flag.",
    properties: {
      flagKey: {type: "string", required: true},
      variant: {type: "string"},
    },
    required: ["flagKey"],
  },
]

export const DEFAULT_ANALYTICS_CONFIG: AnalyticsModuleConfig = {
  capabilities: ["foundation", "ingestion"],
  multiTenant: false,
  eventSchemas: DEFAULT_EVENT_SCHEMAS,
  ingestion: {
    timestampToleranceSeconds: 300,
    clockSkewPolicy: "reject",
    dedupeWindowSeconds: 60 * 60 * 24,
    batchSize: 200,
    maxEventBytes: 65_536,
    requireSchema: false,
    defaultSource: "server",
  },
  identity: {
    aliasPolicy: "merge",
    sessionTimeoutSeconds: 30 * 60,
  },
  funnels: {
    defaultWindowSeconds: 7 * 24 * 60 * 60,
    maxSteps: 20,
  },
  retention: {
    period: "day",
    periods: 7,
    cleanupAfterDays: 365,
  },
  cohorts: {
    quota: 10_000,
    sampleRate: 1,
    maxExportSize: 5_000,
  },
  destinations: {
    maxAttempts: 3,
    backoffMs: 100,
    timeoutMs: 5_000,
    batchSize: 500,
  },
  privacy: {
    defaultPurpose: "analytics",
    consentPolicy: "reject",
    piiFields: ["email", "phone", "name", "address", "ip", "ssn", "password", "token"],
    piiMappings: {
      email: "email",
      phone: "phone",
      name: "name",
      address: "address",
      ip: "ip",
      ssn: "ssn",
    },
    anonymizeSalt: "raiton-analytics",
  },
  secrets: {
    signingKeyEnv: "ANALYTICS_SIGNING_KEY",
    encryptionKeyEnv: "ANALYTICS_ENCRYPTION_KEY",
  },
  persistence: {
    orm: undefined,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "analytics_",
    strategy: "row",
    manifest: MANIFEST_FILE,
  },
  observability: {logLevel: "info", metrics: false, traces: false},
  quotas: {
    maxEvents: 1_000_000,
    maxEventsPerTenant: null,
    maxEventsPerOrganization: null,
    maxExports: 1_000,
  },
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Partial<T>): T {
  if (!patch) return {...base}
  const result: any = {...base}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (value && typeof value === "object" && !Array.isArray(value)
      && base[key] && typeof base[key] === "object" && !Array.isArray(base[key])) {
      result[key] = mergeDefined(base[key], value as any)
    } else {
      result[key] = value
    }
  }
  return result
}

/** Normalize a capability spelling (canonical name, legacy code or alias). */
export function normalizeCapability(value: CapabilityInput): CapabilityId {
  const raw = String(value).trim().toLowerCase().replace(/[\s_]+/g, "-")
  const canonical = CAPABILITY_ALIASES[raw]
  if (canonical) return canonical
  const padded = /^[0-9]{1,3}$/.test(raw) ? raw.padStart(3, "0") : raw
  const legacy = CAPABILITY_BY_CODE[padded as CapabilityCode]
  if (legacy) return legacy
  throw new AnalyticsError(ANALYTICS_ERRORS.CAPABILITY_UNKNOWN, {
    capability: value,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): CapabilityCode {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!.code
}

/**
 * Resolve a capability list to canonical names in declaration order.
 * `foundation` is always included; missing dependencies are a configuration
 * error, never silently inferred.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : []
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!selected.has(dependency)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

export function capabilityDefinition(capability: CapabilityInput) {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!
}

const PROPERTY_TYPES: EventPropertyType[] = ["string", "number", "boolean", "object", "array", "date"]

export function validateEventSchemaInput(input: DefineEventSchemaInput): string[] {
  const issues: string[] = []
  if (!input || typeof input !== "object") return ["Schéma absent."]
  if (typeof input.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(input.name)) {
    issues.push("name doit être un identifiant non vide (lettres, chiffres, ., _, -).")
  }
  if (input.version !== undefined && (!Number.isInteger(input.version) || input.version < 1)) {
    issues.push("version doit être un entier supérieur ou égal à 1.")
  }
  if (!input.properties || typeof input.properties !== "object" || Array.isArray(input.properties)) {
    issues.push("properties doit être un objet.")
  } else {
    for (const [key, property] of Object.entries(input.properties)) {
      if (!property || typeof property !== "object") {
        issues.push(`properties.${key} est invalide.`)
        continue
      }
      if (!PROPERTY_TYPES.includes(property.type)) {
        issues.push(`properties.${key}.type doit valoir ${PROPERTY_TYPES.join(", ")}.`)
      }
    }
  }
  for (const field of input.required ?? []) {
    if (!input.properties || !(field in input.properties)) {
      issues.push(`required référence un champ inconnu: ${field}.`)
    }
  }
  return issues
}

function validateEventSchemas(schemas: DefineEventSchemaInput[]): void {
  const issues: Array<{field: string; message: string}> = []
  const seen = new Set<string>()
  for (const [index, schema] of schemas.entries()) {
    for (const message of validateEventSchemaInput(schema)) {
      issues.push({field: `eventSchemas[${index}]`, message})
    }
    const key = `${schema?.name}@${schema?.version ?? 1}`
    if (seen.has(key)) issues.push({field: `eventSchemas[${index}]`, message: `Schéma dupliqué: ${key}`})
    seen.add(key)
  }
  if (issues.length) {
    throw new AnalyticsError(ANALYTICS_ERRORS.CONFIG_INVALID, {issues, hint: "Corrigez les schémas dans raiton-analytics.config.json."})
  }
}

function validateConfigValues(config: AnalyticsModuleConfig): void {
  const issues: Array<{field: string; message: string}> = []
  const checkPositive = (field: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) issues.push({field, message: "Doit être un nombre positif."})
  }
  const checkInteger = (field: string, value: number, min: number, max: number) => {
    if (!Number.isInteger(value) || value < min || value > max) issues.push({field, message: `Doit être un entier entre ${min} et ${max}.`})
  }
  checkPositive("ingestion.timestampToleranceSeconds", config.ingestion.timestampToleranceSeconds)
  if (!["reject", "clamp"].includes(config.ingestion.clockSkewPolicy)) {
    issues.push({field: "ingestion.clockSkewPolicy", message: "Valeur attendue: reject ou clamp."})
  }
  checkPositive("ingestion.dedupeWindowSeconds", config.ingestion.dedupeWindowSeconds)
  checkInteger("ingestion.batchSize", config.ingestion.batchSize, 1, 10_000)
  checkInteger("ingestion.maxEventBytes", config.ingestion.maxEventBytes, 1, 10 * 1024 * 1024)
  if (!["server", "client"].includes(config.ingestion.defaultSource)) {
    issues.push({field: "ingestion.defaultSource", message: "Valeur attendue: server ou client."})
  }
  if (!["merge", "separate"].includes(config.identity.aliasPolicy)) {
    issues.push({field: "identity.aliasPolicy", message: "Valeur attendue: merge ou separate."})
  }
  checkPositive("identity.sessionTimeoutSeconds", config.identity.sessionTimeoutSeconds)
  checkPositive("funnels.defaultWindowSeconds", config.funnels.defaultWindowSeconds)
  checkInteger("funnels.maxSteps", config.funnels.maxSteps, 1, 100)
  if (!["day", "week"].includes(config.retention.period)) {
    issues.push({field: "retention.period", message: "Valeur attendue: day ou week."})
  }
  checkInteger("retention.periods", config.retention.periods, 1, 365)
  checkPositive("retention.cleanupAfterDays", config.retention.cleanupAfterDays)
  checkInteger("cohorts.quota", config.cohorts.quota, 1, 1_000_000)
  if (!Number.isFinite(config.cohorts.sampleRate) || config.cohorts.sampleRate <= 0 || config.cohorts.sampleRate > 1) {
    issues.push({field: "cohorts.sampleRate", message: "Doit être un nombre entre 0 (exclu) et 1."})
  }
  checkInteger("cohorts.maxExportSize", config.cohorts.maxExportSize, 1, 1_000_000)
  checkInteger("destinations.maxAttempts", config.destinations.maxAttempts, 1, 20)
  if (!Number.isFinite(config.destinations.backoffMs) || config.destinations.backoffMs < 0) {
    issues.push({field: "destinations.backoffMs", message: "Doit être un nombre positif ou nul."})
  }
  checkPositive("destinations.timeoutMs", config.destinations.timeoutMs)
  checkInteger("destinations.batchSize", config.destinations.batchSize, 1, 100_000)
  if (!config.privacy.defaultPurpose) issues.push({field: "privacy.defaultPurpose", message: "Doit être non vide."})
  if (!["reject", "minimize", "off"].includes(config.privacy.consentPolicy)) {
    issues.push({field: "privacy.consentPolicy", message: "Valeur attendue: reject, minimize ou off."})
  }
  if (!Array.isArray(config.privacy.piiFields)) {
    issues.push({field: "privacy.piiFields", message: "Doit être un tableau."})
  }
  if (!config.privacy.anonymizeSalt) issues.push({field: "privacy.anonymizeSalt", message: "Doit être non vide."})
  if (!["postgres", "mysql", "sqlite"].includes(config.persistence.dialect)) {
    issues.push({field: "persistence.dialect", message: "Valeur attendue: postgres, mysql ou sqlite."})
  }
  if (!["row", "schema", "database"].includes(config.persistence.strategy)) {
    issues.push({field: "persistence.strategy", message: "Valeur attendue: row, schema ou database."})
  }
  if (config.persistence.orm && !["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"].includes(config.persistence.orm)) {
    issues.push({field: "persistence.orm", message: "ORM inconnu."})
  }
  checkInteger("quotas.maxEvents", config.quotas.maxEvents, 1, Number.MAX_SAFE_INTEGER)
  for (const field of ["maxEventsPerTenant", "maxEventsPerOrganization"] as const) {
    const value = config.quotas[field]
    if (value !== null && (!Number.isInteger(value) || value < 1)) {
      issues.push({field: `quotas.${field}`, message: "Doit être un entier positif ou null."})
    }
  }
  checkInteger("quotas.maxExports", config.quotas.maxExports, 1, Number.MAX_SAFE_INTEGER)
  if (!config.secrets.signingKeyEnv) issues.push({field: "secrets.signingKeyEnv", message: "Doit être non vide."})
  if (!config.secrets.encryptionKeyEnv) issues.push({field: "secrets.encryptionKeyEnv", message: "Doit être non vide."})
  if (issues.length) {
    throw new AnalyticsError(ANALYTICS_ERRORS.CONFIG_INVALID, {
      issues,
      hint: "Corrigez les champs signalés dans raiton-analytics.config.json.",
    })
  }
}

export function resolveAnalyticsConfig(input: AnalyticsModuleConfigInput = {}): AnalyticsModuleConfig {
  const capabilities = resolveCapabilities(input.capabilities ?? DEFAULT_ANALYTICS_CONFIG.capabilities)
  const config: AnalyticsModuleConfig = {
    capabilities,
    multiTenant: input.multiTenant ?? DEFAULT_ANALYTICS_CONFIG.multiTenant,
    eventSchemas: input.eventSchemas ?? DEFAULT_ANALYTICS_CONFIG.eventSchemas,
    ingestion: mergeDefined(DEFAULT_ANALYTICS_CONFIG.ingestion, input.ingestion),
    identity: mergeDefined(DEFAULT_ANALYTICS_CONFIG.identity, input.identity),
    funnels: mergeDefined(DEFAULT_ANALYTICS_CONFIG.funnels, input.funnels),
    retention: mergeDefined(DEFAULT_ANALYTICS_CONFIG.retention, input.retention),
    cohorts: mergeDefined(DEFAULT_ANALYTICS_CONFIG.cohorts, input.cohorts),
    destinations: mergeDefined(DEFAULT_ANALYTICS_CONFIG.destinations, input.destinations),
    privacy: mergeDefined(DEFAULT_ANALYTICS_CONFIG.privacy, input.privacy),
    secrets: mergeDefined(DEFAULT_ANALYTICS_CONFIG.secrets, input.secrets),
    persistence: mergeDefined(DEFAULT_ANALYTICS_CONFIG.persistence, input.persistence),
    observability: mergeDefined(DEFAULT_ANALYTICS_CONFIG.observability, input.observability),
    quotas: mergeDefined(DEFAULT_ANALYTICS_CONFIG.quotas, input.quotas),
  }
  validateConfigValues(config)
  validateEventSchemas(config.eventSchemas)
  return config
}

export function validateAnalyticsSecrets(config: AnalyticsModuleConfig, env: NodeJS.ProcessEnv = process.env): void {
  const missing: Array<{name: string; description: string}> = []
  if (!env[config.secrets.signingKeyEnv]) {
    missing.push({name: config.secrets.signingKeyEnv, description: "Clé de signature des preuves et audits."})
  }
  if (!env[config.secrets.encryptionKeyEnv]) {
    missing.push({name: config.secrets.encryptionKeyEnv, description: "Clé de chiffrement des données sensibles."})
  }
  if (missing.length) {
    throw new AnalyticsError(ANALYTICS_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

export function validateCapabilityComposition(config: AnalyticsModuleConfig): void {
  for (const capability of config.capabilities) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!config.capabilities.includes(dependency)) {
        throw new AnalyticsError(ANALYTICS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
}

export function configPath(workdir: string): string | null {
  for (const stem of MODULE_CONFIG_STEMS) {
    const target = path.join(workdir, stem)
    if (fs.existsSync(target)) return target
  }
  return null
}

export async function loadModuleConfig(workdir: string): Promise<AnalyticsModuleConfigInput | null> {
  const file = configPath(workdir)
  if (!file) return null
  if (file.endsWith(".json")) {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as AnalyticsModuleConfigInput
  }
  const module = await import(pathToFileURL(file).href)
  const value = module?.default ?? module
  return value && typeof value === "object" ? value as AnalyticsModuleConfigInput : null
}

export function writeModuleConfig(workdir: string, config: AnalyticsModuleConfigInput, force = false): string {
  const existing = configPath(workdir)
  if (existing && !force) {
    throw new AnalyticsError(ANALYTICS_ERRORS.IDEMPOTENCY_CONFLICT, {
      file: path.relative(workdir, existing),
      hint: "Utilisez --force ou --yes pour fusionner la configuration existante.",
    })
  }
  const target = path.join(workdir, CONFIG_FILE)
  fs.writeFileSync(target, JSON.stringify(config, null, 2) + "\n", "utf-8")
  return target
}

export const loadAnalyticsConfig = loadModuleConfig
export const writeAnalyticsConfig = writeModuleConfig
