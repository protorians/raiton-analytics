import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import {
  CANONICAL_ENTITIES,
  DEFAULT_ARTIFACTS,
  GENERATOR_VERSION,
  MODEL_VERSION,
  entityForCapabilities,
  type CanonicalEntity,
  type CanonicalField,
  type EntityArtifact,
  type FieldType,
  type GeneratedFilePlan,
  type GenerationOptions,
  type GenerationPlan,
} from "./model.ts"
import {MANIFEST_FILE, resolveCapabilities} from "../config.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"

export {MANIFEST_FILE}

const GENERATED_START = "/* @raiton-analytics-generated:start */"
const GENERATED_END = "/* @raiton-analytics-generated:end */"
const EXTENSION_START = "// @raiton-analytics-extension:start"
const EXTENSION_END = "// @raiton-analytics-extension:end"

export interface PersistenceManifest {
  schemaVersion: number
  generatorVersion: string
  orm: GenerationOptions["orm"]
  dialect: GenerationOptions["dialect"]
  tablePrefix: string
  tenantStrategy: string
  capabilities: string[]
  entities: Array<{
    name: string
    table: string
    artifacts: EntityArtifact[]
    files: Array<{path: string; hash: string}>
  }>
  generatedAt: string
}

export interface ManifestReadResult {
  manifest: PersistenceManifest | null
  error?: string
}

function sha256(value: string): string {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`
}

function snake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase()
}

function typeScriptType(field: CanonicalField): string {
  switch (field.type) {
    case "number": return "number"
    case "boolean": return "boolean"
    case "json": return "unknown"
    default: return "string"
  }
}

function sqlType(field: CanonicalField, dialect: GenerationOptions["dialect"]): string {
  const map: Record<FieldType, Record<GenerationOptions["dialect"], string>> = {
    uuid: {postgres: "uuid", mysql: "char(36)", sqlite: "text"},
    string: {postgres: "varchar(255)", mysql: "varchar(255)", sqlite: "text"},
    text: {postgres: "text", mysql: "text", sqlite: "text"},
    number: {postgres: "numeric", mysql: "decimal", sqlite: "numeric"},
    boolean: {postgres: "boolean", mysql: "boolean", sqlite: "integer"},
    timestamp: {postgres: "timestamptz", mysql: "datetime(3)", sqlite: "text"},
    json: {postgres: "jsonb", mysql: "json", sqlite: "text"},
    enum: {postgres: "varchar(64)", mysql: "varchar(64)", sqlite: "text"},
  }
  return map[field.type][dialect]
}

function tableName(entity: CanonicalEntity, options: GenerationOptions): string {
  const prefix = options.tablePrefix ?? "analytics_"
  return `${prefix}${entity.table.replace(/^analytics_/, "")}`
}

function header(entity: CanonicalEntity, artifact: EntityArtifact, options: GenerationOptions): string {
  return [
    "/**",
    " * @raiton-analytics-generated",
    ` * artifact: ${artifact}`,
    ` * entity: ${entity.name}`,
    ` * capability: ${entity.capability}`,
    ` * orm: ${options.orm}`,
    ` * dialect: ${options.dialect}`,
    ` * schema-version: ${MODEL_VERSION}`,
    ` * generator-version: ${GENERATOR_VERSION}`,
    " */",
  ].join("\n")
}

function wrap(content: string): string {
  return `${content}\n${GENERATED_START}\n${EXTENSION_START}\n// Zone d'extension conservée lors des régénérations.\n${EXTENSION_END}\n${GENERATED_END}\n`
}

