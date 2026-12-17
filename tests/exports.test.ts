import {describe, expect, it} from "bun:test"
import * as pkg from "../source/index.ts"

describe("@raiton/analytics public surface", () => {
  it("exposes the package barrel", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/analytics")
  })

  it("declares its manifest name and entry point", async () => {
    const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
    expect(manifest.name).toBe("@raiton/analytics")
    expect(manifest.main).toBe("./source/index.ts")
  })
})
