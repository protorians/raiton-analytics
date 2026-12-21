import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AliasPolicy,
  AnalyticsAdapter,
  AnalyticsOperationContext,
  ConsentRecord,
  EventRecord,
  IdentityRecord,
  IngestEventInput,
  RecordConsentInput,
  SessionRecord,
} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {stripPii} from "../utils.ts"

export interface IdentityScope {
  tenantId: string | null
  organizationId: string | null
}

export interface IdentityRefs {
  identityId?: string
  userId?: string
  anonymousId?: string
}

export interface ConsentEvaluation {
  properties: Record<string, unknown>
  minimized: boolean
}

export class IdentityService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("identity")
  }

  private assertConsentEnabled(): void {
    const capabilities = this.kernel.config.capabilities
    if (!capabilities.includes("identity") && !capabilities.includes("privacy")) {
      this.kernel.assertCapability("privacy")
    }
  }

  private async findAny(
    refs: IdentityRefs,
    scope: IdentityScope,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<IdentityRecord | null> {
    if (!refs.identityId && !refs.userId && !refs.anonymousId) return null
    const identities = await adapter.identities.findMany({tenantId: scope.tenantId, organizationId: scope.organizationId})
    for (const identity of identities) {
      if (refs.identityId && identity.id === refs.identityId) return identity
      if (refs.userId && identity.userId === refs.userId) return identity
      if (refs.anonymousId && identity.anonymousId === refs.anonymousId) return identity
    }
    for (const identity of identities) {
      if (refs.anonymousId && identity.aliases.includes(refs.anonymousId)) return identity
      if (refs.userId && identity.aliases.includes(refs.userId)) return identity
    }
    return null
  }

  private async followMerged(identity: IdentityRecord, adapter: AnalyticsAdapter = this.kernel.adapter): Promise<IdentityRecord> {
    let current = identity
    const seen = new Set<string>()
    while (current.status === "merged" && current.mergedIntoId && !seen.has(current.id)) {
      seen.add(current.id)
      const next = await adapter.identities.findById(current.mergedIntoId)
      if (!next) break
      current = next
    }
    return current
  }

  identityKeys(identity: IdentityRecord): string[] {
    const keys = [identity.id, identity.userId, identity.anonymousId, ...(identity.aliases ?? [])]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
    return [...new Set(keys)]
  }

  async findIdentity(refs: IdentityRefs, ctx: AnalyticsOperationContext = {}, adapter: AnalyticsAdapter = this.kernel.adapter): Promise<IdentityRecord | null> {
    const scope = this.kernel.scopeOf(ctx)
    const found = await this.findAny(refs, scope, adapter)
    return found ? this.followMerged(found, adapter) : null
  }

  /** Internal helper used by ingestion: resolves or creates an identity record. */
  async ensureForIngest(
    input: IngestEventInput,
    scope: IdentityScope,
    nowIso: string,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<IdentityRecord> {
    const refs: IdentityRefs = {
      identityId: input.identityId,
      userId: input.userId,
      anonymousId: input.anonymousId,
    }
    let existing = await this.findAny(refs, scope, adapter)
    if (existing) {
      if (existing.status === "merged") existing = await this.followMerged(existing, adapter)
      if (existing.status === "anonymous" && input.userId && existing.userId !== input.userId) {
        const aliased = await this.aliasInternal(existing, input.userId, this.kernel.config.identity.aliasPolicy, {
          actorId: null,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
        }, adapter)
        return aliased.identity
      }
      if (existing.userId && input.userId && existing.userId !== input.userId) {
        throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_CONFLICT, {
          identityId: existing.id,
          existingUserId: existing.userId,
          requestedUserId: input.userId,
        })
      }
      if (existing.status === "deleted" || existing.status === "anonymized") return existing
      if (nowIso > existing.lastSeenAt) {
        return (await adapter.identities.update(existing.id, {lastSeenAt: nowIso})) ?? existing
      }
      return existing
    }
    const anonymousId = input.anonymousId ?? (input.userId ? null : `anon_${crypto.randomUUID()}`)
    return adapter.identities.create({
      anonymousId,
      userId: input.userId ?? null,
      aliases: [],
      profile: {},
      properties: {},
      status: input.userId ? "identified" : "anonymous",
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      mergedIntoId: null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
  }

  private async aliasInternal(
    source: IdentityRecord,
    userId: string,
    policy: AliasPolicy,
    ctx: AnalyticsOperationContext,
    adapter: AnalyticsAdapter,
    anonymousIdOverride?: string,
  ): Promise<{identity: IdentityRecord; source: IdentityRecord; reassignedEvents: number; reassignedSessions: number}> {
    const scope = this.kernel.scopeOf(ctx)
    const existingTarget = await this.findAny({userId}, scope, adapter)
    let target: IdentityRecord
    if (existingTarget) {
      target = await this.followMerged(existingTarget, adapter)
      if (target.status === "deleted" || target.status === "anonymized") {
        throw new AnalyticsError(ANALYTICS_ERRORS.SUBJECT_DELETED, {userId})
      }
    } else {
      target = await adapter.identities.create({
        anonymousId: null,
        userId,
        aliases: [],
        profile: {},
        properties: {},
        status: "identified",
        firstSeenAt: this.kernel.iso(),
        lastSeenAt: this.kernel.iso(),
        mergedIntoId: null,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })
    }
    if (source.mergedIntoId && source.mergedIntoId !== target.id) {
      throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_CONFLICT, {
        anonymousId: source.anonymousId,
        alreadyMergedInto: source.mergedIntoId,
        requestedTarget: target.id,
      })
    }
    if (source.userId && source.userId !== userId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_CONFLICT, {
        sourceIdentityId: source.id,
        existingUserId: source.userId,
        requestedUserId: userId,
      })
    }
    const anonymousId = anonymousIdOverride ?? source.anonymousId ?? source.id
    let reassignedEvents = 0
    let reassignedSessions = 0
    if (policy === "merge") {
      const events = await adapter.events.findMany({identityId: source.id})
      for (const event of events) {
        await adapter.events.update(event.id, {identityId: target.id, userId})
        reassignedEvents += 1
      }
      const sessions = await adapter.sessions.findMany({identityId: source.id})
      for (const session of sessions) {
        await adapter.sessions.update(session.id, {identityId: target.id})
        reassignedSessions += 1
      }
    }
    const mergedAliases = [...new Set([
      ...(target.aliases ?? []),
      anonymousId,
      source.anonymousId ?? "",
      source.id,
      ...(source.aliases ?? []),
    ].filter(Boolean))]
    const mergedProfile: Record<string, unknown> = {...source.profile}
    for (const [key, value] of Object.entries(target.profile ?? {})) {
      if (value !== undefined && value !== null) mergedProfile[key] = value
    }
    const updatedTarget = await adapter.identities.update(target.id, {
      aliases: mergedAliases,
      profile: mergedProfile,
      anonymousId: target.anonymousId ?? anonymousId,
      status: "identified",
      lastSeenAt: this.kernel.iso(),
    }) ?? target
    const updatedSource = policy === "merge"
      ? await adapter.identities.update(source.id, {
        status: "merged",
        mergedIntoId: target.id,
        userId: null,
        profile: {},
        aliases: mergedAliases,
      }) ?? source
      : await adapter.identities.update(source.id, {
        aliases: [...new Set([...(source.aliases ?? []), userId])],
        userId: null,
        status: "anonymous",
      }) ?? source
    await this.kernel.recordAudit("identity", target.id, "identity.alias", "allowed", ctx, {
      sourceIdentityId: source.id,
      anonymousId,
      userId,
      policy,
      reassignedEvents,
      reassignedSessions,
    })
    await this.kernel.publish(this.kernel.eventsModule.AnalyticsIdentityAliased, {
      eventId: crypto.randomUUID(),
      anonymousId,
      userId,
      sourceIdentityId: source.id,
      targetIdentityId: target.id,
      policy,
      reassignedEvents,
      reassignedSessions,
    }, ctx)
    return {identity: updatedTarget, source: updatedSource, reassignedEvents, reassignedSessions}
  }

  async alias(
    input: {anonymousId?: string; identityId?: string; userId?: string; alias?: string},
    ctx: AnalyticsOperationContext = {},
  ): Promise<{identity: IdentityRecord; source: IdentityRecord; policy: AliasPolicy; reassignedEvents: number; reassignedSessions: number}> {
    this.assertEnabled()
    const userId = input.userId ?? input.alias
    if (!userId || typeof userId !== "string") {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["userId (ou alias) est requis."]})
    }
    if (!input.anonymousId && !input.identityId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["anonymousId ou identityId est requis."]})
    }
    const scope = this.kernel.scopeOf(ctx)
    const source = await this.findAny({identityId: input.identityId, anonymousId: input.anonymousId}, scope)
    if (!source) {
      throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_NOT_FOUND, {
        anonymousId: input.anonymousId ?? null,
        identityId: input.identityId ?? null,
      })
    }
    if (source.status === "deleted" || source.status === "anonymized") {
      throw new AnalyticsError(ANALYTICS_ERRORS.SUBJECT_DELETED, {identityId: source.id})
    }
    if (source.status === "identified" && source.userId === userId) {
      return {identity: source, source, policy: this.kernel.config.identity.aliasPolicy, reassignedEvents: 0, reassignedSessions: 0}
    }
    const policy = this.kernel.config.identity.aliasPolicy
    const result = await this.kernel.adapter.transaction(async adapter => {
      return this.aliasInternal(source, userId, policy, ctx, adapter, input.anonymousId)
    })
    return {...result, policy}
  }

  async resolveProfile(ref: string | IdentityRefs, ctx: AnalyticsOperationContext = {}): Promise<{
    identity: IdentityRecord
    aliases: string[]
    mergedFrom: string | null
    sessions: SessionRecord[]
    consents: ConsentRecord[]
  }> {
    this.assertEnabled()
    const refs: IdentityRefs = typeof ref === "string"
      ? {identityId: ref, userId: ref, anonymousId: ref}
      : ref
    const scope = this.kernel.scopeOf(ctx)
    const found = await this.findAny(refs, scope)
    if (!found) throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_NOT_FOUND, {subject: ref})
    const identity = await this.followMerged(found)
    const mergedSources = await this.kernel.adapter.identities.findMany({
      mergedIntoId: identity.id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const sessions = await this.kernel.adapter.sessions.findMany({
      identityId: identity.id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const keys = this.identityKeys(identity)
    const allConsents = await this.kernel.adapter.consents.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const consents = allConsents.filter(consent => keys.includes(consent.subjectId))
    return {
      identity,
      aliases: identity.aliases,
      mergedFrom: found.id !== identity.id ? found.id : (mergedSources[0]?.id ?? null),
      sessions,
      consents,
    }
  }

  async listIdentities(ctx: AnalyticsOperationContext = {}, filter: {status?: IdentityRecord["status"]} = {}): Promise<IdentityRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const identities = await this.kernel.adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return identities.filter(identity => !filter.status || identity.status === filter.status)
  }

  /** Session start/end derived from events and the injected clock. */
  async touchSessionForEvent(
    identity: IdentityRecord,
    event: Pick<EventRecord, "occurredAt" | "source" | "sessionId" | "tenantId" | "organizationId">,
    nowMs: number,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<SessionRecord> {
    const scope = {tenantId: identity.tenantId ?? null, organizationId: identity.organizationId ?? null}
    const activityMs = Date.parse(event.occurredAt)
    const timeoutMs = this.kernel.config.identity.sessionTimeoutSeconds * 1000
    if (event.sessionId) {
      const explicit = await adapter.sessions.findById(event.sessionId)
      if (explicit && (explicit.tenantId ?? null) === scope.tenantId && (explicit.organizationId ?? null) === scope.organizationId) {
        const updated = await adapter.sessions.update(explicit.id, {
          lastActivityAt: event.occurredAt,
          eventCount: explicit.eventCount + 1,
          endedAt: null,
        })
        if (updated) return updated
      }
    }
    const open = (await adapter.sessions.findMany({
      identityId: identity.id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })).filter(session => !session.endedAt).sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt))[0]
    if (open) {
      const lastMs = Date.parse(open.lastActivityAt)
      const delta = Math.abs(activityMs - lastMs)
      if (Number.isFinite(delta) && delta <= timeoutMs) {
        const updated = await adapter.sessions.update(open.id, {
          lastActivityAt: activityMs > lastMs ? event.occurredAt : open.lastActivityAt,
          eventCount: open.eventCount + 1,
        })
        if (updated) return updated
      }
      const closedAt = new Date(Math.min(nowMs, lastMs + timeoutMs)).toISOString()
      await adapter.sessions.update(open.id, {endedAt: open.endedAt ?? closedAt})
    }
    return adapter.sessions.create({
      identityId: identity.id,
      startedAt: event.occurredAt,
      endedAt: null,
      lastActivityAt: event.occurredAt,
      source: event.source,
      eventCount: 1,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
  }

  async endSession(sessionId: string, ctx: AnalyticsOperationContext = {}): Promise<SessionRecord> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const session = await this.kernel.adapter.sessions.findById(sessionId)
    if (!session || (session.tenantId ?? null) !== scope.tenantId || (session.organizationId ?? null) !== scope.organizationId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.SESSION_NOT_FOUND, {sessionId})
    }
    const updated = await this.kernel.adapter.sessions.update(sessionId, {
      endedAt: session.endedAt ?? this.kernel.iso(),
    })
    await this.kernel.recordAudit("session", sessionId, "session.end", "allowed", ctx)
    return updated ?? session
  }

  async listSessions(ctx: AnalyticsOperationContext = {}, filter: {identityId?: string} = {}): Promise<SessionRecord[]> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const sessions = await this.kernel.adapter.sessions.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ...(filter.identityId ? {identityId: filter.identityId} : {}),
    })
    return sessions.sort((left, right) => left.startedAt.localeCompare(right.startedAt))
  }

  /* ---------------------------------------------------------------------- */
  /* Consent                                                                */
  /* ---------------------------------------------------------------------- */

  async consentRecordsForKeys(
    keys: string[],
    purpose: string,
    scope: IdentityScope,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<ConsentRecord[]> {
    const consents = await adapter.consents.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      purpose,
    })
    return consents
      .filter(consent => keys.includes(consent.subjectId))
      .sort((left, right) => (left.updatedAt || left.createdAt).localeCompare(right.updatedAt || right.createdAt))
  }

  async consentState(
    keys: string[],
    purpose: string,
    nowMs: number,
    scope: IdentityScope,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<{status: "granted" | "withdrawn" | "missing"; consent: ConsentRecord | null; expired: boolean}> {
    const records = await this.consentRecordsForKeys(keys, purpose, scope, adapter)
    const latest = records[records.length - 1] ?? null
    if (!latest) return {status: "missing", consent: null, expired: false}
    if (latest.status === "withdrawn") return {status: "withdrawn", consent: latest, expired: false}
    if (latest.expiresAt && Date.parse(latest.expiresAt) <= nowMs) {
      return {status: "missing", consent: latest, expired: true}
    }
    return {status: "granted", consent: latest, expired: false}
  }

  async isAuthorized(
    identity: IdentityRecord,
    purpose: string,
    nowMs: number,
    adapter: AnalyticsAdapter = this.kernel.adapter,
    requireConsent: boolean = this.kernel.config.capabilities.includes("privacy"),
  ): Promise<boolean> {
    if (identity.status === "deleted" || identity.status === "anonymized" || identity.status === "merged") return false
    const scope = {tenantId: identity.tenantId ?? null, organizationId: identity.organizationId ?? null}
    const state = await this.consentState(this.identityKeys(identity), purpose, nowMs, scope, adapter)
    if (state.status === "withdrawn") return false
    if (requireConsent) return state.status === "granted"
    return true
  }

  /** Consent/minimization policy applied before an event is stored. */
  async evaluateIngestConsent(
    identity: IdentityRecord,
    input: IngestEventInput,
    properties: Record<string, unknown>,
    ctx: AnalyticsOperationContext,
    nowMs: number,
    adapter: AnalyticsAdapter = this.kernel.adapter,
  ): Promise<ConsentEvaluation> {
    if (identity.status === "deleted" || identity.status === "anonymized") {
      throw new AnalyticsError(ANALYTICS_ERRORS.SUBJECT_DELETED, {identityId: identity.id})
    }
    if (!this.kernel.config.capabilities.includes("privacy")) {
      return {properties, minimized: false}
    }
    const purpose = this.kernel.config.privacy.defaultPurpose
    const scope = this.kernel.scopeOf(ctx)
    const state = await this.consentState(this.identityKeys(identity), purpose, nowMs, scope, adapter)
    if (state.status === "withdrawn") {
      throw new AnalyticsError(ANALYTICS_ERRORS.CONSENT_WITHDRAWN, {
        purpose,
        subjectId: identity.id,
        hint: "Le consentement a été retiré : aucune nouvelle donnée ne peut être ingérée.",
      })
    }
    if (state.status === "granted") return {properties, minimized: false}
    const policy = this.kernel.config.privacy.consentPolicy
    if (policy === "reject") {
      throw new AnalyticsError(ANALYTICS_ERRORS.CONSENT_REQUIRED, {
        purpose,
        subjectId: identity.id,
        hint: `Enregistrez un consentement "${purpose}" avant d'ingérer des événements.`,
      })
    }
    if (policy === "minimize") {
      const stripped = stripPii(properties, this.kernel.config.privacy.piiFields, [])
      return {properties: stripped, minimized: JSON.stringify(stripped) !== JSON.stringify(properties)}
    }
    return {properties, minimized: false}
  }

  async recordConsent(input: RecordConsentInput, ctx: AnalyticsOperationContext = {}): Promise<ConsentRecord> {
    this.assertConsentEnabled()
    if (!input?.subjectId || typeof input.subjectId !== "string") {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["subjectId est requis."]})
    }
    const scope = this.kernel.scopeOf(ctx)
    const purpose = input.purpose ?? this.kernel.config.privacy.defaultPurpose
    const status = input.status ?? "granted"
    if (!["granted", "withdrawn"].includes(status)) {
      throw new AnalyticsError(ANALYTICS_ERRORS.VALIDATION_FAILED, {issues: ["status doit valoir granted ou withdrawn."]})
    }
    const nowIso = this.kernel.iso()
    const existing = await this.kernel.adapter.consents.findOne({
      subjectId: input.subjectId,
      purpose,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    let proof = input.proof
    if (proof !== undefined && this.kernel.hooks.vault?.encrypt) {
      const encrypted = await this.kernel.hooks.vault.encrypt(proof, {tenantId: scope.tenantId, purpose})
      if (encrypted !== undefined) proof = encrypted
    }
    const data = {
      subjectId: input.subjectId,
      identityId: input.identityId ?? existing?.identityId ?? null,
      purpose,
      status,
      proof,
      source: input.source ?? null,
      grantedAt: status === "granted" ? (existing?.grantedAt ?? nowIso) : (existing?.grantedAt ?? null),
      withdrawnAt: status === "withdrawn" ? nowIso : null,
      expiresAt: input.expiresAt ?? existing?.expiresAt ?? null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    }
    const consent = existing
      ? await this.kernel.adapter.consents.update(existing.id, data) ?? existing
      : await this.kernel.adapter.consents.create(data)
    const action = status === "withdrawn" ? "consent.withdraw" : "consent.record"
    await this.kernel.recordAudit("consent", consent.id, action, "allowed", ctx, {
      subjectId: input.subjectId,
      purpose,
      status,
    })
    if (status === "withdrawn") {
      await this.kernel.publish(this.kernel.eventsModule.AnalyticsConsentWithdrawn, {
        eventId: crypto.randomUUID(),
        consentId: consent.id,
        subjectId: consent.subjectId,
        purpose,
      }, ctx)
      if (this.kernel.hooks.destinations?.onConsentWithdrawn) {
        try {
          await this.kernel.hooks.destinations.onConsentWithdrawn({
            subjectId: consent.subjectId,
            purpose,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            at: consent.withdrawnAt ?? nowIso,
            actorId: ctx.actorId ?? null,
          })
        } catch {
          // Destination notification failures are observable by the host; the withdrawal remains effective.
        }
      }
    } else {
      await this.kernel.publish(this.kernel.eventsModule.AnalyticsConsentRecorded, {
        eventId: crypto.randomUUID(),
        consentId: consent.id,
        subjectId: consent.subjectId,
        purpose,
        status,
        expiresAt: consent.expiresAt ?? undefined,
      }, ctx)
    }
    return consent
  }

  async withdrawConsent(
    subjectId: string,
    purpose?: string,
    ctx: AnalyticsOperationContext = {},
    proof?: unknown,
  ): Promise<ConsentRecord> {
    this.assertConsentEnabled()
    return this.recordConsent({subjectId, purpose, status: "withdrawn", proof}, ctx)
  }

  async listConsents(ctx: AnalyticsOperationContext = {}, filter: {subjectId?: string; purpose?: string; status?: ConsentRecord["status"]} = {}): Promise<ConsentRecord[]> {
    this.assertConsentEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const consents = await this.kernel.adapter.consents.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    return consents.filter(consent =>
      (!filter.subjectId || consent.subjectId === filter.subjectId)
      && (!filter.purpose || consent.purpose === filter.purpose)
      && (!filter.status || consent.status === filter.status),
    )
  }
}
