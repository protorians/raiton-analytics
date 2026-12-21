import crypto from "node:crypto"

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return JSON.stringify(value ?? null)
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

export function sha256(value: unknown): string {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : canonicalJson(value)).digest("hex")
}

export function checksumOf(value: unknown): string {
  return `sha256:${sha256(value)}`
}

export function deepClone<T>(value: T): T {
  if (value === undefined) return value
  if (typeof structuredClone === "function") return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

export function deepEqual(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

/** Returns true when every key/value pair of `subset` matches `candidate`. */
export function matchesSubset(candidate: Record<string, unknown>, subset?: Record<string, unknown>): boolean {
  if (!subset) return true
  for (const [key, expected] of Object.entries(subset)) {
    if (!deepEqual(candidate[key], expected)) return false
  }
  return true
}

const SECRET_KEY = /pass(word)?|token|secret|pin|api[-_]?key|authorization|cookie|credential|private[-_]?key/i

export function sanitizeSecrets<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => sanitizeSecrets(item)) as unknown as T
  if (typeof value !== "object") return value
  if (value instanceof Date) return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key)) output[key] = "[redacted]"
    else output[key] = sanitizeSecrets(entry)
  }
  return output as T
}

export function piiBaseKey(key: string): string {
  const last = key.split(".").pop() ?? key
  return last.replace(/^[$_]+/, "").toLowerCase()
}

export function isPiiKey(key: string, piiFields: readonly string[]): boolean {
  const base = piiBaseKey(key)
  if (piiFields.some(field => field.toLowerCase() === base)) return true
  return base === "userid" || base === "anonymousid" ? false : /^(e?mail|phone|fullname|address|ssn|ip|creditcard)$/.test(base)
}

/**
 * Remove PII keys that are not explicitly allowed. Used for minimization before
 * storage and before CDP delivery.
 */
export function stripPii<T>(value: T, piiFields: readonly string[], allowed: readonly string[] = []): T {
  const allowedSet = new Set(allowed.map(field => piiBaseKey(field)))
  const walk = (entry: unknown): unknown => {
    if (entry === null || entry === undefined) return entry
    if (Array.isArray(entry)) return entry.map(walk)
    if (typeof entry !== "object") return entry
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
      if (isPiiKey(key, piiFields) && !allowedSet.has(piiBaseKey(key))) continue
      output[key] = walk(item)
    }
    return output
  }
  return walk(value) as T
}

export function containsPii(value: unknown, piiFields: readonly string[]): boolean {
  if (value === null || value === undefined) return false
  if (Array.isArray(value)) return value.some(item => containsPii(item, piiFields))
  if (typeof value !== "object") return false
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isPiiKey(key, piiFields)) return true
    if (containsPii(item, piiFields)) return true
  }
  return false
}

/** Sanitize an event/audit payload: secrets are redacted, PII keys are hidden. */
export function sanitizePayload<T>(value: T, piiFields: readonly string[] = []): T {
  const secrets = sanitizeSecrets(value)
  if (!piiFields.length) return secrets
  const walk = (entry: unknown): unknown => {
    if (entry === null || entry === undefined) return entry
    if (Array.isArray(entry)) return entry.map(walk)
    if (typeof entry !== "object") return entry
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
      if (SECRET_KEY.test(key) || isPiiKey(key, piiFields)) output[key] = "[redacted]"
      else output[key] = walk(item)
    }
    return output
  }
  return walk(secrets) as T
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

export function deterministicRatio(seed: string): number {
  const hex = sha256(seed).slice(0, 12)
  return parseInt(hex, 16) / 0xffffffffffff
}

export function deterministicSelected(seed: string, rate: number): boolean {
  if (rate >= 1) return true
  if (rate <= 0) return false
  return deterministicRatio(seed) < rate
}

export function startOfUtcDay(timestampMs: number): number {
  const date = new Date(timestampMs)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/** Start of the UTC week (Monday 00:00:00 UTC). */
export function startOfUtcWeek(timestampMs: number): number {
  const day = new Date(startOfUtcDay(timestampMs))
  const weekday = (day.getUTCDay() + 6) % 7
  return day.getTime() - weekday * 86400_000
}

export function periodStart(timestampMs: number, period: "day" | "week"): number {
  return period === "week" ? startOfUtcWeek(timestampMs) : startOfUtcDay(timestampMs)
}

export function periodLengthMs(period: "day" | "week"): number {
  return period === "day" ? 86400_000 : 7 * 86400_000
}

export function periodLabel(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10)
}

export const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

export function booleanOption(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback
  if (typeof value === "boolean") return value
  return String(value) === "true" || String(value) === "1"
}

export function listOption(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).flatMap(item => item.split(",")).map(item => item.trim()).filter(Boolean)
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean)
  return []
}
