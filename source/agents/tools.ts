import {ANALYTICS_MCP_TOOLS} from "../mcp/server.ts"

/**
 * Agent-facing catalogue. It mirrors the MCP tools and scopes without coupling
 * the core to any LLM provider. Individual subject data is never exposed by
 * query aggregates.
 */
export const ANALYTICS_AGENT_TOOLS = [
  {
    name: "analytics.track",
    mcpTool: "analytics.track",
    scope: "analytics:track",
    description: "Ingérer un événement validé pour un sujet consentant.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: {type: "string"},
        eventId: {type: "string"},
        properties: {type: "object"},
        occurredAt: {type: "string"},
        identityId: {type: "string"},
        anonymousId: {type: "string"},
        userId: {type: "string"},
        source: {type: "string", enum: ["server", "client"]},
      },
    },
    audit: true,
  },
  {
    name: "analytics.query",
    mcpTool: "analytics.query",
    scope: "analytics:read",
    description: "Interroger un funnel, une rétention ou un segment avec des agrégats uniquement.",
    inputSchema: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: {type: "string", enum: ["funnel", "retention", "segment"]},
        funnelId: {type: "string"},
        segmentId: {type: "string"},
        period: {type: "string", enum: ["day", "week"]},
        periods: {type: "number"},
        start: {type: "string"},
        end: {type: "string"},
        windowSeconds: {type: "number"},
      },
    },
    audit: true,
  },
  {
    name: "analytics.cohort",
    mcpTool: "analytics.cohort",
    scope: "analytics:cohort",
    description: "Créer, lire ou calculer une cohorte consentante et autorisée.",
    inputSchema: {
      type: "object",
      properties: {
        action: {type: "string", enum: ["create", "list", "get", "compute"]},
        cohortId: {type: "string"},
        name: {type: "string"},
        criteria: {type: "object"},
        segmentId: {type: "string"},
        quota: {type: "number"},
        sampleRate: {type: "number"},
      },
    },
    audit: true,
  },
  {
    name: "analytics.retention.embeddings",
    mcpTool: "analytics.query",
    scope: "analytics:read",
    description: "Fournir les agrégats de rétention pertinents pour indexation sémantique (sans données individuelles).",
    inputSchema: {
      type: "object",
      properties: {
        period: {type: "string", enum: ["day", "week"]},
        periods: {type: "number"},
        segmentId: {type: "string"},
      },
    },
    audit: true,
  },
] as const

export function analyticsMcpToolNames(): string[] {
  return ANALYTICS_MCP_TOOLS.map(tool => tool.name)
}
