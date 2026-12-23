import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {AnalyticsRuntime} from "../kernel.ts"
import {requestContext} from "../controllers/analytics.controller.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"

function analytics() {
  return AnalyticsRuntime.require()
}

function principalId(principal: AuthPrincipal | null): string {
  if (!principal) {
    throw Object.assign(
      new AnalyticsError(ANALYTICS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
      {code: ANALYTICS_ERRORS.PERMISSION_DENIED.code, status: 401},
    )
  }
  return principal.id
}

/**
 * Optional GraphQL surface. Every field delegates to the same service and
 * guards as REST, including tenant filters and privacy rules.
 */
@Hookable()
@Resolver("AnalyticsQuery")
@Authenticate("jwt")
export class AnalyticsGraphQLResolver {
  @Query("analyticsFunnel", {result: t.any()})
  funnel(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("funnelId", t.string()) funnelId: string,
    @Arg("start", t.optional(t.string())) start: string | undefined,
    @Arg("end", t.optional(t.string())) end: string | undefined,
    @Arg("segmentId", t.optional(t.string())) segmentId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return analytics().funnels.computeFunnel(funnelId, {start, end, segmentId}, requestContext(context, principal))
  }

  @Query("analyticsRetention", {result: t.any()})
  retention(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("period", t.optional(t.string())) period: string | undefined,
    @Arg("periods", t.optional(t.number())) periods: number | undefined,
    @Arg("segmentId", t.optional(t.string())) segmentId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return analytics().retention.query({
      period: period === "week" || period === "day" ? period : undefined,
      periods: periods !== undefined ? Number(periods) : undefined,
      segmentId,
    }, requestContext(context, principal))
  }

  @Query("analyticsCohort", {result: t.any()})
  cohort(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("cohortId", t.string()) cohortId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return analytics().cohorts.computeCohort(cohortId, requestContext(context, principal))
  }

  @Query("analyticsCohorts", {result: t.array(t.any())})
  cohorts(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return analytics().cohorts.listCohorts(requestContext(context, principal))
  }

  @Mutation("trackAnalyticsEvent", {result: t.any()})
  track(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("name", t.string()) name: string,
    @GqlContext() context: any,
    @Arg("properties", t.optional(t.any())) properties?: unknown,
    @Arg("eventId", t.optional(t.string())) eventId?: string,
    @Arg("occurredAt", t.optional(t.string())) occurredAt?: string,
    @Arg("identityId", t.optional(t.string())) identityId?: string,
    @Arg("userId", t.optional(t.string())) userId?: string,
    @Arg("anonymousId", t.optional(t.string())) anonymousId?: string,
  ) {
    principalId(principal)
    return analytics().ingestion.ingestEvent({
      name,
      properties: (properties && typeof properties === "object") ? properties as Record<string, unknown> : {},
      eventId,
      occurredAt,
      identityId,
      userId,
      anonymousId,
    }, requestContext(context, principal))
  }

  @Mutation("recordAnalyticsConsent", {result: t.any()})
  consent(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("subjectId", t.string()) subjectId: string,
    @Arg("purpose", t.optional(t.string())) purpose: string | undefined,
    @Arg("status", t.optional(t.string())) status: string | undefined,
    @Arg("proof", t.optional(t.any())) proof: unknown,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return analytics().identity.recordConsent({
      subjectId,
      purpose,
      status: status === "withdrawn" ? "withdrawn" : status === "granted" ? "granted" : undefined,
      proof,
    }, requestContext(context, principal))
  }

  @Mutation("deleteAnalyticsSubject", {result: t.any()})
  deleteSubject(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("subject", t.string()) subject: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return analytics().privacy.deleteSubject(subject, requestContext(context, principal))
  }
}
