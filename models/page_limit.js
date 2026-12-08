export const MAX_PAGE_LIMIT = 101;
export const MAX_PAGE_OFFSET = 10000;

function parseStrictNonNegativeInt(rawValue) {
    if (typeof rawValue === 'number') {
        return Number.isInteger(rawValue) ? rawValue : NaN;
    }
    if (typeof rawValue === 'string' && /^\s*[0-9]+\s*$/.test(rawValue)) {
        return parseInt(rawValue, 10);
    }
    return NaN;
}

/**
 * Parse a caller-supplied page size for a CouchDB view query.
 * Accepts a positive integer (number or digit string, surrounding whitespace allowed)
 * and clamps it to maxLimit (default MAX_PAGE_LIMIT). Anything else, including repeated
 * query values, falls back to defaultLimit.
 * @param {*} rawLimit
 * @param {number} defaultLimit
 * @param {number} [maxLimit=MAX_PAGE_LIMIT]
 * @returns {number}
 */
export function parsePageLimit(rawLimit, defaultLimit, maxLimit = MAX_PAGE_LIMIT) {
    const parsed = parseStrictNonNegativeInt(rawLimit);
    if (Number.isNaN(parsed) || parsed < 1) {
        return defaultLimit;
    }
    return Math.min(parsed, maxLimit);
}

/**
 * Parse a caller-supplied pagination offset for a CouchDB view query.
 * Accepts a non-negative integer (number or digit string, surrounding whitespace allowed)
 * and clamps it to MAX_PAGE_OFFSET. Anything else, including negative or repeated query
 * values, falls back to 0.
 * @param {*} rawOffset
 * @returns {number}
 */
export function parsePageOffset(rawOffset) {
    const parsed = parseStrictNonNegativeInt(rawOffset);
    if (Number.isNaN(parsed) || parsed < 0) {
        return 0;
    }
    return Math.min(parsed, MAX_PAGE_OFFSET);
}