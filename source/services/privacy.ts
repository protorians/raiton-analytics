import crypto from "node:crypto"
import type {AnalyticsKernel} from "../kernel.ts"
import type {
  AnalyticsAdapter,
  AnalyticsOperationContext,
  ConsentRecord,
  IdentityRecord,
  RecordConsentInput,
  SubjectActionCounts,
  SubjectActionProof,
} from "../types.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "../errors.ts"
import {sha256, stripPii} from "../utils.ts"

export class PrivacyService {
  constructor(private readonly kernel: AnalyticsKernel) {}

  assertEnabled(): void {
    this.kernel.assertCapability("privacy")
  }

  async recordConsent(input: RecordConsentInput, ctx: AnalyticsOperationContext = {}): Promise<ConsentRecord> {
    this.assertEnabled()
    return this.kernel.identity.recordConsent(input, ctx)
  }

  async withdrawConsent(subjectId: string, purpose?: string, ctx: AnalyticsOperationContext = {}, proof?: unknown): Promise<ConsentRecord> {
    this.assertEnabled()
    return this.kernel.identity.withdrawConsent(subjectId, purpose, ctx, proof)
  }

  private async collectCluster(subject: string | {identityId?: string; userId?: string; anonymousId?: string}, ctx: AnalyticsOperationContext, adapter: AnalyticsAdapter = this.kernel.adapter): Promise<IdentityRecord[]> {
    const scope = this.kernel.scopeOf(ctx)
    const all = await adapter.identities.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    const refs = typeof subject === "string"
      ? {identityId: subject, userId: subject, anonymousId: subject, alias: subject}
      : {...subject, alias: undefined}
    const matched = new Set<string>()
    for (const identity of all) {
      if (refs.identityId && identity.id === refs.identityId) matched.add(identity.id)
      if (refs.userId && identity.userId === refs.userId) matched.add(identity.id)
      if (refs.anonymousId && identity.anonymousId === refs.anonymousId) matched.add(identity.id)
      if (refs.alias && identity.aliases?.includes(refs.alias)) matched.add(identity.id)
    }
    // Expand the merge cluster in both directions.
    let changed = true
    while (changed) {
      changed = false
      for (const identity of all) {
        if (matched.has(identity.id)) {
          if (identity.mergedIntoId && !matched.has(identity.mergedIntoId)) {
            matched.add(identity.mergedIntoId)
            changed = true
          }
          continue
        }
        if (identity.mergedIntoId && matched.has(identity.mergedIntoId)) {
          matched.add(identity.id)
          changed = true
        }
      }
    }
    return all.filter(identity => matched.has(identity.id))
  }

  private async withdrawAllConsents(
    keys: string[],
    scope: ReturnType<AnalyticsKernel["scopeOf"]>,
    nowIso: string,
    adapter: AnalyticsAdapter,
  ): Promise<number> {
    const all = await adapter.consents.findMany({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    })
    let touched = 0
    const purposes = new Set([this.kernel.config.privacy.defaultPurpose])
    for (const consent of all) {
      if (!keys.includes(consent.subjectId)) continue
      purposes.add(consent.purpose)
      if (consent.status !== "withdrawn") {
        await adapter.consents.update(consent.id, {
          status: "withdrawn",
          withdrawnAt: nowIso,
          proof: {reason: "subject-action", at: nowIso},
        })
        touched += 1
      } else {
        await adapter.consents.update(consent.id, {withdrawnAt: consent.withdrawnAt ?? nowIso})
        touched += 1
      }
    }
    for (const purpose of purposes) {
      for (const key of keys) {
        const existing = all.find(consent => consent.subjectId === key && consent.purpose === purpose)
        if (existing) continue
        await adapter.consents.create({
          subjectId: key,
          identityId: null,
          purpose,
          status: "withdrawn",
          proof: {reason: "subject-action", at: nowIso},
          source: "privacy",
          grantedAt: null,
          withdrawnAt: nowIso,
          expiresAt: null,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
        })
        touched += 1
      }
    }
    return touched
  }

