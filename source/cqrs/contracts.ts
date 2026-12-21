import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
  requestId: t.optional(t.string()),
}

const destinationFields = {
  config: t.optional(t.any()),
  fieldMapping: t.optional(t.any()),
  consentPurpose: t.optional(t.string()),
  legalBasis: t.optional(t.string()),
  piiAllowed: t.optional(t.array(t.string())),
  enabled: t.optional(t.boolean()),
}

export const DeclareEventSchemaCommand = defineCommand({
  name: "analytics.schema.declare",
  version: 1,
  description: "Déclarer une version de schéma d'événement.",
  payload: t.object({
    name: t.string().min(1),
    version: t.optional(t.number()),
    description: t.optional(t.string()),
    properties: t.any(),
    required: t.optional(t.array(t.string())),
    allowAdditional: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const TrackEventCommand = defineCommand({
  name: "analytics.event.track",
  version: 1,
  description: "Ingérer un événement validé.",
  payload: t.object({
    name: t.string().min(1),
    eventId: t.optional(t.string()),
    version: t.optional(t.number()),
    properties: t.optional(t.any()),
    occurredAt: t.optional(t.string()),
    source: t.optional(t.string()),
    identityId: t.optional(t.string()),
    anonymousId: t.optional(t.string()),
    userId: t.optional(t.string()),
    sessionId: t.optional(t.string()),
    ...ctx,
  }),
})

export const TrackBatchCommand = defineCommand({
  name: "analytics.event.track_batch",
  version: 1,
  description: "Ingérer un lot d'événements (atomique par événement).",
  payload: t.object({
    events: t.array(t.any()),
    ...ctx,
  }),
})

export const AliasIdentityCommand = defineCommand({
  name: "analytics.identity.alias",
  version: 1,
  description: "Associer une identité anonyme à une identité utilisateur.",
  payload: t.object({
    anonymousId: t.optional(t.string()),
    identityId: t.optional(t.string()),
    userId: t.optional(t.string()),
    alias: t.optional(t.string()),
    ...ctx,
  }),
})

export const RecordConsentCommand = defineCommand({
  name: "analytics.consent.record",
  version: 1,
  description: "Enregistrer un consentement par finalité.",
  payload: t.object({
    subjectId: t.string().min(1),
    identityId: t.optional(t.string()),
    purpose: t.optional(t.string()),
    status: t.optional(t.string()),
    proof: t.optional(t.any()),
    source: t.optional(t.string()),
    expiresAt: t.optional(t.string()),
    ...ctx,
  }),
})

export const WithdrawConsentCommand = defineCommand({
  name: "analytics.consent.withdraw",
  version: 1,
  description: "Retirer un consentement et bloquer les traitements futurs.",
  payload: t.object({
    subjectId: t.string().min(1),
    purpose: t.optional(t.string()),
    proof: t.optional(t.any()),
    ...ctx,
  }),
})

export const CreateFunnelCommand = defineCommand({
  name: "analytics.funnel.create",
  version: 1,
  description: "Créer un funnel d'étapes ordonnées.",
  payload: t.object({
    name: t.string().min(1),
    description: t.optional(t.string()),
    steps: t.array(t.string()),
    windowSeconds: t.optional(t.number()),
    segmentId: t.optional(t.string()),
    ...ctx,
  }),
})

export const ComputeFunnelCommand = defineCommand({
  name: "analytics.funnel.compute",
  version: 1,
  description: "Calculer la conversion et l'abandon d'un funnel.",
  payload: t.object({
    funnelId: t.string().min(1),
    start: t.optional(t.string()),
    end: t.optional(t.string()),
    segmentId: t.optional(t.string()),
    windowSeconds: t.optional(t.number()),
    ...ctx,
  }),
})

export const CreateCohortCommand = defineCommand({
  name: "analytics.cohort.create",
  version: 1,
  description: "Créer une cohorte comportementale.",
  payload: t.object({
    name: t.string().min(1),
    description: t.optional(t.string()),
    criteria: t.any(),
    segmentId: t.optional(t.string()),
    quota: t.optional(t.number()),
    sampleRate: t.optional(t.number()),
    ...ctx,
  }),
})

export const ComputeCohortCommand = defineCommand({
  name: "analytics.cohort.compute",
  version: 1,
  description: "Calculer les membres consentants et autorisés d'une cohorte.",
  payload: t.object({cohortId: t.string().min(1), ...ctx}),
})

export const ExportCohortCommand = defineCommand({
  name: "analytics.cohort.export",
  version: 1,
  description: "Exporter une cohorte vers une destination consentie.",
  payload: t.object({
    cohortId: t.string().min(1),
    destinationId: t.string().min(1),
    idempotencyKey: t.optional(t.string()),
    ...ctx,
  }),
})

export const CreateSegmentCommand = defineCommand({
  name: "analytics.segment.create",
  version: 1,
  description: "Créer une version de segment réutilisable.",
  payload: t.object({
    name: t.string().min(1),
    description: t.optional(t.string()),
    rules: t.array(t.any()),
    ...ctx,
  }),
})

export const CreateDestinationCommand = defineCommand({
  name: "analytics.destination.create",
  version: 1,
  description: "Créer une destination CDP.",
  payload: t.object({
    name: t.string().min(1),
    type: t.string().min(1),
    ...destinationFields,
    ...ctx,
  }),
})

export const DisableDestinationCommand = defineCommand({
  name: "analytics.destination.disable",
  version: 1,
  description: "Désactiver une destination CDP.",
  payload: t.object({destinationId: t.string().min(1), ...ctx}),
})

export const DeleteSubjectCommand = defineCommand({
  name: "analytics.privacy.delete",
  version: 1,
  description: "Supprimer les données d'un sujet avec preuve.",
  payload: t.object({subject: t.string().min(1), ...ctx}),
})

export const AnonymizeSubjectCommand = defineCommand({
  name: "analytics.privacy.anonymize",
  version: 1,
  description: "Anonymiser les données d'un sujet avec preuve.",
  payload: t.object({subject: t.string().min(1), ...ctx}),
})

export const ListSchemasQuery = defineQuery({
  name: "analytics.schema.list",
  version: 1,
  payload: t.object(ctx),
})

export const ResolveIdentityQuery = defineQuery({
  name: "analytics.identity.resolve",
  version: 1,
  payload: t.object({
    identityId: t.optional(t.string()),
    userId: t.optional(t.string()),
    anonymousId: t.optional(t.string()),
    subject: t.optional(t.string()),
    ...ctx,
  }),
})

export const ListIdentitiesQuery = defineQuery({
  name: "analytics.identity.list",
  version: 1,
  payload: t.object({status: t.optional(t.string()), ...ctx}),
})

export const ListSessionsQuery = defineQuery({
  name: "analytics.session.list",
  version: 1,
  payload: t.object({identityId: t.optional(t.string()), ...ctx}),
})

export const ListFunnelsQuery = defineQuery({
  name: "analytics.funnel.list",
  version: 1,
  payload: t.object(ctx),
})

export const RetentionQuery = defineQuery({
  name: "analytics.retention.query",
  version: 1,
  payload: t.object({
    period: t.optional(t.string()),
    periods: t.optional(t.number()),
    start: t.optional(t.string()),
    end: t.optional(t.string()),
    segmentId: t.optional(t.string()),
    ...ctx,
  }),
})

export const ListCohortsQuery = defineQuery({
  name: "analytics.cohort.list",
  version: 1,
  payload: t.object(ctx),
})

export const ListSegmentsQuery = defineQuery({
  name: "analytics.segment.list",
  version: 1,
  payload: t.object({name: t.optional(t.string()), ...ctx}),
})

export const ListDestinationsQuery = defineQuery({
  name: "analytics.destination.list",
  version: 1,
  payload: t.object(ctx),
})

export const HealthQuery = defineQuery({
  name: "analytics.health",
  version: 1,
  payload: t.object(ctx),
})
