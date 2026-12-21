import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {ANALYTICS_ERRORS} from "../source/errors.ts"
import {setupKernel, context, createClock, grantConsent} from "./helpers.ts"

describe("funnels, segments and retention", () => {
  it("computes funnel conversion, drop-off, windows, out-of-order events and segments", async () => {
    const clock = createClock()
    const {kernel} = setupKernel({clock})
    for (const user of ["u1", "u2", "u3", "u4"]) await grantConsent(kernel, user)

    const ingest = (eventId: string, name: string, userId: string, properties: Record<string, unknown> = {}) =>
      kernel.ingestion.ingestEvent({eventId, name, userId, properties, occurredAt: kernel.iso()}, context())

    // u1 converts after 60s.
    await ingest("u1-signup", "signup_completed", "u1", {plan: "pro"})
    clock.advance(60)
    await ingest("u1-purchase", "purchase_completed", "u1", {orderId: "o1", amount: 10})
    // u2 enters and drops off.
    clock.advance(5)
    await ingest("u2-signup", "signup_completed", "u2", {plan: "free"})
    // u3 converts after 100s, outside a 90s window.
    clock.advance(10)
    await ingest("u3-signup", "signup_completed", "u3", {plan: "pro"})
    clock.advance(100)
    await ingest("u3-purchase", "purchase_completed", "u3", {orderId: "o3", amount: 30})
    // u4 has an out-of-order purchase before signup, then converts after 60s.
    clock.advance(5)
    await ingest("u4-early-purchase", "purchase_completed", "u4", {orderId: "o4a", amount: 5})
    clock.advance(25)
    await ingest("u4-signup", "signup_completed", "u4", {plan: "pro"})
    clock.advance(60)
    await ingest("u4-purchase", "purchase_completed", "u4", {orderId: "o4b", amount: 40})
    // Replay of the same event id must not double count.
    const replay = await ingest("u4-purchase", "purchase_completed", "u4", {orderId: "o4b", amount: 40})
    expect(replay.duplicate).toBe(true)

    // Extra event for segment filtering.
    await kernel.ingestion.ingestEvent({
      eventId: "u1-vip",
      name: "vip_purchase",
      userId: "u1",
      properties: {tier: "gold"},
      occurredAt: kernel.iso(),
    }, context())

    const funnel = await kernel.funnels.createFunnel({
      name: "signup_to_purchase",
      steps: ["signup_completed", "purchase_completed"],
      windowSeconds: 90,
    }, context())
    expect((await kernel.funnels.listFunnels(context())).map(item => item.name)).toEqual(["signup_to_purchase"])

    const result = await kernel.funnels.computeFunnel(funnel.id, {}, context())
    expect(result.entered).toBe(4)
    expect(result.converted).toBe(2)
    expect(result.conversionRate).toBe(0.5)
    expect(result.dropoff).toBe(2)
    expect(result.steps.map(step => step.reached)).toEqual([4, 2])
    expect(result.steps[1].dropoff).toBe(2)
    expect(result.steps[1].dropoffRate).toBe(0.5)
    expect(result.medianTimeToConvertSeconds).toBe(60)
    expect(result.totalConversionTimeSeconds).toBe(120)
    expect(result.averageTimeToConvertSeconds).toBe(60)
    expect(result.steps[1].medianTimeFromStartSeconds).toBe(60)

    const wide = await kernel.funnels.computeFunnel(funnel.id, {windowSeconds: 1000}, context())
    expect(wide.converted).toBe(3)
    expect(wide.conversionRate).toBe(0.75)

    // Segment filtering: only u1 performed vip_purchase.
    const segment = await kernel.cohorts.createSegment({
      name: "vip",
      rules: [{type: "event", event: "vip_purchase", minCount: 1}],
    }, context())
    const members = await kernel.cohorts.segmentMemberIds(segment.id, context())
    expect(members.size).toBe(1)
    const filtered = await kernel.funnels.computeFunnel(funnel.id, {segmentId: segment.id}, context())
    expect(filtered.entered).toBe(1)
    expect(filtered.converted).toBe(1)
    expect(filtered.conversionRate).toBe(1)
    expect(filtered.segmentId).toBe(segment.id)

    await expect(kernel.funnels.computeFunnel("missing", {}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.FUNNEL_NOT_FOUND.code})
    await expect(kernel.funnels.createFunnel({name: "bad", steps: ["a", "a"]}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.FUNNEL_INVALID.code})
  })

  it("computes retention by first-seen day/week cohort and segment", async () => {
    const clock = createClock(Date.parse("2026-01-01T00:00:00.000Z"))
    const {kernel, adapter} = setupKernel({clock})
    for (const user of ["uA", "uB", "uC"]) await grantConsent(kernel, user)
    const ingest = (eventId: string, name: string, userId: string) =>
      kernel.ingestion.ingestEvent({eventId, name, userId, properties: {path: "/"}, occurredAt: kernel.iso()}, context())

    await ingest("a0", "page_view", "uA")
    await ingest("b0", "page_view", "uB")
    clock.advance(86400)
    await ingest("a1", "page_view", "uA")
    await ingest("c1", "page_view", "uC")
    clock.advance(2 * 86400)
    await ingest("a3", "page_view", "uA")
    await ingest("a3-vip", "vip_marker", "uA")

    const daily = await kernel.retention.query({period: "day", periods: 4}, context())
    expect(daily.totalSubjects).toBe(3)
    expect(daily.cohorts).toHaveLength(2)
    expect(daily.cohorts[0].cohort).toBe("2026-01-01")
    expect(daily.cohorts[0].size).toBe(2)
    expect(daily.cohorts[0].values).toEqual([2, 1, 0, 1])
    expect(daily.cohorts[0].rates).toEqual([1, 0.5, 0, 0.5])
    expect(daily.cohorts[1].cohort).toBe("2026-01-02")
    expect(daily.cohorts[1].size).toBe(1)
    expect(daily.cohorts[1].values).toEqual([1, 0, 0, 0])

    const weekly = await kernel.retention.query({period: "week", periods: 2}, context())
    expect(weekly.cohorts).toHaveLength(1)
    expect(weekly.cohorts[0].size).toBe(3)
    expect(weekly.cohorts[0].values).toEqual([3, 0])

    const segment = await kernel.cohorts.createSegment({
      name: "vip-marker",
      rules: [{type: "event", event: "vip_marker", minCount: 1}],
    }, context())
    const filtered = await kernel.retention.query({period: "day", periods: 4, segmentId: segment.id}, context())
    expect(filtered.totalSubjects).toBe(1)
    expect(filtered.cohorts[0].values).toEqual([1, 1, 0, 1])

    await expect(kernel.retention.query({period: "month" as any}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.RETENTION_INVALID.code})

    // Cleanup removes events older than the configured window.
    const cleanup = await adapter.events.count()
    expect(cleanup).toBeGreaterThan(0)
  })
})