  private async performSubjectAction(
    subject: string | {identityId?: string; userId?: string; anonymousId?: string},
    action: "delete" | "anonymize",
    ctx: AnalyticsOperationContext = {},
  ): Promise<SubjectActionProof> {
    this.assertEnabled()
    const scope = this.kernel.scopeOf(ctx)
    const nowMs = this.kernel.now()
    const nowIso = this.kernel.iso(nowMs)
    const cluster = await this.collectCluster(subject, ctx)
    if (!cluster.length) {
      throw new AnalyticsError(ANALYTICS_ERRORS.IDENTITY_NOT_FOUND, {subject: typeof subject === "string" ? subject : JSON.stringify(subject)})
    }
    const subjectLabel = typeof subject === "string"
      ? subject
      : subject.identityId ?? subject.userId ?? subject.anonymousId ?? cluster[0].id
    const keys = [...new Set(cluster.flatMap(identity => this.kernel.identity.identityKeys(identity)).concat(subjectLabel))]
    const clusterIds = new Set(cluster.map(identity => identity.id))
    const anonymizedId = `anon_${sha256(`${this.kernel.config.privacy.anonymizeSalt}:${[...clusterIds].sort().join(",")}`).slice(0, 16)}`
    const counts: SubjectActionCounts = {events: 0, identities: cluster.length, sessions: 0, cohortMemberships: 0, consents: 0}

    await this.kernel.adapter.transaction(async adapter => {
      const events = await adapter.events.findMany({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })
      const subjectEvents = events.filter(event =>
        clusterIds.has(event.identityId)
        || (event.userId !== undefined && event.userId !== null && keys.includes(event.userId))
        || (event.anonymousId !== undefined && event.anonymousId !== null && keys.includes(event.anonymousId)),
      )
      if (action === "delete") {
        for (const event of subjectEvents) {
          await adapter.events.delete(event.id)
          counts.events += 1
        }
      } else {
        for (const event of subjectEvents) {
          const stripped = stripPii(event.properties, this.kernel.config.privacy.piiFields, [])
          await adapter.events.update(event.id, {
            properties: stripped,
            identityId: anonymizedId,
            userId: null,
            anonymousId: null,
            actorId: null,
            minimized: true,
          })
          counts.events += 1
        }
      }

      const sessions = await adapter.sessions.findMany({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })
      const subjectSessions = sessions.filter(session => clusterIds.has(session.identityId))
      if (action === "delete") {
        for (const session of subjectSessions) {
          await adapter.sessions.delete(session.id)
          counts.sessions += 1
        }
      } else {
        for (const session of subjectSessions) {
          await adapter.sessions.update(session.id, {
            identityId: anonymizedId,
            endedAt: session.endedAt ?? nowIso,
          })
          counts.sessions += 1
        }
      }

      const cohorts = await adapter.cohorts.findMany({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      })
      for (const cohort of cohorts) {
        const remaining = cohort.subjects.filter(id => !clusterIds.has(id))
        const removed = cohort.subjects.length - remaining.length
        if (removed > 0) {
          await adapter.cohorts.update(cohort.id, {subjects: remaining, size: remaining.length})
          counts.cohortMemberships += removed
        }
      }

      counts.consents = await this.withdrawAllConsents(keys, scope, nowIso, adapter)

      for (const identity of cluster) {
        await adapter.identities.update(identity.id, {
          status: action === "delete" ? "deleted" : "anonymized",
          profile: {},
          properties: {},
          aliases: [],
          userId: null,
          anonymousId: action === "anonymize" ? anonymizedId : null,
          mergedIntoId: null,
          lastSeenAt: nowIso,
        })
      }
    })

    const proofId = crypto.randomUUID()
    const proof: SubjectActionProof = {
      proofId,
      subjectId: subjectLabel,
      action,
      at: nowIso,
      counts,
    }
    if (this.kernel.hooks.vault?.sign) {
      try {
        const signature = await this.kernel.hooks.vault.sign({proofId, subjectId: subjectLabel, action, at: nowIso, counts})
        if (typeof signature === "string" && signature.length) proof.signature = signature
      } catch {
        // A failing signer never blocks a privacy action.
      }
    }
    await this.kernel.recordAudit("subject", subjectLabel, action === "delete" ? "subject.delete" : "subject.anonymize", "allowed", ctx, {
      proofId,
      counts,
      signature: proof.signature,
    })
    if (this.kernel.hooks.compliance?.dsr) {
      try {
        await this.kernel.hooks.compliance.dsr({
          proofId,
          subjectId: subjectLabel,
          action,
          at: nowIso,
          counts,
          actorId: ctx.actorId ?? null,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
        })
      } catch {
        // Compliance evidence failures are observable by the host.
      }
    }
    if (this.kernel.hooks.destinations?.onConsentWithdrawn) {
      try {
        await this.kernel.hooks.destinations.onConsentWithdrawn({
          subjectId: subjectLabel,
          purpose: this.kernel.config.privacy.defaultPurpose,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          at: nowIso,
          actorId: ctx.actorId ?? null,
        })
      } catch {
        // Destination notification failures do not undo the privacy action.
      }
    }
    const event = action === "delete"
      ? this.kernel.eventsModule.AnalyticsSubjectDeleted
      : this.kernel.eventsModule.AnalyticsSubjectAnonymized
    await this.kernel.publish(event, {
      eventId: crypto.randomUUID(),
      proofId,
      subjectId: subjectLabel,
      events: counts.events,
      identities: counts.identities,
      sessions: counts.sessions,
      cohortMemberships: counts.cohortMemberships,
    }, ctx)
    return proof
  }

  async deleteSubject(
    subject: string | {identityId?: string; userId?: string; anonymousId?: string},
    ctx: AnalyticsOperationContext = {},
  ): Promise<SubjectActionProof> {
    return this.performSubjectAction(subject, "delete", ctx)
  }

  async anonymizeSubject(
    subject: string | {identityId?: string; userId?: string; anonymousId?: string},
    ctx: AnalyticsOperationContext = {},
  ): Promise<SubjectActionProof> {
    return this.performSubjectAction(subject, "anonymize", ctx)
  }
}
