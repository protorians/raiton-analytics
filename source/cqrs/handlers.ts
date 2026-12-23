import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {AnalyticsRuntime, type AnalyticsKernel} from "../kernel.ts"
import {analyticsHealth} from "../plugin.ts"
import type {AnalyticsOperationContext} from "../types.ts"
import * as C from "./contracts.ts"

function kernel(): AnalyticsKernel {
  return AnalyticsRuntime.require()
}

function ctxOf(payload: Record<string, any>): AnalyticsOperationContext {
  return {
    actorId: payload.actorId ?? null,
    tenantId: payload.tenantId ?? null,
    organizationId: payload.organizationId ?? null,
    correlationId: payload.correlationId ?? payload.requestId ?? null,
    requestId: payload.requestId ?? null,
  }
}

@Hookable()
@CommandHandler(C.DeclareEventSchemaCommand)
export class DeclareEventSchemaHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().ingestion.defineSchema({
      name: p.name,
      version: p.version,
      description: p.description,
      properties: p.properties,
      required: p.required,
      allowAdditional: p.allowAdditional,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.TrackEventCommand)
export class TrackEventHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().ingestion.ingestEvent({
      name: p.name,
      eventId: p.eventId,
      version: p.version,
      properties: p.properties,
      occurredAt: p.occurredAt,
      source: p.source,
      identityId: p.identityId,
      anonymousId: p.anonymousId,
      userId: p.userId,
      sessionId: p.sessionId,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.TrackBatchCommand)
export class TrackBatchHandler {
  async handle(message: any) {
    return kernel().ingestion.ingestBatch(message.payload.events, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.AliasIdentityCommand)
export class AliasIdentityHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().identity.alias({
      anonymousId: p.anonymousId,
      identityId: p.identityId,
      userId: p.userId,
      alias: p.alias,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.RecordConsentCommand)
export class RecordConsentHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().identity.recordConsent({
      subjectId: p.subjectId,
      identityId: p.identityId,
      purpose: p.purpose,
      status: p.status,
      proof: p.proof,
      source: p.source,
      expiresAt: p.expiresAt,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.WithdrawConsentCommand)
export class WithdrawConsentHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().identity.withdrawConsent(p.subjectId, p.purpose, ctxOf(p), p.proof)
  }
}

@Hookable()
@CommandHandler(C.CreateFunnelCommand)
export class CreateFunnelHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().funnels.createFunnel({
      name: p.name,
      description: p.description,
      steps: p.steps,
      windowSeconds: p.windowSeconds,
      segmentId: p.segmentId,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ComputeFunnelCommand)
export class ComputeFunnelHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().funnels.computeFunnel(p.funnelId, {
      start: p.start,
      end: p.end,
      segmentId: p.segmentId,
      windowSeconds: p.windowSeconds,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CreateCohortCommand)
export class CreateCohortHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().cohorts.createCohort({
      name: p.name,
      description: p.description,
      criteria: p.criteria,
      segmentId: p.segmentId,
      quota: p.quota,
      sampleRate: p.sampleRate,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.ComputeCohortCommand)
export class ComputeCohortHandler {
  async handle(message: any) {
    return kernel().cohorts.computeCohort(message.payload.cohortId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.ExportCohortCommand)
export class ExportCohortHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().cohorts.exportCohort(p.cohortId, p.destinationId, {idempotencyKey: p.idempotencyKey}, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CreateSegmentCommand)
export class CreateSegmentHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().cohorts.createSegment({
      name: p.name,
      description: p.description,
      rules: p.rules,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CreateDestinationCommand)
export class CreateDestinationHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().cdp.createDestination({
      name: p.name,
      type: p.type,
      config: p.config,
      fieldMapping: p.fieldMapping,
      consentPurpose: p.consentPurpose,
      legalBasis: p.legalBasis,
      piiAllowed: p.piiAllowed,
      enabled: p.enabled,
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.DisableDestinationCommand)
export class DisableDestinationHandler {
  async handle(message: any) {
    return kernel().cdp.disableDestination(message.payload.destinationId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.DeleteSubjectCommand)
export class DeleteSubjectHandler {
  async handle(message: any) {
    return kernel().privacy.deleteSubject(message.payload.subject, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.AnonymizeSubjectCommand)
export class AnonymizeSubjectHandler {
  async handle(message: any) {
    return kernel().privacy.anonymizeSubject(message.payload.subject, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSchemasQuery)
export class ListSchemasHandler {
  async handle(message: any) {
    return kernel().ingestion.listSchemas(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ResolveIdentityQuery)
export class ResolveIdentityHandler {
  async handle(message: any) {
    const p = message.payload
    const ref = p.subject ?? {identityId: p.identityId, userId: p.userId, anonymousId: p.anonymousId}
    return kernel().identity.resolveProfile(ref, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ListIdentitiesQuery)
export class ListIdentitiesHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().identity.listIdentities(ctxOf(p), p.status ? {status: p.status} : {})
  }
}

@Hookable()
@QueryHandler(C.ListSessionsQuery)
export class ListSessionsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().identity.listSessions(ctxOf(p), p.identityId ? {identityId: p.identityId} : {})
  }
}

@Hookable()
@QueryHandler(C.ListFunnelsQuery)
export class ListFunnelsHandler {
  async handle(message: any) {
    return kernel().funnels.listFunnels(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.RetentionQuery)
export class RetentionQueryHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().retention.query({
      period: p.period,
      periods: p.periods,
      start: p.start,
      end: p.end,
      segmentId: p.segmentId,
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ListCohortsQuery)
export class ListCohortsHandler {
  async handle(message: any) {
    return kernel().cohorts.listCohorts(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSegmentsQuery)
export class ListSegmentsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().cohorts.listSegments(ctxOf(p), p.name ? {name: p.name} : {})
  }
}

@Hookable()
@QueryHandler(C.ListDestinationsQuery)
export class ListDestinationsHandler {
  async handle(message: any) {
    return kernel().cdp.listDestinations(ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.HealthQuery)
export class HealthHandler {
  async handle(message: any) {
    return analyticsHealth(kernel())
  }
}