function prismaModel(entity: CanonicalEntity, options: GenerationOptions): string {
  const lines = [`model ${entity.name} {`]
  for (const field of entity.fields) {
    const type = field.type === "uuid" || field.type === "string" || field.type === "text" || field.type === "enum"
      ? "String"
      : field.type === "number" ? "Decimal"
        : field.type === "boolean" ? "Boolean"
          : field.type === "timestamp" ? "DateTime" : "Json"
    const attrs: string[] = []
    if (field.name === "id") attrs.push("@id", "@default(uuid())")
    if (field.unique) attrs.push("@unique")
    if (field.index) attrs.push("@index")
    const attr = attrs.length ? ` ${attrs.join(" ")}` : ""
    lines.push(`  ${snake(field.name).replace(/_([a-z])/g, (_, char) => char.toUpperCase())} ${type}${field.nullable ? "?" : ""}${attr}`)
  }
  lines.push(`  @@map("${tableName(entity, options)}")`)
  if (entity.constraints.length) lines.push(`  // constraints: ${entity.constraints.join(", ")}`)
  lines.push("}")
  return lines.join("\n")
}

function schemaBody(entity: CanonicalEntity, options: GenerationOptions): string {
  if (options.orm === "prisma") return prismaModel(entity, options)
  const columns = entity.fields.map(field =>
    `  ${snake(field.name)}: {type: "${sqlType(field, options.dialect)}"${field.nullable ? ", nullable: true" : ""}${field.unique ? ", unique: true" : ""}${field.reference ? `, references: "${field.reference}"` : ""}}`,
  ).join(",\n")
  return [
    `// Schema fragment for ${entity.name} (${options.orm}/${options.dialect}).`,
    `export const table = "${tableName(entity, options)}"`,
    "export const columns = {",
    columns,
    "}",
    `export const constraints = ${JSON.stringify(entity.constraints, null, 2)}`,
    `export const indexes = ${JSON.stringify(entity.indexes, null, 2)}`,
  ].join("\n")
}

function modelBody(entity: CanonicalEntity): string {
  const fields = entity.fields.map(field =>
    `  ${snake(field.name).replace(/_([a-z])/g, (_, char) => char.toUpperCase())}${field.nullable ? "?" : ""}: ${typeScriptType(field)}`,
  ).join("\n")
  return `export interface ${entity.name}Record {\n${fields}\n}`
}

function repositoryBody(entity: CanonicalEntity): string {
  const type = `${entity.name}Record`
  return [
    `import type {${type}} from "./model.ts"`,
    "",
    `export interface ${entity.name}Repository {`,
    `  findById(id: string): Promise<${type} | null>`,
    `  findOne(where: Partial<${type}>): Promise<${type} | null>`,
    `  findMany(where?: Partial<${type}>): Promise<${type}[]>`,
    `  count(where?: Partial<${type}>): Promise<number>`,
    `  create(data: Omit<${type}, "id" | "createdAt" | "updatedAt">): Promise<${type}>`,
    `  update(id: string, patch: Partial<${type}>): Promise<${type} | null>`,
    `  delete(id: string): Promise<boolean>`,
    `  clear(): Promise<void>`,
    `}`,
  ].join("\n")
}

function migrationBody(entity: CanonicalEntity, options: GenerationOptions): string {
  const table = tableName(entity, options)
  const columns = entity.fields.map(field => {
    const sql = sqlType(field, options.dialect)
    return `  ${snake(field.name)} ${sql}${field.name === "id" ? " PRIMARY KEY" : ""}${field.nullable ? "" : " NOT NULL"}${field.unique && field.name !== "id" ? " UNIQUE" : ""}`
  }).join(",\n")
  return `-- Migration for ${entity.name} (${options.orm}/${options.dialect})\nCREATE TABLE IF NOT EXISTS ${table} (\n${columns}\n);`
}

