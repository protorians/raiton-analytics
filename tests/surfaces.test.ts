import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {validateContract} from "raiton/contracts"
import {
  CreateCohortCommand,
  CreateDestinationCommand,
  CreateFunnelCommand,
  DeleteSubjectCommand,
  HealthQuery,
  RetentionQuery,
  TrackEventCommand,
  TrackBatchCommand,
} from "../source/cqrs/contracts.ts"
import {
  BatchTrackBody,
  CreateCohortBody,
  CreateDestinationBody,
  DeclareSchemaBody,
  ExportCohortBody,
  PrivacySubjectBody,
  RecordConsentBody,
  TrackEventBody,
  ANALYTICS_HTTP_CONTRACTS,
} from "../source/http/contracts.ts"
import {AnalyticsController} from "../source/controllers/analytics.controller.ts"
import {AnalyticsMcpServer, ANALYTICS_MCP_TOOLS} from "../source/mcp/server.ts"
import {AnalyticsGraphQLResolver} from "../source/graphql/resolvers.ts"
import {ANALYTICS_AGENT_TOOLS} from "../source/agents/tools.ts"
import {ANALYTICS_STUDIO_RESOURCES} from "../source/studio/resources.ts"
import {ListSchemasHandler, TrackEventHandler, TrackBatchHandler} from "../source/cqrs/handlers.ts"
import {ANALYTICS_ERRORS} from "../source/errors.ts"
import {Tracked, trackedMetadata, trackedMethodProperties, Pii, piiProperties} from "../source/decorators.ts"
import {ANALYTICS_EVENTS} from "../source/events.ts"
import {setupKernel, context, grantConsent} from "./helpers.ts"

describe("schema-first contracts", () => {
  it("validates CQRS command and query payloads", () => {
    expect(TrackEventCommand.validate({name: "page_view", properties: {path: "/"}}).success).toBe(true)
    expect(TrackEventCommand.validate({properties: {path: "/"}}).success).toBe(false)
    expect(TrackBatchCommand.validate({events: [{name: "page_view"}]}).success).toBe(true)
    expect(TrackBatchCommand.validate({events: "nope"}).success).toBe(false)
    expect(CreateFunnelCommand.validate({name: "f", steps: ["a", "b"]}).success).toBe(true)
    expect(CreateCohortCommand.validate({name: "c", criteria: {events: []}}).success).toBe(true)
    expect(CreateDestinationCommand.validate({name: "d", type: "mock"}).success).toBe(true)
    expect(DeleteSubjectCommand.validate({subject: "u1"}).success).toBe(true)
    expect(RetentionQuery.validate({period: "day", periods: 3}).success).toBe(true)
    expect(HealthQuery.validate({}).success).toBe(true)
  })

  it("validates REST bodies through validateContract from the same schema-first source", async () => {
    expect((await validateContract(TrackEventBody, {name: "page_view", properties: {path: "/"}})).success).toBe(true)
    expect((await validateContract(TrackEventBody, {properties: {}})).success).toBe(false)
    expect((await validateContract(BatchTrackBody, {events: [{name: "page_view"}]})).success).toBe(true)
    expect((await validateContract(DeclareSchemaBody, {name: "s", properties: {}})).success).toBe(true)
    expect((await validateContract(RecordConsentBody, {subjectId: "u1"})).success).toBe(true)
    expect((await validateContract(CreateCohortBody, {name: "c", criteria: {events: []}})).success).toBe(true)
    expect((await validateContract(CreateDestinationBody, {name: "d", type: "mock"})).success).toBe(true)
    expect((await validateContract(ExportCohortBody, {destinationId: "d1"})).success).toBe(true)
    expect((await validateContract(PrivacySubjectBody, {subject: "u1"})).success).toBe(true)
    expect((await validateContract(PrivacySubjectBody, {})).success).toBe(false)
    expect(ANALYTICS_HTTP_CONTRACTS.track.path).toBe("/analytics/track")
    expect(ANALYTICS_HTTP_CONTRACTS.health.path).toBe("/analytics/health")
  })

  it("registers one CQRS handler per action and delegates to the kernel", async () => {
    const {kernel} = setupKernel()
    await grantConsent(kernel, "u-cqrs")
    const tracked = await new TrackEventHandler().handle({
      payload: {name: "page_view", properties: {path: "/"}, userId: "u-cqrs", eventId: "cqrs-1", occurredAt: kernel.iso()},
    })
    expect(tracked.event.name).toBe("page_view")
    const batch = await new TrackBatchHandler().handle({
      payload: {events: [{name: "page_view", properties: {path: "/a"}, userId: "u-cqrs", occurredAt: kernel.iso()}]},
    })
    expect(batch.accepted).toHaveLength(1)
    expect(Array.isArray(await new ListSchemasHandler().handle({payload: {}}))).toBe(true)
    expect(ANALYTICS_EVENTS.InstallationCompleted.name).toBe("analytics.installation.completed")
    expect(ANALYTICS_EVENTS.EventIngested.name).toBe("analytics.event.ingested")
    expect(ANALYTICS_EVENTS.SubjectAnonymized.name).toBe("analytics.subject.anonymized")
  })
})

