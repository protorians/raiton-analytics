import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {ANALYTICS_ERRORS} from "../source/errors.ts"
import {setupKernel, context, grantConsent, createClock, schema} from "./helpers.ts"

describe("event schemas and ingestion", () => {
  it("declares versioned schemas and validates properties, types and required fields", async () => {
    const {kernel, adapter} = setupKernel({config: {capabilities: ["ingestion"]}})
    const v1 = await kernel.ingestion.defineSchema(schema("order_paid", {
      orderId: {type: "string", required: true},
      amount: {type: "number"},
    }), context())
    expect(v1.version).toBe(1)
    const v2 = await kernel.ingestion.defineSchema({
      name: "order_paid",
      version: 2,
      properties: {orderId: {type: "string"}, amount: {type: "number"}, currency: {type: "string"}},
      required: ["orderId", "amount", "currency"],
      allowAdditional: false,
    }, context())
    expect(v2.version).toBe(2)
    expect((await kernel.ingestion.listSchemas(context())).map(item => `${item.name}@${item.version}`)).toEqual(["order_paid@1", "order_paid@2"])

    const ok = await kernel.ingestion.ingestEvent({
      name: "order_paid",
      version: 1,
      eventId: "evt-1",
      properties: {orderId: "o-1", amount: 42},
      occurredAt: kernel.iso(),
    }, context())
    expect(ok.schemaVersion).toBe(1)

    await expect(kernel.ingestion.ingestEvent({
      name: "order_paid",
      version: 2,
      eventId: "evt-2",
      properties: {orderId: "o-2", amount: "not-a-number"},
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.EVENT_SCHEMA_INVALID.code})

    await expect(kernel.ingestion.ingestEvent({
      name: "order_paid",
      version: 2,
      eventId: "evt-3",
      properties: {orderId: "o-2", amount: 10, currency: "EUR", extra: true},
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.EVENT_SCHEMA_INVALID.code})

    await expect(kernel.ingestion.defineSchema(schema("order_paid", {other: {type: "string"}}, [], 1), context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.SCHEMA_CONFLICT.code})
    expect(await adapter.events.count()).toBe(1)
    const failed = await adapter.events.findMany({eventId: "evt-2"})
    expect(failed).toHaveLength(0)
  })

  it("requires declared schemas when requireSchema is enabled", async () => {
    const {kernel} = setupKernel({config: {capabilities: ["ingestion"], ingestion: {requireSchema: true}}})
    await expect(kernel.ingestion.ingestEvent({name: "undeclared", eventId: "e-1"}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.SCHEMA_NOT_FOUND.code})
  })

  it("deduplicates events by eventId within the window and tracks source/latency metrics", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({config: {capabilities: ["ingestion"]}, clock})
    const first = await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "same-id",
      properties: {path: "/home"},
      source: "client",
      occurredAt: kernel.iso(),
    }, context())
    expect(first.duplicate).toBe(false)
    expect(first.event.source).toBe("client")
    clock.advance(5)
    const replay = await kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "same-id",
      properties: {path: "/home"},
      source: "client",
      occurredAt: new Date(clock.value).toISOString(),
    }, context())
    expect(replay.duplicate).toBe(true)
    expect(replay.event.id).toBe(first.event.id)
    expect(await adapter.events.count()).toBe(1)
    const snapshot = kernel.metrics.snapshot()
    expect(snapshot.events.page_view.ingested).toBe(1)
    expect(snapshot.events.page_view.duplicates).toBe(1)
    expect(snapshot.events.page_view.totalLatencyMs).toBeGreaterThanOrEqual(0)
    expect(snapshot.events.page_view.lastLatencyMs).toBe(0)
  })

  it("applies reject and clamp timestamp policies for clock skew", async () => {
    const clock = createClock()
    const {kernel} = setupKernel({config: {capabilities: ["ingestion"]}, clock})
    const future = new Date(clock.value + 3600_000).toISOString()
    await expect(kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "skew-1",
      properties: {path: "/"},
      occurredAt: future,
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.EVENT_CLOCK_SKEW.code})
    expect(kernel.metrics.snapshot().events.page_view.rejected).toBe(1)

    const clampedSetup = setupKernel({
      config: {capabilities: ["ingestion"], ingestion: {clockSkewPolicy: "clamp", timestampToleranceSeconds: 60}},
      clock: createClock(),
    })
    const clamped = await clampedSetup.kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "skew-2",
      properties: {path: "/"},
      occurredAt: new Date(clampedSetup.clock.value + 3600_000).toISOString(),
    }, context())
    expect(clamped.timestampClamped).toBe(true)
    expect(clamped.event.timestampClamped).toBe(true)
    expect(clamped.event.occurredAt).toBe(clampedSetup.kernel.iso())
    expect(clamped.event.clientTimestamp).toBeDefined()
  })

  it("ingests batches atomically per event with stable rejection codes and no partial storage", async () => {
    const {kernel, adapter} = setupKernel({config: {capabilities: ["ingestion"], ingestion: {batchSize: 5}}})
    await kernel.ingestion.defineSchema(schema("signed_up", {plan: {type: "string"}}, ["plan"]), context())
    const now = kernel.iso()
    const batch = await kernel.ingestion.ingestBatch([
      {name: "signed_up", eventId: "b-1", properties: {plan: "free"}, occurredAt: now},
      {name: "signed_up", eventId: "b-2", properties: {}, occurredAt: now},
      {name: "signed_up", eventId: "b-3", properties: {plan: "pro"}, occurredAt: now},
      {name: "page_view", eventId: "b-4", properties: {path: "/"}, occurredAt: now},
    ], context())
    expect(batch.total).toBe(4)
    expect(batch.accepted).toHaveLength(3)
    expect(batch.rejected).toHaveLength(1)
    expect(batch.rejected[0].index).toBe(1)
    expect(batch.rejected[0].code).toBe(ANALYTICS_ERRORS.EVENT_SCHEMA_INVALID.code)
    expect(await adapter.events.count()).toBe(3)
    expect(await adapter.events.findMany({eventId: "b-2"})).toHaveLength(0)

    await expect(kernel.ingestion.ingestBatch(new Array(6).fill({name: "page_view"}), context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.VALIDATION_FAILED.code})
  })

  it("enforces event size and quotas with explicit dimensions", async () => {
    const {kernel, adapter} = setupKernel({
      config: {capabilities: ["ingestion"], ingestion: {maxEventBytes: 128}, quotas: {maxEvents: 2}},
    })
    await expect(kernel.ingestion.ingestEvent({
      name: "page_view",
      eventId: "large",
      properties: {path: "/" + "x".repeat(200)},
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.EVENT_TOO_LARGE.code})

    await kernel.ingestion.ingestEvent({name: "page_view", eventId: "q-1", properties: {path: "/"}, occurredAt: kernel.iso()}, context())
    await kernel.ingestion.ingestEvent({name: "page_view", eventId: "q-2", properties: {path: "/"}, occurredAt: kernel.iso()}, context())
    await expect(kernel.ingestion.ingestEvent({name: "page_view", eventId: "q-3", properties: {path: "/"}, occurredAt: kernel.iso()}, context()))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.QUOTA_EXCEEDED.code})
    expect(await adapter.events.count()).toBe(2)
    const error = await kernel.ingestion.ingestEvent({name: "page_view", eventId: "q-4", properties: {path: "/"}, occurredAt: kernel.iso()}, context()).catch(e => e)
    expect(error.details?.dimension).toBe("maxEvents")
  })

  it("rejects missing/withdrawn consent and minimizes PII when configured", async () => {
    const {kernel, adapter} = setupKernel({config: {capabilities: ["foundation", "ingestion", "identity", "privacy"]}})
    await expect(kernel.ingestion.ingestEvent({
      name: "identify",
      eventId: "c-1",
      properties: {email: "a@example.com"},
      userId: "u-consent",
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.CONSENT_REQUIRED.code})
    expect(await adapter.events.count()).toBe(0)
    expect(await adapter.identities.count()).toBe(0)

    await grantConsent(kernel, "u-consent")
    const accepted = await kernel.ingestion.ingestEvent({
      name: "identify",
      eventId: "c-2",
      properties: {email: "a@example.com"},
      userId: "u-consent",
      occurredAt: kernel.iso(),
    }, context())
    expect(accepted.event.properties.email).toBe("a@example.com")

    await kernel.identity.withdrawConsent("u-consent", "analytics", context())
    await expect(kernel.ingestion.ingestEvent({
      name: "identify",
      eventId: "c-3",
      properties: {email: "a@example.com"},
      userId: "u-consent",
      occurredAt: kernel.iso(),
    }, context())).rejects.toMatchObject({code: ANALYTICS_ERRORS.CONSENT_WITHDRAWN.code})
    expect(await adapter.events.count()).toBe(1)

    const minimizedSetup = setupKernel({
      config: {
        capabilities: ["foundation", "ingestion", "identity", "privacy"],
        privacy: {consentPolicy: "minimize"},
      },
    })
    const minimized = await minimizedSetup.kernel.ingestion.ingestEvent({
      name: "identify",
      eventId: "m-1",
      properties: {email: "secret@example.com", plan: "free"},
      userId: "u-min",
      occurredAt: minimizedSetup.kernel.iso(),
    }, context())
    expect(minimized.minimized).toBe(true)
    expect(minimized.event.properties).toEqual({plan: "free"})
  })

  it("notifies the flags exposure hook for flag exposure events", async () => {
    const exposures: any[] = []
    const {kernel} = setupKernel({
      config: {capabilities: ["ingestion"]},
      hooks: {flags: {exposure: entry => { exposures.push(entry) }}},
    })
    await kernel.ingestion.ingestEvent({
      name: "flag_exposure",
      eventId: "flag-1",
      properties: {flagKey: "new-checkout", variant: "b"},
      occurredAt: kernel.iso(),
    }, context())
    expect(exposures).toHaveLength(1)
    expect(exposures[0].flagKey).toBe("new-checkout")
    expect(exposures[0].subjectId).toBeTruthy()
  })

  it("consumes host events through the ingestEvent hook", async () => {
    const {kernel} = setupKernel({
      config: {capabilities: ["ingestion"]},
      hooks: {
        hostEvents: {
          ingestEvent: (event, ctx) => kernel.ingestion.ingestEvent({
            name: event.name,
            eventId: event.eventId,
            properties: event.properties,
            occurredAt: event.occurredAt,
          }, ctx),
        },
      },
    })
    const result = await kernel.ingestHostEvent({
      name: "page_view",
      eventId: "host-1",
      properties: {path: "/host"},
      occurredAt: kernel.iso(),
    }, context())
    expect(result.event.name).toBe("page_view")
    expect(result.event.correlationId).toBe("corr-1")
  })
})