function adapterBody(entities: CanonicalEntity[]): string {
  const names = entities.map(entity => entity.name).join(", ")
  return [
    "/** Generated adapter skeleton. Bind each repository to your ORM client. */",
    `// Entities: ${names}`,
    "export function createAnalyticsAdapter(db: any) {",
    "  if (!db || typeof db.transaction !== \"function\") {",
    "    throw new Error(\"Un client transactionnel est requis pour l'adaptateur @raiton/analytics.\")",
    "  }",
    "  return {",
    "    name: \"generated\",",
    "    version: \"0.1.0-beta.1\",",
    "    capabilities: [\"foundation\", \"ingestion\", \"identity\", \"funnels\", \"retention\", \"cohorts\", \"cdp\", \"privacy\"],",
    "    transaction: (fn: any) => db.transaction(fn),",
    "  } as any",
    "}",
  ].join("\n")
}

function filePath(entity: CanonicalEntity, artifact: EntityArtifact, options: GenerationOptions): string {
  const base = path.join("source", "analytics", "persistence", options.orm)
  const file = snake(entity.name)
  switch (artifact) {
    case "schema": return path.join(base, "schema", `${file}.ts`)
    case "model": return path.join(base, "model", `${file}.ts`)
    case "repository": return path.join(base, "repositories", `${file}.repository.ts`)
    case "migration": return path.join(base, "migrations", `${file}.ts`)
    case "adapter": return path.join(base, "adapter.ts")
  }
}

function contentFor(entity: CanonicalEntity, artifact: EntityArtifact, options: GenerationOptions, entities: CanonicalEntity[]): string {
  const head = header(entity, artifact, options)
  switch (artifact) {
    case "schema": return wrap(`${head}\n${schemaBody(entity, options)}`)
    case "model": return wrap(`${head}\n${modelBody(entity)}`)
    case "repository": return wrap(`${head}\n${repositoryBody(entity)}`)
    case "migration": return wrap(`${head}\n${migrationBody(entity, options)}`)
    case "adapter": return wrap(`${head}\n${adapterBody(entities)}`)
  }
}

export function generationCatalog(capabilities?: string[], entityName?: string): Array<{
  capability: string
  entities: Array<{name: string; table: string; artifacts: EntityArtifact[]; dependencies: string[]}>
}> {
  const resolved = resolveCapabilities(capabilities ?? ["foundation", "ingestion"])
  const entities = (entityName ? entityForCapabilities(resolved).filter(entity => entity.name === entityName) : entityForCapabilities(resolved))
  const groups = new Map<string, Array<{name: string; table: string; artifacts: EntityArtifact[]; dependencies: string[]}>>()
  for (const entity of entities) {
    const list = groups.get(entity.capability) ?? []
    list.push({name: entity.name, table: entity.table, artifacts: [...DEFAULT_ARTIFACTS], dependencies: [...entity.dependencies]})
    groups.set(entity.capability, list)
  }
  return [...groups.entries()].map(([capability, list]) => ({capability, entities: list}))
}

export function buildPlan(options: GenerationOptions): GenerationPlan {
  const capabilities = resolveCapabilities(options.capabilities ?? ["foundation", "ingestion"])
  let entities = entityForCapabilities(capabilities)
  if (options.entities?.length) {
    const wanted = new Set(options.entities)
    entities = entities.filter(entity => wanted.has(entity.name))
  }
  const artifacts = options.artifacts?.length ? options.artifacts : DEFAULT_ARTIFACTS
  const tablePrefix = options.tablePrefix ?? "analytics_"
  const files: GeneratedFilePlan[] = []
  const seenAdapter = new Set<string>()
  for (const entity of entities) {
    for (const artifact of artifacts) {
      if (artifact === "adapter") {
        const relative = filePath(entity, artifact, options)
        if (seenAdapter.has(relative)) continue
        seenAdapter.add(relative)
      }
      const content = contentFor(entity, artifact, {...options, tablePrefix}, entities)
      files.push({
        path: filePath(entity, artifact, {...options, tablePrefix}),
        artifact,
        capability: entity.capability,
        entity: entity.name,
        content,
        hash: sha256(content),
        status: "create",
      })
    }
  }
  return {
    orm: options.orm,
    dialect: options.dialect,
    tablePrefix,
    capabilities,
    entities: entities.map(entity => entity.name),
    files,
  }
}

