import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {ANALYTICS_ERRORS} from "../source/errors.ts"
import {setupKernel, context, createClock, grantConsent} from "./helpers.ts"

describe("identities, aliases and sessions", () => {
  it("merges anonymous identity into identified identity and reassigns prior events by default", async () => {
    const {kernel, adapter} = setupKernel()
    await grantConsent(kernel, "anon-merge")
    const anon = await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "anon-evt-1",
      properties: {path: "/"},
      anonymousId: "anon-merge",
      occurredAt: kernel.iso(),
    }, context())
    const sourceId = anon.event.identityId
    expect((await adapter.identities.findById(sourceId))?.status).toBe("anonymous")

    const aliased = await kernel.identity.alias({anonymousId: "anon-merge", userId: "user-merge"}, context())
    expect(aliased.policy).toBe("merge")
    expect(aliased.reassignedEvents).toBe(1)
    expect(aliased.reassignedSessions).toBe(1)
    expect(aliased.identity.userId).toBe("user-merge")
    expect(aliased.identity.aliases).toContain("anon-merge")
    expect(aliased.source.status).toBe("merged")
    expect(aliased.source.mergedIntoId).toBe(aliased.identity.id)

    const events = await adapter.events.findMany()
    expect(events[0].identityId).toBe(aliased.identity.id)
    const profile = await kernel.identity.resolveProfile("user-merge", context())
    expect(profile.identity.id).toBe(aliased.identity.id)
    expect(profile.mergedFrom).toBe(sourceId)
    expect(profile.aliases).toContain("anon-merge")
    expect(profile.consents.length).toBe(1)
  })

  it("supports the separate alias policy without reassigning prior events", async () => {
    const {kernel, adapter} = setupKernel({config: {identity: {aliasPolicy: "separate"}}})
    await grantConsent(kernel, "anon-sep")
    const anon = await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "sep-evt-1",
      properties: {path: "/"},
      anonymousId: "anon-sep",
      occurredAt: kernel.iso(),
    }, context())
    const aliased = await kernel.identity.alias({anonymousId: "anon-sep", userId: "user-sep"}, context())
    expect(aliased.policy).toBe("separate")
    expect(aliased.reassignedEvents).toBe(0)
    expect(aliased.reassignedSessions).toBe(0)
    const events = await adapter.events.findMany()
    expect(events[0].identityId).toBe(anon.event.identityId)
    expect(aliased.identity.aliases).toContain("anon-sep")
  })

  it("refuses conflicting aliases and avoids revealing foreign identities", async () => {
    const {kernel} = setupKernel({config: {multiTenant: true}})
    const ctx = context({tenantId: "tenant-a"})
    await grantConsent(kernel, "anon-conflict", "analytics", ctx)
    await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "conf-evt-1",
      properties: {path: "/"},
      anonymousId: "anon-conflict",
      occurredAt: kernel.iso(),
    }, ctx)
    await kernel.identity.alias({anonymousId: "anon-conflict", userId: "user-one"}, ctx)
    await expect(kernel.identity.alias({anonymousId: "anon-conflict", userId: "user-two"}, ctx))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.IDENTITY_CONFLICT.code})
    await expect(kernel.identity.alias({anonymousId: "missing", userId: "user-x"}, ctx))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.IDENTITY_NOT_FOUND.code})

    const foreignCtx = context({tenantId: "tenant-b"})
    await expect(kernel.identity.resolveProfile("user-one", foreignCtx))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.IDENTITY_NOT_FOUND.code})
    await expect(kernel.identity.resolveProfile("user-one", context({tenantId: ""})))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.TENANT_FORBIDDEN.code})
    const listed = await kernel.identity.listIdentities(foreignCtx)
    expect(listed).toHaveLength(0)
  })

  it("starts, continues and closes sessions from events with the injected clock", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({config: {identity: {sessionTimeoutSeconds: 60}}, clock})
    await grantConsent(kernel, "u-session")
    const first = await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "s-1",
      properties: {path: "/"},
      userId: "u-session",
      occurredAt: kernel.iso(),
    }, context())
    expect(first.event.sessionId).toBeTruthy()
    let sessions = await kernel.identity.listSessions(context())
    expect(sessions).toHaveLength(1)
    expect(sessions[0].endedAt).toBeNull()
    expect(sessions[0].eventCount).toBe(1)

    clock.advance(30)
    await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "s-2",
      properties: {path: "/next"},
      userId: "u-session",
      occurredAt: kernel.iso(),
    }, context())
    sessions = await kernel.identity.listSessions(context())
    expect(sessions).toHaveLength(1)
    expect(sessions[0].eventCount).toBe(2)

    clock.advance(120)
    await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "s-3",
      properties: {path: "/late"},
      userId: "u-session",
      occurredAt: kernel.iso(),
    }, context())
    sessions = await kernel.identity.listSessions(context())
    expect(sessions).toHaveLength(2)
    expect(sessions[0].endedAt).toBeTruthy()
    expect(sessions[1].endedAt).toBeNull()
    const ended = await kernel.identity.endSession(sessions[1].id, context())
    expect(ended.endedAt).toBeTruthy()
    await expect(kernel.identity.endSession("missing", context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.SESSION_NOT_FOUND.code})
    expect(await adapter.sessions.count()).toBe(2)
  })

  it("records and withdraws consent per purpose with proof and timestamps", async () => {
    const encrypted: unknown[] = []
    const events: string[] = []
    const {kernel} = setupKernel({
      hooks: {
        vault: {encrypt: value => { encrypted.push(value); return {cipher: "vault", value} }},
      },
    })
    kernel.events.on(event => { events.push(event.name) })
    const consent = await kernel.identity.recordConsent({
      subjectId: "u-consent-2",
      purpose: "marketing",
      proof: {ip: "127.0.0.1", method: "click"},
      source: "banner",
    }, context())
    expect(consent.status).toBe("granted")
    expect(consent.purpose).toBe("marketing")
    expect(consent.grantedAt).toBeTruthy()
    expect(consent.proof).toEqual({cipher: "vault", value: {ip: "127.0.0.1", method: "click"}})
    expect(encrypted).toHaveLength(1)
    expect(events).toContain("analytics.consent.recorded")

    const withdrawn = await kernel.identity.withdrawConsent("u-consent-2", "marketing", context(), "user-request")
    expect(withdrawn.status).toBe("withdrawn")
    expect(withdrawn.withdrawnAt).toBeTruthy()
    expect(withdrawn.proof).toEqual({cipher: "vault", value: "user-request"})
    expect(events).toContain("analytics.consent.withdrawn")
    const listed = await kernel.identity.listConsents(context(), {purpose: "marketing"})
    expect(listed).toHaveLength(1)
    expect(listed[0].status).toBe("withdrawn")
    await expect(kernel.identity.recordConsent({subjectId: ""}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.VALIDATION_FAILED.code})
  })
})
