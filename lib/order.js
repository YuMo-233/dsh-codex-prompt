/**
 * Shared section ordering constants.
 *
 * All values sit far below 0 so the Codex prompt is always the first section.
 * Kept in one module so guard.js and bridge.js cannot drift apart.
 */
export const OUR_SECTION_ORDER = Number.MIN_SAFE_INTEGER
export const BRIDGE_ORDER = OUR_SECTION_ORDER + 1
export const RETIRE_ORDER = OUR_SECTION_ORDER + 2