describe("REST controller, GraphQL, MCP, agents and Studio", () => {
  it("exposes public health and guarded controller routes with request context and error envelope", async () => {
    const {kernel} = setupKernel()
    await grantConsent(kernel, "u-controller", "analytics", context({organizationId: "org-rest"}))
    const controller = new AnalyticsController()
    const health = await controller.health() as any
    expect(health.status).toBe("healthy")
    for (const method of [
      "declareSchema", "schemas", "track", "trackBatch", "alias", "resolve", "identities",
      "recordConsent", "withdrawConsent", "sessions", "createFunnel", "funnels", "computeFunnel",
      "retention", "createCohort", "cohorts", "computeCohort", "exportCohort", "createSegment",
      "segments", "createDestination", "destinations", "disableDestination", "deleteSubject", "anonymizeSubject",
    ]) {
      expect(typeof (AnalyticsController.prototype as any)[method]).toBe("function")
    }
    const principal = {id: "user-rest", attributes: {tenantId: null, organizationId: null}}
    const req = {headers: {"x-organization-id": "org-rest"}, state: {requestId: "req-1"}}
    const tracked = await controller.track(principal as any, {
      name: "page_view",
      properties: {path: "/rest"},
      userId: "u-controller",
      occurredAt: kernel.iso(),
    }, req) as any
    expect(tracked.event.name).toBe("page_view")
    expect(tracked.event.correlationId).toBe("req-1")
    expect(tracked.event.organizationId).toBe("org-rest")
    const failed = await controller.track(principal as any, {name: "bad name", properties: {}}, req) as any
    expect(failed.error).toBe(true)
    expect(failed.code).toBe(ANALYTICS_ERRORS.EVENT_INVALID.code)
    expect(failed.docsUrl).toContain("docs/errors")
    expect(() => controller.track(null as any, {name: "page_view"}, req)).toThrow()
  })

  it("guards and delegates GraphQL fields to the same services", async () => {
    const {kernel} = setupKernel()
    await grantConsent(kernel, "u-gql")
    const resolver = new AnalyticsGraphQLResolver()
    const principal = {id: "user-gql"}
    const gqlContext = {req: {headers: {}}}
    const tracked = await resolver.track(principal as any, "page_view", gqlContext, {path: "/gql"}, "gql-evt-1", undefined, undefined, "u-gql")
    expect(tracked.event.name).toBe("page_view")
    const funnel = await kernel.funnels.createFunnel({name: "gql-funnel", steps: ["page_view"]}, context())
    const computed = await resolver.funnel(principal as any, funnel.id, undefined, undefined, undefined, gqlContext)
    expect(computed.entered).toBe(1)
    const retention = await resolver.retention(principal as any, "day", 2, undefined, gqlContext)
    expect(retention.period).toBe("day")
    const consent = await resolver.consent(principal as any, "u-gql-2", "analytics", "granted", "proof", gqlContext)
    expect(consent.status).toBe("granted")
    const cohort = await resolver.cohorts(principal as any, gqlContext)
    expect(Array.isArray(cohort)).toBe(true)
    expect(() => resolver.funnel(null as any, funnel.id, undefined, undefined, undefined, gqlContext)).toThrow()
  })

  it("declares MCP tools with scopes, rate limits, audit and delegates to the kernel", async () => {
    expect(ANALYTICS_MCP_TOOLS.map(tool => tool.name)).toEqual([
      "analytics.track", "analytics.query", "analytics.cohort",
    ])
    expect(ANALYTICS_MCP_TOOLS.map(tool => tool.scope)).toEqual([
      "analytics:track", "analytics:read", "analytics:cohort",
    ])
    expect(ANALYTICS_MCP_TOOLS.every(tool => tool.audit && tool.rateLimitPerMinute > 0)).toBe(true)
    expect(ANALYTICS_AGENT_TOOLS.map(tool => tool.scope)).toContain("analytics:read")
    expect(ANALYTICS_AGENT_TOOLS.some(tool => tool.name === "analytics.retention.embeddings")).toBe(true)

    const {kernel} = setupKernel()
    await grantConsent(kernel, "u-mcp")
    const server = new AnalyticsMcpServer()
    const tracked = await server.track("page_view", "mcp-1", {path: "/mcp"}, kernel.iso(), undefined, undefined, "u-mcp", "server", "agent-1", undefined, undefined, "corr-mcp")
    expect(tracked.event.name).toBe("page_view")
    await kernel.funnels.createFunnel({name: "mcp-funnel", steps: ["page_view"]}, context())
    const funnel = await server.query("funnel", "mcp-funnel", undefined, undefined, undefined, undefined, undefined, undefined, "agent-1")
    expect((funnel as any).entered).toBe(1)
    const retention = await server.query("retention", undefined, undefined, undefined, "day", 2, undefined, undefined, "agent-1")
    expect((retention as any).period).toBe("day")
    const segment = await kernel.cohorts.createSegment({
      name: "mcp-seg",
      rules: [{type: "event", event: "page_view", minCount: 1}],
    }, context())
    const segmentResult = await server.query("segment", undefined, undefined, undefined, undefined, undefined, segment.id, undefined, "agent-1")
    expect((segmentResult as any).size).toBe(1)
    const created = await server.cohort("create", undefined, "mcp-cohort", {events: [{name: "page_view"}]}, undefined, undefined, undefined, "agent-1") as any
    expect(created.name).toBe("mcp-cohort")
    const computed = await server.cohort("compute", created.id, undefined, undefined, undefined, undefined, undefined, "agent-1") as any
    expect(computed.size).toBe(1)
    const listed = await server.cohort("list", undefined, undefined, undefined, undefined, undefined, undefined, "agent-1")
    expect(Array.isArray(listed)).toBe(true)
    await expect(server.query("unknown", undefined, undefined, undefined, undefined, undefined, undefined, undefined, "agent-1"))
      .rejects.toMatchObject({code: ANALYTICS_ERRORS.VALIDATION_FAILED.code})
  })

  it("generates Studio resources from the same CQRS contracts", () => {
    expect(ANALYTICS_STUDIO_RESOURCES.map(resource => resource.id)).toEqual([
      "analytics-schemas", "analytics-identities", "analytics-sessions", "analytics-funnels",
      "analytics-retention", "analytics-cohorts", "analytics-segments", "analytics-destinations",
      "analytics-privacy", "analytics-health",
    ])
    for (const resource of ANALYTICS_STUDIO_RESOURCES) {
      expect(resource.capability).toBeTruthy()
      expect(Boolean((resource as any).list || (resource as any).detail || (resource as any).inspect)).toBe(true)
    }
  })

  it("exposes opt-in @Tracked and @Pii decorator metadata", () => {
    @Tracked({event: "checkout_started", properties: {source: "web"}})
    class CheckoutDto {
      @Pii()
      email = ""

      @Tracked({properties: {step: "cart"}})
      start() {
        return true
      }
    }
    expect(trackedMetadata(CheckoutDto as any).event).toBe("checkout_started")
    expect(trackedMetadata(CheckoutDto as any).properties.source).toBe("web")
    expect(trackedMethodProperties(CheckoutDto as any, "start").step).toBe("cart")
    expect(piiProperties(CheckoutDto as any)).toEqual(["email"])
  })
})
