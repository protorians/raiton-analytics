/**
 * Stable public error catalogue.
 *
 * Codes are stable across releases and safe to expose to API clients. Messages
 * are French by default; HTTP statuses are aligned with the Raiton catalogue.
 */
export interface AnalyticsErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-analytics/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): AnalyticsErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const ANALYTICS_ERRORS = {
  CONFIG_INVALID: define("ANALYTICS_CONFIG_INVALID", 500, "La configuration analytics est invalide."),
  CAPABILITY_UNKNOWN: define("ANALYTICS_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("ANALYTICS_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("ANALYTICS_CAPABILITY_DISABLED", 403, "Cette capacité analytics est désactivée."),
  SECRET_MISSING: define("ANALYTICS_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("ANALYTICS_ADAPTER_MISSING", 500, "Aucun adaptateur de persistance n'est configuré."),
  ADAPTER_INCOMPLETE: define("ANALYTICS_ADAPTER_INCOMPLETE", 500, "L'adaptateur de persistance est incomplet."),
  SCHEMA_INVALID: define("ANALYTICS_SCHEMA_INVALID", 422, "La définition de schéma d'événement est invalide."),
  SCHEMA_NOT_FOUND: define("ANALYTICS_SCHEMA_NOT_FOUND", 404, "Schéma d'événement introuvable."),
  SCHEMA_CONFLICT: define("ANALYTICS_SCHEMA_CONFLICT", 409, "Cette version de schéma existe déjà avec une définition différente."),
  EVENT_INVALID: define("ANALYTICS_EVENT_INVALID", 422, "L'événement est invalide."),
  EVENT_SCHEMA_INVALID: define("ANALYTICS_EVENT_SCHEMA_INVALID", 422, "Les propriétés de l'événement ne respectent pas le schéma déclaré."),
  EVENT_CLOCK_SKEW: define("ANALYTICS_EVENT_CLOCK_SKEW", 422, "L'horodatage de l'événement est hors de la tolérance d'horloge."),
  EVENT_TOO_LARGE: define("ANALYTICS_EVENT_TOO_LARGE", 413, "L'événement dépasse la taille maximale autorisée."),
  CONSENT_REQUIRED: define("ANALYTICS_CONSENT_REQUIRED", 403, "Le consentement explicite est requis pour cette opération."),
  CONSENT_WITHDRAWN: define("ANALYTICS_CONSENT_WITHDRAWN", 403, "Le consentement a été retiré : l'opération est bloquée."),
  SUBJECT_DELETED: define("ANALYTICS_SUBJECT_DELETED", 403, "Le sujet a été supprimé ou anonymisé."),
  IDENTITY_NOT_FOUND: define("ANALYTICS_IDENTITY_NOT_FOUND", 404, "Identité analytique introuvable."),
  IDENTITY_CONFLICT: define("ANALYTICS_IDENTITY_CONFLICT", 409, "L'alias d'identité entre en conflit avec une association existante."),
  SESSION_NOT_FOUND: define("ANALYTICS_SESSION_NOT_FOUND", 404, "Session analytique introuvable."),
  FUNNEL_INVALID: define("ANALYTICS_FUNNEL_INVALID", 422, "La définition de funnel est invalide."),
  FUNNEL_NOT_FOUND: define("ANALYTICS_FUNNEL_NOT_FOUND", 404, "Funnel introuvable."),
  RETENTION_INVALID: define("ANALYTICS_RETENTION_INVALID", 422, "La requête de rétention est invalide."),
  COHORT_INVALID: define("ANALYTICS_COHORT_INVALID", 422, "La définition de cohorte est invalide."),
  COHORT_NOT_FOUND: define("ANALYTICS_COHORT_NOT_FOUND", 404, "Cohorte introuvable."),
  SEGMENT_INVALID: define("ANALYTICS_SEGMENT_INVALID", 422, "La définition de segment est invalide."),
  SEGMENT_NOT_FOUND: define("ANALYTICS_SEGMENT_NOT_FOUND", 404, "Segment introuvable."),
  DESTINATION_INVALID: define("ANALYTICS_DESTINATION_INVALID", 422, "La définition de destination est invalide."),
  DESTINATION_NOT_FOUND: define("ANALYTICS_DESTINATION_NOT_FOUND", 404, "Destination CDP introuvable."),
  DESTINATION_DISABLED: define("ANALYTICS_DESTINATION_DISABLED", 409, "Cette destination CDP est désactivée."),
  DESTINATION_UNAVAILABLE: define("ANALYTICS_DESTINATION_UNAVAILABLE", 503, "Le fournisseur de destination est indisponible."),
  PII_BLOCKED: define("ANALYTICS_PII_BLOCKED", 422, "Un champ PII non autorisé est bloqué par le mapping de la destination."),
  EXPORT_FAILED: define("ANALYTICS_EXPORT_FAILED", 502, "L'export vers la destination a échoué après la politique de retry."),
  QUOTA_EXCEEDED: define("ANALYTICS_QUOTA_EXCEEDED", 429, "Le quota analytics est dépassé."),
  TENANT_FORBIDDEN: define("ANALYTICS_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("ANALYTICS_PERMISSION_DENIED", 403, "Permission refusée."),
  RATE_LIMITED: define("ANALYTICS_RATE_LIMITED", 429, "Trop de requêtes."),
  VALIDATION_FAILED: define("ANALYTICS_VALIDATION_FAILED", 422, "La requête est invalide."),
  IDEMPOTENCY_CONFLICT: define("ANALYTICS_IDEMPOTENCY_CONFLICT", 409, "Cette opération a déjà été traitée avec un autre contenu."),
  NOT_IMPLEMENTED: define("ANALYTICS_NOT_IMPLEMENTED", 501, "Cette opération n'est pas encore implémentée."),
} as const

export type AnalyticsErrorCode = (typeof ANALYTICS_ERRORS)[keyof typeof ANALYTICS_ERRORS]["code"]

export class AnalyticsError extends Error {
  public readonly code: string
  public readonly status: number
  public readonly details?: Record<string, unknown>
  public readonly docsUrl: string

  constructor(
    definition: AnalyticsErrorDefinition | string,
    details?: Record<string, unknown>,
    message?: string,
  ) {
    const resolved = typeof definition === "string"
      ? Object.values(ANALYTICS_ERRORS).find(error => error.code === definition) ?? ANALYTICS_ERRORS.NOT_IMPLEMENTED
      : definition
    super(message ?? resolved.message)
    this.name = "AnalyticsError"
    this.code = resolved.code
    this.status = resolved.status
    this.details = details
    this.docsUrl = resolved.docsUrl ?? DOCS
  }

  toJSON(): Record<string, unknown> {
    return {
      error: true,
      code: this.code,
      status: this.status,
      message: this.message,
      ...(this.details ? {details: this.details} : {}),
      docsUrl: this.docsUrl,
    }
  }
}

export function isAnalyticsError(error: unknown): error is AnalyticsError {
  return error instanceof AnalyticsError
    || Boolean(error && typeof error === "object" && (error as any).name === "AnalyticsError" && typeof (error as any).code === "string")
}

export function analyticsErrorFor(code: string): AnalyticsErrorDefinition {
  return Object.values(ANALYTICS_ERRORS).find(error => error.code === code) ?? ANALYTICS_ERRORS.NOT_IMPLEMENTED
}