function existingFile(file: string): {hash: string; content: string} | null {
  if (!fs.existsSync(file)) return null
  return {hash: "", content: fs.readFileSync(file, "utf-8")}
}

function mergeExtension(existing: string, next: string): string {
  const start = existing.indexOf(EXTENSION_START)
  const end = existing.indexOf(EXTENSION_END)
  if (start < 0 || end < 0 || end < start) return next
  const zone = existing.slice(start, end + EXTENSION_END.length)
  const nextStart = next.indexOf(EXTENSION_START)
  const nextEnd = next.indexOf(EXTENSION_END)
  if (nextStart < 0 || nextEnd < 0) return next
  return `${next.slice(0, nextStart)}${zone}${next.slice(nextEnd + EXTENSION_END.length)}`
}

export function applyPlan(
  options: GenerationOptions,
  plan: GenerationPlan,
  dryRun = false,
): {applied: Array<{path: string; artifact: EntityArtifact}>; conflicts: Array<{path: string; reason: string}>} {
  const applied: Array<{path: string; artifact: EntityArtifact}> = []
  const conflicts: Array<{path: string; reason: string}> = []
  const manifestEntities = new Map<string, PersistenceManifest["entities"][number]>()
  for (const file of plan.files) {
    const absolute = path.join(options.workdir, file.path)
    const existing = existingFile(absolute)
    let content = file.content
    if (existing) {
      if (!existing.content.includes("@raiton-analytics-generated")) {
        conflicts.push({path: file.path, reason: "Fichier non marqué comme généré."})
        file.status = "conflict"
        continue
      }
      if (options.mode === "create") {
        file.status = "conflict"
        conflicts.push({path: file.path, reason: "Le fichier existe déjà."})
        continue
      }
      content = mergeExtension(existing.content, content)
      file.status = "update"
    } else {
      file.status = "create"
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(absolute), {recursive: true})
      fs.writeFileSync(absolute, content, "utf-8")
    }
    applied.push({path: file.path, artifact: file.artifact})
    const entry = manifestEntities.get(file.entity) ?? {
      name: file.entity,
      table: `analytics_${snake(file.entity)}`,
      artifacts: [],
      files: [],
    }
    if (!entry.artifacts.includes(file.artifact)) entry.artifacts.push(file.artifact)
    entry.files.push({path: file.path, hash: file.hash})
    manifestEntities.set(file.entity, entry)
  }
  if (!dryRun) {
    const manifest: PersistenceManifest = {
      schemaVersion: MODEL_VERSION,
      generatorVersion: GENERATOR_VERSION,
      orm: plan.orm,
      dialect: plan.dialect,
      tablePrefix: plan.tablePrefix,
      tenantStrategy: options.tenantStrategy ?? "row",
      capabilities: plan.capabilities,
      entities: [...manifestEntities.values()],
      generatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(options.workdir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n", "utf-8")
  }
  return {applied, conflicts}
}

export function readManifest(workdir: string): ManifestReadResult {
  const file = path.join(workdir, MANIFEST_FILE)
  if (!fs.existsSync(file)) return {manifest: null}
  try {
    return {manifest: JSON.parse(fs.readFileSync(file, "utf-8")) as PersistenceManifest}
  } catch (error: any) {
    return {manifest: null, error: error?.message ?? String(error)}
  }
}

export function checkAgainstManifest(workdir: string, orm: string): void {
  const {manifest, error} = readManifest(workdir)
  if (error) {
    throw new AnalyticsError(ANALYTICS_ERRORS.CONFIG_INVALID, {manifest: MANIFEST_FILE, message: error})
  }
  if (manifest && manifest.orm !== orm) {
    throw new AnalyticsError(ANALYTICS_ERRORS.CONFIG_INVALID, {
      field: "persistence.orm",
      configured: orm,
      manifest: manifest.orm,
      hint: "Alignez la configuration et le manifeste de persistance.",
    })
  }
}
