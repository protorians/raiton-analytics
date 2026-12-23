import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Get, HealthCheck, Hookable, Param, Post, Req} from "raiton/framework"
import {Input, Output} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {AnalyticsRuntime} from "../kernel.ts"
import {analyticsHealth} from "../plugin.ts"
import {isAnalyticsError, ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import type {AnalyticsOperationContext} from "../types.ts"
import {
  AliasIdentityBody,
  BatchTrackBody,
  ComputeFunnelBody,
  CreateCohortBody,
  CreateDestinationBody,
  CreateFunnelBody,
  CreateSegmentBody,
  DeclareSchemaBody,
  ExportCohortBody,
  ListQuery,
  PrivacySubjectBody,
  RecordConsentBody,
  RetentionQueryBody,
  TrackEventBody,
  View,
  WithdrawConsentBody,
} from "../http/contracts.ts"

function analytics() {
  return AnalyticsRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isAnalyticsError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(error.details ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): AnalyticsOperationContext {
  const tenantHeader = header(req, "x-tenant-id")
  const organizationHeader = header(req, "x-organization-id")
  const principalTenant = (principal?.attributes as any)?.tenantId ?? null
  const principalOrganization = (principal?.attributes as any)?.organizationId ?? null
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? principalTenant ?? null,
    organizationId: organizationHeader ?? principalOrganization ?? null,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
    requestId: req?.state?.requestId ?? null,
    ip: req?.ip ?? header(req, "x-forwarded-for") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new AnalyticsError(ANALYTICS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal
}

@Hookable()
@Controllable("/analytics")
export class AnalyticsController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/analytics"})
  @Output(View)
  health() {
    return run(() => analyticsHealth())
  }

  @Post("/schemas")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(DeclareSchemaBody)
  @Output(View)
  declareSchema(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().ingestion.defineSchema(body, requestContext(req, principal)))
  }

  @Get("/schemas")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Output(View)
  schemas(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().ingestion.listSchemas(requestContext(req, principal)))
  }

  @Post("/track")
  @Authenticate("jwt")
  @Scopes("analytics:track")
  @Input(TrackEventBody)
  @Output(View)
  track(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().ingestion.ingestEvent(body, requestContext(req, principal)))
  }

  @Post("/batch")
  @Authenticate("jwt")
  @Scopes("analytics:track")
  @Input(BatchTrackBody)
  @Output(View)
  trackBatch(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().ingestion.ingestBatch(body.events, requestContext(req, principal)))
  }

  @Post("/identities/alias")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(AliasIdentityBody)
  @Output(View)
  alias(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().identity.alias(body, requestContext(req, principal)))
  }

  @Get("/identities/resolve")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Input({query: ListQuery})
  @Output(View)
  resolve(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    const ref = q.identityId ?? q.userId ?? q.anonymousId ?? q.subject
    return run(() => analytics().identity.resolveProfile(ref ?? {}, requestContext(req, principal)))
  }

  @Get("/identities")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Input({query: ListQuery})
  @Output(View)
  identities(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const status = req?.query?.status ? {status: req.query.status} : {}
    return run(() => analytics().identity.listIdentities(requestContext(req, principal), status))
  }

  @Post("/consents")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(RecordConsentBody)
  @Output(View)
  recordConsent(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().identity.recordConsent(body, requestContext(req, principal)))
  }

  @Post("/consents/withdraw")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(WithdrawConsentBody)
  @Output(View)
  withdrawConsent(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().identity.withdrawConsent(body.subjectId, body.purpose, requestContext(req, principal), body.proof))
  }

  @Get("/sessions")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Input({query: ListQuery})
  @Output(View)
  sessions(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const filter = req?.query?.identityId ? {identityId: req.query.identityId} : {}
    return run(() => analytics().identity.listSessions(requestContext(req, principal), filter))
  }

  @Post("/funnels")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(CreateFunnelBody)
  @Output(View)
  createFunnel(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().funnels.createFunnel(body, requestContext(req, principal)))
  }

  @Get("/funnels")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Output(View)
  funnels(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().funnels.listFunnels(requestContext(req, principal)))
  }

  @Post("/funnels/:id/compute")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Input(ComputeFunnelBody)
  @Output(View)
  computeFunnel(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().funnels.computeFunnel(id, body, requestContext(req, principal)))
  }

  @Post("/retention/query")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Input(RetentionQueryBody)
  @Output(View)
  retention(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().retention.query(body, requestContext(req, principal)))
  }

  @Post("/cohorts")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Input(CreateCohortBody)
  @Output(View)
  createCohort(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cohorts.createCohort(body, requestContext(req, principal)))
  }

  @Get("/cohorts")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Output(View)
  cohorts(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cohorts.listCohorts(requestContext(req, principal)))
  }

  @Post("/cohorts/:id/compute")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Output(View)
  computeCohort(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cohorts.computeCohort(id, requestContext(req, principal)))
  }

  @Post("/cohorts/:id/export")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Input(ExportCohortBody)
  @Output(View)
  exportCohort(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cohorts.exportCohort(id, body.destinationId, {idempotencyKey: body.idempotencyKey}, requestContext(req, principal)))
  }

  @Post("/segments")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Input(CreateSegmentBody)
  @Output(View)
  createSegment(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cohorts.createSegment(body, requestContext(req, principal)))
  }

  @Get("/segments")
  @Authenticate("jwt")
  @Scopes("analytics:cohort")
  @Input({query: ListQuery})
  @Output(View)
  segments(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const filter = req?.query?.name ? {name: req.query.name} : {}
    return run(() => analytics().cohorts.listSegments(requestContext(req, principal), filter))
  }

  @Post("/destinations")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Input(CreateDestinationBody)
  @Output(View)
  createDestination(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cdp.createDestination(body, requestContext(req, principal)))
  }

  @Get("/destinations")
  @Authenticate("jwt")
  @Scopes("analytics:read")
  @Output(View)
  destinations(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cdp.listDestinations(requestContext(req, principal)))
  }

  @Post("/destinations/:id/disable")
  @Authenticate("jwt")
  @Scopes("analytics:write")
  @Output(View)
  disableDestination(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().cdp.disableDestination(id, requestContext(req, principal)))
  }

  @Post("/privacy/delete")
  @Authenticate("jwt")
  @Scopes("analytics:privacy")
  @Input(PrivacySubjectBody)
  @Output(View)
  deleteSubject(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().privacy.deleteSubject(body.subject, requestContext(req, principal)))
  }

  @Post("/privacy/anonymize")
  @Authenticate("jwt")
  @Scopes("analytics:privacy")
  @Input(PrivacySubjectBody)
  @Output(View)
  anonymizeSubject(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => analytics().privacy.anonymizeSubject(body.subject, requestContext(req, principal)))
  }
}

export {AnalyticsError}