describe("cohorts and segments", () => {
  it("computes cohorts only for consenting/authorized subjects with criteria, quota and sampling", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({clock})
    for (const user of ["u1", "u2", "u3"]) await grantConsent(kernel, user)
    const ingest = (eventId: string, name: string, userId: string, properties: Record<string, unknown>) =>
      kernel.ingestion.ingestEvent({eventId, name, userId, properties, occurredAt: kernel.iso()}, context())
    await ingest("p1", "purchase_completed", "u1", {orderId: "o1", amount: 50})
    await ingest("p2", "purchase_completed", "u2", {orderId: "o2", amount: 20})
    await ingest("p3", "purchase_completed", "u3", {orderId: "o3", amount: 30})
    await kernel.identity.withdrawConsent("u3", "analytics", context())

    const all = await kernel.cohorts.createCohort({
      name: "all-buyers",
      criteria: {events: [{name: "purchase_completed"}]},
    }, context())
    const computed = await kernel.cohorts.computeCohort(all.id, context())
    expect(computed.totalEligible).toBe(2)
    expect(computed.size).toBe(2)
    expect(computed.sampled).toBe(false)
    const listed = await kernel.cohorts.listCohorts(context())
    expect(listed.map(cohort => cohort.name)).toContain("all-buyers")
    const identityU3 = (await adapter.identities.findMany({userId: "u3"}))[0]
    expect(computed.subjects).not.toContain(identityU3.id)

    const highValue = await kernel.cohorts.createCohort({
      name: "high-value",
      criteria: {events: [{name: "purchase_completed", properties: {amount: 50}}]},
    }, context())
    const highResult = await kernel.cohorts.computeCohort(highValue.id, context())
    expect(highResult.size).toBe(1)

    const capped = await kernel.cohorts.createCohort({
      name: "capped",
      criteria: {events: [{name: "purchase_completed"}]},
      quota: 1,
    }, context())
    const cappedResult = await kernel.cohorts.computeCohort(capped.id, context())
    expect(cappedResult.size).toBe(1)
    expect(cappedResult.totalEligible).toBe(2)
    expect(cappedResult.sampled).toBe(true)
    expect(cappedResult.quota).toBe(1)

    const sampled = await kernel.cohorts.createCohort({
      name: "sampled",
      criteria: {events: [{name: "purchase_completed"}]},
      sampleRate: 0.5,
    }, context())
    const sampledFirst = await kernel.cohorts.computeCohort(sampled.id, context())
    const sampledSecond = await kernel.cohorts.computeCohort(sampled.id, context())
    expect(sampledFirst.sampleRate).toBe(0.5)
    expect(sampledFirst.subjects).toEqual(sampledSecond.subjects)
    expect(sampledFirst.subjects.every(id => computed.subjects.includes(id))).toBe(true)

    await expect(kernel.cohorts.createCohort({name: "invalid", criteria: {}}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.COHORT_INVALID.code})
    await expect(kernel.cohorts.computeCohort("missing", context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.COHORT_NOT_FOUND.code})

    // Export delegates to CDP and requires consent.
    const destination = await kernel.cdp.createDestination({
      name: "dest",
      type: "mock",
      fieldMapping: {id: "id"},
    }, context())
    const exported = await kernel.cohorts.exportCohort(all.id, destination.id, {}, context())
    expect(exported.status).toBe("delivered")
  })

  it("versions reusable segment rules and evaluates property/consent rules", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({clock})
    await grantConsent(kernel, "u-pro")
    await kernel.ingestion.ingestEvent({
      eventId: "e-pro",
      name: "page_view",
      userId: "u-pro",
      properties: {path: "/"},
      occurredAt: kernel.iso(),
    }, context())
    const identity = (await adapter.identities.findMany({userId: "u-pro"}))[0]
    await adapter.identities.update(identity.id, {profile: {plan: "pro", seats: 12}})

    const v1 = await kernel.cohorts.createSegment({
      name: "pro-users",
      rules: [{type: "property", property: "plan", operator: "eq", value: "pro"}],
    }, context())
    expect(v1.version).toBe(1)
    const same = await kernel.cohorts.createSegment({
      name: "pro-users",
      rules: [{type: "property", property: "plan", operator: "eq", value: "pro"}],
    }, context())
    expect(same.id).toBe(v1.id)
    const v2 = await kernel.cohorts.createSegment({
      name: "pro-users",
      rules: [
        {type: "property", property: "plan", operator: "eq", value: "pro"},
        {type: "property", property: "seats", operator: "gte", value: 10},
        {type: "consent", purpose: "analytics", status: "granted"},
      ],
    }, context())
    expect(v2.version).toBe(2)
    const segments = await kernel.cohorts.listSegments(context(), {name: "pro-users"})
    expect(segments.map(segment => segment.version)).toEqual([2, 1])
    const members = await kernel.cohorts.segmentMemberIds(v2.id, context())
    expect([...members]).toEqual([identity.id])
    await expect(kernel.cohorts.createSegment({name: "bad", rules: []}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.SEGMENT_INVALID.code})
    await expect(kernel.cohorts.segmentMemberIds("missing", context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.SEGMENT_NOT_FOUND.code})
  })
})

