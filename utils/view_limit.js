/**
 * Caller-supplied CouchDB view limits. CouchDB returns as many rows as the
 * limit allows and the API buffers the whole body, so every caller limit must
 * be bounded here before it reaches a view query.
 */
export const MAX_VIEW_LIMIT = 100;

/**
 * Parse a caller-supplied limit into an integer from 1 to MAX_VIEW_LIMIT.
 * Missing, non-numeric, and values below 1 fall back to defaultLimit.
 * @param {*} rawLimit
 * @param {number} defaultLimit
 * @returns {number}
 */
export function parseViewLimit(rawLimit, defaultLimit) {
    const parsed = parseInt(rawLimit, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
        return defaultLimit;
    }
    return Math.min(parsed, MAX_VIEW_LIMIT);
}
