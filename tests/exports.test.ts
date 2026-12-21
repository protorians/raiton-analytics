import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"

const packageRoot = path.join(import.meta.dir, "..")

describe("@raiton/analytics public surface", () => {
  it("exposes the package barrel and version", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/analytics")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.1")
    expect(typeof pkg.createAnalyticsKernel).toBe("function")
    expect(pkg.MemoryAnalyticsAdapter).toBeDefined()
    expect(pkg.AnalyticsPlugin).toBeDefined()
    expect(pkg.AnalyticsError).toBeDefined()
    expect(pkg.ANALYTICS_EVENTS).toBeDefined()
    expect(pkg.AnalyticsCommand).toBeDefined()
    expect(pkg.AnalyticsCliService).toBeDefined()
  })

  it("declares its manifest name, version, bridge, CLI and bin", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/analytics")
    expect(manifest.version).toBe("0.1.0-beta.1")
    expect(manifest.main).toBe("./source/index.ts")
    expect(manifest.bin["raiton-analytics"]).toBe("source/bin/index.ts")
    expect(manifest.raiton?.artifacts).toBe("./source/artifacts.ts")
    expect(manifest.raiton?.cli).toBe("./main.console.ts")
    expect(manifest.dependencies.commander).toBe("^14.0.2")
    expect(manifest.peerDependencies["@raiton/flags"]).toBe("^0.1.0")
    expect(manifest.peerDependenciesMeta["@raiton/flags"].optional).toBe(true)
    expect(manifest.peerDependenciesMeta["@raiton/vault"].optional).toBe(true)
    expect(manifest.peerDependenciesMeta["@raiton/compliance"].optional).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "source/artifacts.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "main.console.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "source/bin/index.ts"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.fr.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.en.md"))).toBe(false)
    expect(fs.existsSync(path.join(packageRoot, "llms.txt"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "AGENTS.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.fr.md"))).toBe(true)
  })

  it("exposes mountable artifacts through the Artifact Bridge", () => {
    expect(artifacts.AnalyticsPlugin).toBeDefined()
    expect(typeof artifacts.analyticsHealth).toBe("function")
    expect(artifacts.AnalyticsController).toBeDefined()
    expect(artifacts.AnalyticsMaintenanceScheduler).toBeDefined()
    expect(artifacts.AnalyticsBatchProcessor).toBeDefined()
    expect(artifacts.AnalyticsExportProcessor).toBeDefined()
    expect(artifacts.AnalyticsPrivacyProcessor).toBeDefined()
    expect(artifacts.AnalyticsMcpServer).toBeDefined()
    expect(artifacts.AnalyticsGraphQLResolver).toBeDefined()
    expect(artifacts.ANALYTICS_EVENTS).toBeDefined()
    expect(artifacts.AnalyticsRuntime).toBeDefined()
    expect(artifacts.ANALYTICS_STUDIO_RESOURCES).toBeDefined()
  })

  it("is mountable by the Raiton bridge classifier", () => {
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "AnalyticsPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "AnalyticsController")?.kind).toBe("controller")
    expect(resolved.find(artifact => artifact.name === "AnalyticsMaintenanceScheduler")?.kind).toBe("scheduler")
    expect(resolved.find(artifact => artifact.name === "AnalyticsMcpServer")?.kind).toBe("mcp")
  })

  it("publishes export subpaths that resolve to files and lists published files", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    for (const target of Object.values(manifest.exports) as string[]) {
      if (target.includes("*")) continue
      expect(fs.existsSync(path.join(packageRoot, target))).toBe(true)
    }
    for (const file of manifest.files as string[]) {
      expect(fs.existsSync(path.join(packageRoot, file))).toBe(true)
    }
    for (const excluded of ["tests", "specs", ".specify", "node_modules"]) {
      expect((manifest.files as string[]).includes(excluded)).toBe(false)
    }
  })

  it("declares optional peer dependencies without static imports", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    const optionalPeers = Object.entries(manifest.peerDependenciesMeta as Record<string, {optional?: boolean}>)
      .filter(([, meta]) => meta.optional).map(([name]) => name)
    expect(optionalPeers).toContain("@raiton/ai")
    expect(optionalPeers).toContain("@raiton/agents")
    const sourceFiles = fs.readdirSync(path.join(packageRoot, "source"), {recursive: true})
      .filter((file): file is string => typeof file === "string" && file.endsWith(".ts"))
    for (const file of sourceFiles) {
      const content = fs.readFileSync(path.join(packageRoot, "source", file), "utf-8")
      expect(content).not.toMatch(/from\s+["']\.\.\/raiton-/)
      for (const peer of optionalPeers) {
        expect(content).not.toContain(`from "${peer}`)
        expect(content).not.toContain(`from '${peer}`)
      }
    }
  })
})