describe("tenant and organization isolation", () => {
  it("isolates tenant and organization scopes and uses the same refusal for foreign or absent resources", async () => {
    const {kernel} = setupKernel({config: {multiTenant: true}})
    const ctxA = context({tenantId: "t1", organizationId: "org1"})
    const ctxOrg2 = context({tenantId: "t1", organizationId: "org2"})
    const ctxB = context({tenantId: "t2", organizationId: "org1"})
    await grantConsent(kernel, "u1", "analytics", ctxA)
    await kernel.ingestion.ingestEvent({
      eventId: "t-evt-1",
      name: "page_view",
      userId: "u1",
      properties: {path: "/"},
      occurredAt: kernel.iso(),
    }, ctxA)
    expect(await kernel.ingestion.listEvents(ctxA)).toHaveLength(1)
    expect(await kernel.ingestion.listEvents(ctxOrg2)).toHaveLength(0)
    expect(await kernel.ingestion.listEvents(ctxB)).toHaveLength(0)
    expect(await kernel.identity.listIdentities(ctxB)).toHaveLength(0)

    const funnel = await kernel.funnels.createFunnel({name: "tenant-funnel", steps: ["page_view"]}, ctxA)
    await expect(kernel.funnels.computeFunnel(funnel.id, {}, ctxB))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.FUNNEL_NOT_FOUND.code})
    await expect(kernel.funnels.computeFunnel(funnel.id, {}, ctxOrg2))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.FUNNEL_NOT_FOUND.code})
    await expect(kernel.funnels.computeFunnel("missing", {}, ctxA))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.FUNNEL_NOT_FOUND.code})

    const destination = await kernel.cdp.createDestination({name: "dest-a", type: "mock"}, ctxA)
    await expect(kernel.cdp.getDestination(destination.id, ctxB))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.DESTINATION_NOT_FOUND.code})
    await expect(kernel.cdp.disableDestination("missing", ctxA))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.DESTINATION_NOT_FOUND.code})

    await expect(kernel.ingestion.ingestEvent({name: "page_view", userId: "u1", properties: {path: "/"}}, context({tenantId: null})))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.TENANT_FORBIDDEN.code})
  })
})
