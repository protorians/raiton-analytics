import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {ANALYTICS_ERRORS} from "../source/errors.ts"
import {setupKernel, context, createClock, grantConsent} from "./helpers.ts"

async function seedBuyers(kernel: any, adapter: any, users = ["u1", "u2"]) {
  for (const [index, user] of users.entries()) {
    await grantConsent(kernel, user)
    await kernel.ingestion.ingestEvent({
      eventId: `${user}-buy`,
      name: "purchase_completed",
      userId: user,
      properties: {orderId: `o-${index}`, amount: 10 + index},
      occurredAt: kernel.iso(),
    }, context())
    const identity = (await adapter.identities.findMany({userId: user}))[0]
    await adapter.identities.update(identity.id, {profile: {email: `${user}@example.com`, plan: index === 0 ? "pro" : "free"}})
  }
  const cohort = await kernel.cohorts.createCohort({
    name: "buyers",
    criteria: {events: [{name: "purchase_completed"}]},
  }, context())
  const computed = await kernel.cohorts.computeCohort(cohort.id, context())
  return {cohort: computed}
}

describe("CDP destinations and exports", () => {
  it("exports cohort with field mapping, consent check and idempotence", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({clock})
    const {cohort} = await seedBuyers(kernel, adapter)
    const delivered: unknown[][] = []
    kernel.cdp.registerTransport("mock", ({records}) => { delivered.push(records) })
    const destination = await kernel.cdp.createDestination({
      name: "mock-crm",
      type: "mock",
      fieldMapping: {id: "id", plan: "plan", "$subjectId": "subjectId"},
      consentPurpose: "analytics",
      legalBasis: "consent",
    }, context())
    expect(destination.enabled).toBe(true)
    expect((await kernel.cdp.listDestinations(context())).map(item => item.name)).toEqual(["mock-crm"])
    expect(kernel.events.published().some(event => event.name === "analytics.destination.created")).toBe(true)

    const first = await kernel.cdp.exportCohort(cohort.cohortId, destination.id, {idempotencyKey: "cohort-export-1"}, context())
    expect(first.status).toBe("delivered")
    expect(first.idempotent).toBe(false)
    expect(first.recordCount).toBe(2)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toHaveLength(2)
    for (const record of delivered[0] as Array<Record<string, unknown>>) {
      expect(record.id).toBeTruthy()
      expect(record.plan).toBeTruthy()
      expect(record.email).toBeUndefined()
    }
    const replay = await kernel.cdp.exportCohort(cohort.cohortId, destination.id, {idempotencyKey: "cohort-export-1"}, context())
    expect(replay.idempotent).toBe(true)
    expect(replay.deliveryLog.id).toBe(first.deliveryLog.id)
    expect(delivered).toHaveLength(1)
    const logs = await kernel.cdp.listDeliveries(context(), {destinationId: destination.id})
    expect(logs).toHaveLength(1)
    expect(logs[0].status).toBe("delivered")
    expect(logs[0].payloadHash).toBeTruthy()
  })

  it("blocks unauthorized PII mapping and allows explicitly declared PII", async () => {
    const {kernel, adapter} = setupKernel()
    const {cohort} = await seedBuyers(kernel, adapter)
    const delivered: unknown[][] = []
    kernel.cdp.registerTransport("mock", ({records}) => { delivered.push(records) })
    const blockedDestination = await kernel.cdp.createDestination({
      name: "pii-blocked",
      type: "mock",
      fieldMapping: {id: "id", email: "email"},
    }, context())
    await expect(kernel.cdp.exportCohort(cohort.cohortId, blockedDestination.id, {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.PII_BLOCKED.code})
    expect(delivered).toHaveLength(0)

    const allowedDestination = await kernel.cdp.createDestination({
      name: "pii-allowed",
      type: "mock",
      fieldMapping: {id: "id", email: "email"},
      piiAllowed: ["email"],
    }, context())
    const allowed = await kernel.cdp.exportCohort(cohort.cohortId, allowedDestination.id, {}, context())
    expect(allowed.recordCount).toBe(2)
    expect((delivered[0] as Array<Record<string, unknown>>).every(record => typeof record.email === "string")).toBe(true)
  })

  it("minimizes PII on event exports and blocks explicit unauthorized mapping", async () => {
    const {kernel} = setupKernel()
    await grantConsent(kernel, "u-events")
    await kernel.ingestion.ingestEvent({
      eventId: "evt-pii-1",
      name: "page_view",
      userId: "u-events",
      properties: {path: "/pricing", email: "secret@example.com", token: "abc"},
      occurredAt: kernel.iso(),
    }, context())
    const delivered: unknown[][] = []
    kernel.cdp.registerTransport("mock", ({records}) => { delivered.push(records) })
    const destination = await kernel.cdp.createDestination({
      name: "events-dest",
      type: "mock",
      fieldMapping: {name: "eventName", "properties.path": "path", occurredAt: "occurredAt"},
    }, context())
    const exported = await kernel.cdp.exportEvents({destinationId: destination.id, names: ["page_view"]}, context())
    expect(exported.recordCount).toBe(1)
    expect(delivered[0]).toEqual([{eventName: "page_view", path: "/pricing", occurredAt: kernel.iso()}])

    const blocked = await kernel.cdp.createDestination({
      name: "events-pii",
      type: "mock",
      fieldMapping: {id: "identityId", email: "properties.email"},
    }, context())
    await expect(kernel.cdp.exportEvents({destinationId: blocked.id, names: ["page_view"]}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.PII_BLOCKED.code})
    const allowed = await kernel.cdp.createDestination({
      name: "events-pii-allowed",
      type: "mock",
      fieldMapping: {id: "identityId", email: "properties.email"},
      piiAllowed: ["email"],
    }, context())
    const ok = await kernel.cdp.exportEvents({destinationId: allowed.id, names: ["page_view"]}, context())
    expect(ok.recordCount).toBe(1)
  })

  it("retries failed deliveries, exposes failures and never fakes success for webhooks", async () => {
    const {kernel, adapter} = setupKernel()
    const {cohort} = await seedBuyers(kernel, adapter)
    const retryDestination = await kernel.cdp.createDestination({
      name: "retry-dest",
      type: "mock",
      config: {failAttempts: 2},
      fieldMapping: {id: "id"},
    }, context())
    const exported = await kernel.cdp.exportCohort(cohort.cohortId, retryDestination.id, {}, context())
    expect(exported.attempts).toBe(3)
    expect(exported.deliveryLog.status).toBe("delivered")
    expect(exported.deliveryLog.attempts).toBe(3)
    const refreshed = await kernel.cdp.getDestination(retryDestination.id, context())
    expect(refreshed.failures).toBe(2)
    expect(refreshed.deliveries).toBe(1)
    expect(kernel.metrics.snapshot().destinations[retryDestination.id].retries).toBe(2)

    const failing = await kernel.cdp.createDestination({
      name: "always-fail",
      type: "mock",
      config: {alwaysFail: true},
      fieldMapping: {id: "id"},
    }, context())
    const error = await kernel.cdp.exportCohort(cohort.cohortId, failing.id, {idempotencyKey: "fail-1"}, context()).catch(e => e)
    expect(error.code).toBe(ANALYTICS_ERRORS.EXPORT_FAILED.code)
    expect(error.details.attempts).toBe(3)
    expect(error.details.deliveryLog.status).toBe("failed")
    const failedLogs = await kernel.cdp.listDeliveries(context(), {destinationId: failing.id, status: "failed"})
    expect(failedLogs).toHaveLength(1)
    expect(failedLogs[0].error).toContain("échec")
    expect(kernel.events.published().some(event => event.name === "analytics.export.failed")).toBe(true)
    const failedDestination = await kernel.cdp.getDestination(failing.id, context())
    expect(failedDestination.failures).toBe(3)

    const webhook = await kernel.cdp.createDestination({
      name: "webhook-no-transport",
      type: "webhook",
      fieldMapping: {id: "id"},
    }, context())
    await expect(kernel.cdp.exportCohort(cohort.cohortId, webhook.id, {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.EXPORT_FAILED.code})

    const disabled = await kernel.cdp.disableDestination(retryDestination.id, context())
    expect(disabled.enabled).toBe(false)
    expect(disabled.status).toBe("disabled")
    await expect(kernel.cdp.exportCohort(cohort.cohortId, retryDestination.id, {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.DESTINATION_DISABLED.code})
  })

  it("excludes withdrawn consent subjects and refuses export without consent or legal basis", async () => {
    const {kernel, adapter} = setupKernel()
    const {cohort} = await seedBuyers(kernel, adapter)
    const delivered: unknown[][] = []
    kernel.cdp.registerTransport("mock", ({records}) => { delivered.push(records) })
    const destination = await kernel.cdp.createDestination({
      name: "consent-dest",
      type: "mock",
      fieldMapping: {id: "id"},
      consentPurpose: "analytics",
      legalBasis: "consent",
    }, context())
    await kernel.identity.withdrawConsent("u2", "analytics", context())
    const partial = await kernel.cdp.exportCohort(cohort.cohortId, destination.id, {}, context())
    expect(partial.recordCount).toBe(1)
    expect(delivered[0]).toHaveLength(1)

    await kernel.identity.withdrawConsent("u1", "analytics", context())
    await expect(kernel.cdp.exportCohort(cohort.cohortId, destination.id, {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.CONSENT_REQUIRED.code})

    const marketing = await kernel.cdp.createDestination({
      name: "marketing-dest",
      type: "mock",
      fieldMapping: {id: "id"},
      consentPurpose: "marketing",
      legalBasis: "consent",
    }, context())
    await grantConsent(kernel, "u1", "analytics")
    await expect(kernel.cdp.exportCohort(cohort.cohortId, marketing.id, {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.CONSENT_REQUIRED.code})
    await expect(kernel.cdp.createDestination({name: "bad", type: "nope" as any}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.DESTINATION_INVALID.code})
  })
})

describe("privacy deletion, anonymization and governance hooks", () => {
  it("deletes subject data with proof, audit, compliance evidence, destination notification and blocks future ingestion", async () => {
    const dsr: any[] = []
    const withdrawnNotifications: any[] = []
    const {kernel, adapter} = setupKernel({
      hooks: {
        compliance: {dsr: entry => { dsr.push(entry) }},
        destinations: {onConsentWithdrawn: entry => { withdrawnNotifications.push(entry) }},
      },
    })
    await grantConsent(kernel, "u-delete")
    await kernel.ingestion.ingestEvent({
      eventId: "del-1",
      name: "page_view",
      userId: "u-delete",
      properties: {path: "/"},
      occurredAt: kernel.iso(),
    }, context())
    await kernel.ingestion.ingestEvent({
      eventId: "del-2",
      name: "page_view",
      userId: "u-delete",
      properties: {path: "/next"},
      occurredAt: kernel.iso(),
    }, context())
    const identity = (await adapter.identities.findMany({userId: "u-delete"}))[0]
    await adapter.identities.update(identity.id, {profile: {email: "delete@example.com"}})
    const cohort = await kernel.cohorts.createCohort({
      name: "deletable",
      criteria: {events: [{name: "page_view"}]},
    }, context())
    await kernel.cohorts.computeCohort(cohort.id, context())

    const proof = await kernel.privacy.deleteSubject("u-delete", context())
    expect(proof.action).toBe("delete")
    expect(proof.proofId).toBeTruthy()
    expect(proof.counts.events).toBe(2)
    expect(proof.counts.sessions).toBe(1)
    expect(proof.counts.cohortMemberships).toBe(1)
    expect(proof.counts.consents).toBeGreaterThan(0)
    expect(dsr).toHaveLength(1)
    expect(dsr[0].proofId).toBe(proof.proofId)
    expect(withdrawnNotifications.length).toBeGreaterThan(0)
    expect(await adapter.events.count()).toBe(0)
    expect(await adapter.sessions.count()).toBe(0)
    const cohortAfter = await kernel.cohorts.getCohort(cohort.id, context())
    expect(cohortAfter.subjects).toEqual([])
    expect(cohortAfter.size).toBe(0)
    const identityAfter = await adapter.identities.findById(identity.id)
    expect(identityAfter?.status).toBe("deleted")
    expect(identityAfter?.profile).toEqual({})
    expect(identityAfter?.userId).toBeNull()
    const audits = await adapter.audits.findMany()
    const deletionAudit = audits.find(entry => entry.action === "subject.delete")
    expect(deletionAudit?.metadata?.proofId).toBe(proof.proofId)
    expect(kernel.events.published().some(event => event.name === "analytics.subject.deleted")).toBe(true)

    await expect(kernel.ingestion.ingestEvent({
      eventId: "del-3",
      name: "page_view",
      userId: "u-delete",
      properties: {path: "/after"},
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.CONSENT_WITHDRAWN.code})
    expect(await adapter.events.count()).toBe(0)
  })

  it("anonymizes subject data with vault signature and keeps unlinkable events", async () => {
    const signed: unknown[] = []
    const {kernel, adapter} = setupKernel({
      hooks: {
        vault: {sign: value => { signed.push(value); return "signed-proof-signature" }},
      },
    })
    await grantConsent(kernel, "u-anon")
    await kernel.ingestion.ingestEvent({
      eventId: "anon-1",
      name: "identify",
      userId: "u-anon",
      properties: {email: "anon@example.com", plan: "pro"},
      occurredAt: kernel.iso(),
    }, context())
    const identity = (await adapter.identities.findMany({userId: "u-anon"}))[0]
    await adapter.identities.update(identity.id, {profile: {email: "anon@example.com"}})
    const cohort = await kernel.cohorts.createCohort({
      name: "anon-cohort",
      criteria: {events: [{name: "identify"}]},
    }, context())
    await kernel.cohorts.computeCohort(cohort.id, context())

    const proof = await kernel.privacy.anonymizeSubject("u-anon", context())
    expect(proof.action).toBe("anonymize")
    expect(proof.signature).toBe("signed-proof-signature")
    expect(signed.length).toBeGreaterThan(0)
    expect(proof.counts.events).toBe(1)
    const events = await adapter.events.findMany()
    expect(events).toHaveLength(1)
    expect(events[0].identityId.startsWith("anon_")).toBe(true)
    expect(events[0].properties).toEqual({plan: "pro"})
    expect(events[0].userId).toBeNull()
    expect(events[0].minimized).toBe(true)
    const identityAfter = await adapter.identities.findById(identity.id)
    expect(identityAfter?.status).toBe("anonymized")
    expect(identityAfter?.profile).toEqual({})
    expect(identityAfter?.aliases).toEqual([])
    const cohortAfter = await kernel.cohorts.getCohort(cohort.id, context())
    expect(cohortAfter.subjects).toEqual([])
    const audits = await adapter.audits.findMany()
    const anonymizeAudit = audits.find(entry => entry.action === "subject.anonymize")
    expect(anonymizeAudit?.metadata?.signature).toBe("signed-proof-signature")
    expect(JSON.stringify(anonymizeAudit?.metadata)).not.toContain("anon@example.com")
    expect(kernel.events.published().some(event => event.name === "analytics.subject.anonymized")).toBe(true)
  })

  it("publishes sanitized lifecycle events, signs audits and calls compliance/agents hooks", async () => {
    const evidence: any[] = []
    const published: any[] = []
    const {kernel} = setupKernel({
      hooks: {
        compliance: {evidence: entry => { evidence.push(entry) }},
        vault: {sign: () => "vault-signature"},
        agents: {resources: () => [{id: "analytics.funnel", scope: "analytics:read"}]},
      },
    })
    kernel.events.on(event => { published.push(event) })
    await grantConsent(kernel, "u-gov")
    await kernel.ingestion.ingestEvent({
      eventId: "gov-1",
      name: "identify",
      userId: "u-gov",
      properties: {email: "pii@example.com", token: "super-secret-token"},
      occurredAt: kernel.iso(),
    }, context({actorId: "actor-gov", correlationId: "corr-gov"}))
    const audit = await kernel.recordAudit("subject", "u-gov", "governance.check", "allowed", context({
      actorId: "actor-gov",
      correlationId: "corr-gov",
    }), {email: "pii@example.com", token: "super-secret-token", reason: "test"})
    expect(audit.metadata?.email).toBe("[redacted]")
    expect(audit.metadata?.token).toBe("[redacted]")
    expect(audit.metadata?.signature).toBe("vault-signature")
    expect(evidence.length).toBeGreaterThanOrEqual(1)
    expect(evidence.some(entry => entry.action === "governance.check")).toBe(true)
    expect(kernel.agentResources()).toHaveLength(1)
    const serialized = JSON.stringify(published)
    expect(serialized).not.toContain("super-secret-token")
    expect(serialized).not.toContain("pii@example.com")
    expect(published.some(event => event.name === "analytics.event.ingested")).toBe(true)
    expect(published.some(event => event.name === "analytics.audit.recorded")).toBe(true)
    const ingestedEvent = published.find(event => event.name === "analytics.event.ingested")
    expect(ingestedEvent.metadata.actorId).toBe("actor-gov")
    expect(ingestedEvent.metadata.correlationId).toBe("corr-gov")
    expect(ingestedEvent.payload.occurredAt).toBeTruthy()
  })
})
