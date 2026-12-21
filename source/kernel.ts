import crypto from "node:crypto"
import {
  normalizeCapability,
  resolveAnalyticsConfig,
  validateAnalyticsSecrets,
  validateCapabilityComposition,
} from "./config.ts"
import {MemoryAnalyticsAdapter, validateAnalyticsAdapter} from "./adapters/memory.ts"
import {ANALYTICS_ERRORS, AnalyticsError} from "./errors.ts"
import * as eventsModule from "./events.ts"
import {AnalyticsEventPublisher} from "./events.ts"
import {AnalyticsMetrics} from "./services/metrics.ts"
import {IngestionService} from "./services/ingestion.ts"
import {IdentityService} from "./services/identity.ts"
import {FunnelsService} from "./services/funnels.ts"
import {RetentionService} from "./services/retention.ts"
import {CohortsService} from "./services/cohorts.ts"
import {CdpService} from "./services/cdp.ts"
import {PrivacyService} from "./services/privacy.ts"
import type {
  AnalyticsAdapter,
  AnalyticsAuditRecord,
  AnalyticsHealthReport,
  AnalyticsHooks,
  AnalyticsModuleConfig,
  AnalyticsModuleConfigInput,
  AnalyticsOperationContext,
  CapabilityId,
  HostEventInput,
  IngestEventResult,
} from "./types.ts"
import {sanitizePayload} from "./utils.ts"

let providedAdapter: AnalyticsAdapter | (() => AnalyticsAdapter) | null = null
let lastKernel: AnalyticsKernel | null = null

export function setAnalyticsAdapter(adapter: AnalyticsAdapter | (() => AnalyticsAdapter) | null): void {
  providedAdapter = adapter
}

