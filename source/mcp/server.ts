import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {AnalyticsRuntime} from "../kernel.ts"
import type {AnalyticsOperationContext, CohortCriteria} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"

function analytics() {
  return AnalyticsRuntime.require()
}

function ctxOf(actorId?: string, tenantId?: string, organizationId?: string, correlationId?: string): AnalyticsOperationContext {
  return {
    actorId: actorId ?? null,
    tenantId: tenantId ?? null,
    organizationId: organizationId ?? null,
    correlationId: correlationId ?? null,
  }
}

/**
 * MCP tools of @raiton/analytics. Every tool delegates to the exact same
 * service as the REST, GraphQL and CLI surfaces. Scopes and rate limiting are
 * enforced by Raiton before the method runs.
 */
@Hookable()
@McpServer({
  name: "analytics",
  version: "0.1.0-beta.2",
  description: "Product analytics: ingestion, identities, funnels, retention, cohorts, CDP and privacy.",
  path: "/mcp/analytics",
  rateLimitPerMinute: 60,
})
export class AnalyticsMcpServer {
  @McpTool({
    name: "analytics.track",
    description: "Ingérer un événement validé respectant les schémas et consentements.",
    scopes: ["analytics:track"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true},
  })
  track(
    @McpArg("name", "Nom de l'événement") name: string,
    @McpArg("eventId", "Identifiant d'idempotence") eventId?: string,
    @McpArg("properties", "Propriétés validées") properties?: any,
    @McpArg("occurredAt", "Horodatage ISO") occurredAt?: string,
    @McpArg("identityId", "Identité analytique") identityId?: string,
    @McpArg("anonymousId", "Identifiant anonyme") anonymousId?: string,
    @McpArg("userId", "Identifiant utilisateur") userId?: string,
    @McpArg("source", "Source server ou client") source?: string,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("organizationId", "Organisation") organizationId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    return analytics().ingestion.ingestEvent({
      name,
      eventId: eventId || undefined,
      properties: properties ?? {},
      occurredAt: occurredAt || undefined,
      identityId: identityId || undefined,
      anonymousId: anonymousId || undefined,
      userId: userId || undefined,
      source: source === "client" ? "client" : source === "server" ? "server" : undefined,
    }, ctxOf(actorId, tenantId, organizationId, correlationId))
  }

  @McpTool({
    name: "analytics.query",
    description: "Interroger un funnel, une rétention ou un segment.",
    scopes: ["analytics:read"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  async query(
    @McpArg("kind", "Type de requête: funnel, retention ou segment") kind: string,
    @McpArg("funnelId", "Funnel à calculer") funnelId?: string,
    @McpArg("start", "Début ISO") start?: string,
    @McpArg("end", "Fin ISO") end?: string,
    @McpArg("period", "day ou week") period?: string,
    @McpArg("periods", "Nombre de périodes") periods?: number,
    @McpArg("segmentId", "Segment à appliquer") segmentId?: string,
    @McpArg("windowSeconds", "Fenêtre du funnel en secondes") windowSeconds?: number,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("organizationId", "Organisation") organizationId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    const ctx = ctxOf(actorId, tenantId, organizationId, correlationId)
    if (kind === "funnel") {
      if (!funnelId) throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["funnelId est requis pour kind=funnel."]})
      return analytics().funnels.computeFunnel(funnelId, {
        start: start || undefined,
        end: end || undefined,
        segmentId: segmentId || undefined,
        windowSeconds: windowSeconds !== undefined ? Number(windowSeconds) : undefined,
      }, ctx)
    }
    if (kind === "retention") {
      return analytics().retention.query({
        period: period === "week" || period === "day" ? period : undefined,
        periods: periods !== undefined ? Number(periods) : undefined,
        start: start || undefined,
        end: end || undefined,
        segmentId: segmentId || undefined,
      }, ctx)
    }
    if (kind === "segment") {
      if (!segmentId) throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["segmentId est requis pour kind=segment."]})
      const members = await analytics().cohorts.segmentMemberIds(segmentId, ctx)
      return {segmentId, size: members.size, subjects: [...members].sort()}
    }
    throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["kind doit valoir funnel, retention ou segment."]})
  }

  @McpTool({
    name: "analytics.cohort",
    description: "Créer, lire ou calculer une cohorte.",
    scopes: ["analytics:cohort"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  })
  async cohort(
    @McpArg("action", "Action: create, list, get ou compute") action?: string,
    @McpArg("cohortId", "Identifiant ou nom de la cohorte") cohortId?: string,
    @McpArg("name", "Nom de la cohorte") name?: string,
    @McpArg("criteria", "Critères comportementaux") criteria?: any,
    @McpArg("segmentId", "Segment réutilisable") segmentId?: string,
    @McpArg("quota", "Quota de sujets") quota?: number,
    @McpArg("sampleRate", "Taux d'échantillonnage 0..1") sampleRate?: number,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("organizationId", "Organisation") organizationId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    const ctx = ctxOf(actorId, tenantId, organizationId, correlationId)
    const effectiveAction = action ?? (cohortId ? "compute" : "list")
    if (effectiveAction === "list") return analytics().cohorts.listCohorts(ctx)
    if (effectiveAction === "get") {
      if (!cohortId) throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["cohortId est requis pour action=get."]})
      return analytics().cohorts.getCohort(cohortId, ctx)
    }
    if (effectiveAction === "compute") {
      if (!cohortId) throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["cohortId est requis pour action=compute."]})
      return analytics().cohorts.computeCohort(cohortId, ctx)
    }
    if (effectiveAction === "create") {
      if (!name) throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["name est requis pour action=create."]})
      const effectiveCriteria: CohortCriteria = criteria ?? {events: [], segmentId}
      return analytics().cohorts.createCohort({
        name,
        criteria: effectiveCriteria,
        segmentId,
        quota: quota !== undefined ? Number(quota) : undefined,
        sampleRate: sampleRate !== undefined ? Number(sampleRate) : undefined,
      }, ctx)
    }
    throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["action doit valoir create, list, get ou compute."]})
  }
}

export const ANALYTICS_MCP_TOOLS = [
  {name: "analytics.track", scope: "analytics:track", description: "Ingérer un événement validé.", audit: true, rateLimitPerMinute: 60},
  {name: "analytics.query", scope: "analytics:read", description: "Interroger un funnel, une rétention ou un segment.", audit: true, rateLimitPerMinute: 60},
  {name: "analytics.cohort", scope: "analytics:cohort", description: "Créer ou lire une cohorte.", audit: true, rateLimitPerMinute: 30},
] as const
