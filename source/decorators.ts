import "reflect-metadata"

const TRACKED_EVENT = Symbol.for("@raiton/analytics:tracked-event")
const TRACKED_PROPERTIES = Symbol.for("@raiton/analytics:tracked-properties")
const PII_PROPERTIES = Symbol.for("@raiton/analytics:pii-properties")

export interface TrackedOptions {
  /** Event name emitted when the decorated method (or class) is tracked. */
  event?: string
  /** Static properties merged into the emitted analytics event. */
  properties?: Record<string, unknown>
}

export interface TrackedMetadata {
  event?: string
  properties: Record<string, unknown>
}

function trackedOf(target: Function): TrackedMetadata {
  return (Reflect.getMetadata(TRACKED_EVENT, target) as TrackedMetadata | undefined) ?? {properties: {}}
}

/** Declare a class or method as tracked. Metadata only: no global side effect. */
export function Tracked(options: TrackedOptions = {}): ClassDecorator & MethodDecorator {
  return (target: object, propertyKey?: string | symbol) => {
    const construct = typeof target === "function" ? target : target.constructor
    const current = trackedOf(construct)
    const previousProperties = propertyKey === undefined ? current.properties : ((Reflect.getMetadata(TRACKED_PROPERTIES, construct) as Record<string, Record<string, unknown>> | undefined)?.[String(propertyKey)] ?? {})
    const mergedProperties = {...previousProperties, ...(options.properties ?? {})}
    Reflect.defineMetadata(TRACKED_EVENT, {
      event: options.event ?? current.event,
      properties: propertyKey === undefined ? mergedProperties : current.properties,
    }, construct)
    if (propertyKey !== undefined) {
      const map = (Reflect.getMetadata(TRACKED_PROPERTIES, construct) as Record<string, Record<string, unknown>> | undefined) ?? {}
      map[String(propertyKey)] = mergedProperties
      Reflect.defineMetadata(TRACKED_PROPERTIES, map, construct)
    }
  }
}

export function trackedMetadata(target: Function): TrackedMetadata {
  return trackedOf(target)
}

export function trackedMethodProperties(target: Function, method: string): Record<string, unknown> {
  const map = (Reflect.getMetadata(TRACKED_PROPERTIES, target) as Record<string, Record<string, unknown>> | undefined) ?? {}
  return {...(map[method] ?? {})}
}

/** Mark a property as PII so instrumentation can minimize it before ingestion. */
export function Pii(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const construct = target.constructor
    const fields = new Set<string>((Reflect.getMetadata(PII_PROPERTIES, construct) as string[] | undefined) ?? [])
    fields.add(propertyKey)
    Reflect.defineMetadata(PII_PROPERTIES, [...fields], construct)
  }
}

export function piiProperties(target: Function): string[] {
  return [...((Reflect.getMetadata(PII_PROPERTIES, target) as string[] | undefined) ?? [])]
}