export function getAnalyticsAdapter(): AnalyticsAdapter {
  if (!providedAdapter) return new MemoryAnalyticsAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getAnalyticsKernel(): AnalyticsKernel | null {
  return lastKernel
}

export interface AnalyticsKernelOptions {
  adapter?: AnalyticsAdapter
  now?: () => number
  validateSecrets?: boolean
  hooks?: AnalyticsHooks
}

function isResolvedConfig(value: unknown): value is AnalyticsModuleConfig {
  const candidate = value as AnalyticsModuleConfig | undefined
  return Boolean(candidate && candidate.ingestion && candidate.identity && candidate.funnels && candidate.secrets && candidate.quotas)
}

export class AnalyticsKernel {
  readonly config: AnalyticsModuleConfig
  readonly adapter: AnalyticsAdapter
  readonly events: AnalyticsEventPublisher
  readonly hooks: AnalyticsHooks
  readonly metrics = new AnalyticsMetrics()
  readonly eventsModule = eventsModule
  readonly ingestion: IngestionService
  readonly identity: IdentityService
  readonly funnels: FunnelsService
  readonly retention: RetentionService
  readonly cohorts: CohortsService
  readonly cdp: CdpService
  readonly privacy: PrivacyService

  constructor(
    config: AnalyticsModuleConfig,
    adapter: AnalyticsAdapter,
    private readonly clock: () => number = () => Date.now(),
    hooks: AnalyticsHooks = {},
  ) {
    validateAnalyticsAdapter(adapter)
    validateCapabilityComposition(config)
    const supported = adapter.capabilities.map(capability => normalizeCapability(capability))
    const missingCapabilities = config.capabilities.filter(capability => !supported.includes(capability))
    if (missingCapabilities.length) {
      throw new AnalyticsError(ANALYTICS_ERRORS.ADAPTER_INCOMPLETE, {
        adapter: adapter.name,
        missingCapabilities,
        supported: adapter.capabilities,
        hint: "Activez uniquement les capacités prises en charge ou régénérez l'adaptateur.",
      })
    }
    this.config = {...config, capabilities: resolveAnalyticsConfig(config as unknown as AnalyticsModuleConfigInput).capabilities}
    this.adapter = adapter
    this.hooks = hooks
    this.events = new AnalyticsEventPublisher(undefined, this.config.privacy.piiFields)
    this.ingestion = new IngestionService(this)
    this.identity = new IdentityService(this)
    this.funnels = new FunnelsService(this)
    this.retention = new RetentionService(this)
    this.cohorts = new CohortsService(this)
    this.cdp = new CdpService(this)
    this.privacy = new PrivacyService(this)
  }

  now(): number {
    return this.clock()
  }

  iso(at?: number): string {
    return new Date(at ?? this.now()).toISOString()
  }

  /** Effective tenant boundary. Mono-tenant installations store tenantId = null. */
  tenantOf(ctx: AnalyticsOperationContext = {}): string | null {
    if (!this.config.multiTenant) return null
    if (!ctx.tenantId) {
      throw new AnalyticsError(ANALYTICS_ERRORS.TENANT_FORBIDDEN, {
        hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
      })
    }
    return ctx.tenantId
  }

  organizationOf(ctx: AnalyticsOperationContext = {}): string | null {
    return ctx.organizationId ?? null
  }

  scopeOf(ctx: AnalyticsOperationContext = {}): {tenantId: string | null; organizationId: string | null} {
    return {tenantId: this.tenantOf(ctx), organizationId: this.organizationOf(ctx)}
  }

  assertCapability(capability: CapabilityId): void {
    if (!this.config.capabilities.includes(capability)) {
      throw new AnalyticsError(ANALYTICS_ERRORS.CAPABILITY_DISABLED, {
        capability,
        active: this.config.capabilities,
        hint: "Activez la capacité dans la configuration ou retirez l'appel.",
      })
    }
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    ctx: AnalyticsOperationContext = {},
  ): Promise<void> {
    const occurredAt = this.iso()
    await this.events.publish(definition, {
      eventId: crypto.randomUUID(),
      occurredAt,
      ...payload,
      tenantId: ctx.tenantId ?? undefined,
      organizationId: ctx.organizationId ?? undefined,
      actorId: ctx.actorId ?? undefined,
      correlationId: ctx.correlationId ?? ctx.requestId ?? undefined,
    }, {
      actorId: ctx.actorId ?? null,
      tenantId: ctx.tenantId ?? null,
      organizationId: ctx.organizationId ?? null,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
    }, occurredAt)
  }

  async recordAudit(
    resourceType: string,
    resourceId: string,
    action: string,
    decision: string,
    ctx: AnalyticsOperationContext = {},
    metadata?: Record<string, unknown>,
  ): Promise<AnalyticsAuditRecord> {
    const scope = this.scopeOf(ctx)
    let safeMetadata = metadata ? sanitizePayload(metadata, this.config.privacy.piiFields) as Record<string, unknown> : undefined
    if (safeMetadata && this.hooks.vault?.sign) {
      try {
        const signature = await this.hooks.vault.sign({
          resourceType,
          resourceId,
          action,
          decision,
          at: this.iso(),
          metadata: safeMetadata,
        })
        if (typeof signature === "string" && signature.length) safeMetadata = {...safeMetadata, signature}
      } catch {
        // A failing signer must never break the business transition.
      }
    }
    const audit = await this.adapter.audits.create({
      actorId: ctx.actorId ?? null,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      resourceType,
      resourceId,
      action,
      decision,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      at: this.iso(),
      metadata: safeMetadata,
    })
    await this.publish(this.eventsModule.AnalyticsAuditRecorded, {
      eventId: crypto.randomUUID(),
      auditId: audit.id,
      resourceType,
      resourceId,
      action,
      decision,
    }, ctx)
    if (this.hooks.compliance?.evidence) {
      try {
        await this.hooks.compliance.evidence({
          resourceType,
          resourceId,
          action,
          decision,
          actorId: audit.actorId ?? null,
          tenantId: audit.tenantId ?? null,
          organizationId: audit.organizationId ?? null,
          correlationId: audit.correlationId ?? null,
          metadata: audit.metadata,
        })
      } catch {
        // Compliance hook failures are observable by the host without corrupting the transition.
      }
    }
    return audit
  }

  /** Consume a host event through the optional ingestEvent hook, without a second event bus. */
  async ingestHostEvent(event: HostEventInput, ctx: AnalyticsOperationContext = {}): Promise<IngestEventResult> {
    const mergedCtx: AnalyticsOperationContext = {
      actorId: ctx.actorId ?? event.actorId ?? null,
      tenantId: ctx.tenantId ?? event.tenantId ?? null,
      organizationId: ctx.organizationId ?? event.organizationId ?? null,
      correlationId: ctx.correlationId ?? event.correlationId ?? null,
    }
    if (this.hooks.hostEvents?.ingestEvent) {
      return this.hooks.hostEvents.ingestEvent(event, mergedCtx)
    }
    return this.ingestion.ingestEvent({
      eventId: event.eventId,
      name: event.name,
      properties: event.properties ?? {},
      occurredAt: event.occurredAt,
      identityId: event.identityId,
      anonymousId: event.anonymousId,
      userId: event.userId,
      source: event.source ?? "server",
    }, mergedCtx)
  }

  agentResources(): unknown[] {
    return this.hooks.agents?.resources?.() ?? []
  }

  async health(): Promise<AnalyticsHealthReport> {
    const {analyticsHealth} = await import("./plugin.ts")
    return analyticsHealth(this)
  }
}

export function createAnalyticsKernel(
  input: AnalyticsModuleConfigInput | AnalyticsModuleConfig = {},
  options: AnalyticsKernelOptions = {},
): AnalyticsKernel {
  const config = isResolvedConfig(input) ? input : resolveAnalyticsConfig(input)
  if (options.validateSecrets !== false) validateAnalyticsSecrets(config)
  const adapter = options.adapter ?? getAnalyticsAdapter()
  return new AnalyticsKernel(config, adapter, options.now, options.hooks)
}

/** Process-wide runtime consumed by handlers, controllers, MCP tools and CLI. */
export class AnalyticsRuntime {
  private static _instance: AnalyticsKernel | null = null

  static get current(): AnalyticsKernel | null {
    return this._instance
  }

  static configure(input: AnalyticsModuleConfigInput | AnalyticsModuleConfig, options: AnalyticsKernelOptions = {}): AnalyticsKernel {
    const kernel = createAnalyticsKernel(input, options)
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static use(kernel: AnalyticsKernel): AnalyticsKernel {
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static require(): AnalyticsKernel {
    if (!this._instance) {
      throw new AnalyticsError(ANALYTICS_ERRORS.ADAPTER_MISSING, {
        hint: "Montez AnalyticsPlugin ou appelez AnalyticsRuntime.configure() avant d'utiliser @raiton/analytics.",
      })
    }
    return this._instance
  }

  static reset(): void {
    this._instance = null
  }
}
