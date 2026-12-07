/**
 * The plugin protocol version understood by this SDK.
 *
 * Bump the major number only for breaking capability/signature changes. Plugin
 * manifests may omit `apiVersion`; `definePlugin()` and `validatePlugin()` fill
 * in the current version automatically.
 */
export const PLUGIN_API_VERSION = '1';

/** Major version used for compatibility checks. */
export const SUPPORTED_PLUGIN_API_MAJOR = Number(PLUGIN_API_VERSION.split('.')[0]);

/** Returns true when a manifest `apiVersion` can run on this SDK. */
export function isSupportedPluginApiVersion(value: string | undefined): boolean {
  if (value === undefined || value === '') return true;
  const major = Number(value.split('.')[0]);
  return Number.isInteger(major) && major === SUPPORTED_PLUGIN_API_MAJOR;
}
