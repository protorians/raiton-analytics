import AnalyticsCommand from "../commands/definitions.ts"

/**
 * Fallback registry used by the standalone `raiton-analytics` binary in packaged
 * builds where the command directory cannot be scanned.
 */
export const AnalyticsCommandsRegistry = [AnalyticsCommand]
export default AnalyticsCommandsRegistry
