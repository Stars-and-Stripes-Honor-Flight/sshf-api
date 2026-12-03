import { QueryRequest } from './query_request.js';

export const MAX_PAGE_LIMIT = QueryRequest.MAX_LIMIT;

/**
 * Parse a caller-supplied page size for a CouchDB view query.
 * Accepts a positive integer (number or digit string, surrounding whitespace allowed)
 * and clamps it to MAX_PAGE_LIMIT. Anything else, including repeated query values,
 * falls back to defaultLimit.
 * @param {*} rawLimit
 * @param {number} defaultLimit
 * @returns {number}
 */
export function parsePageLimit(rawLimit, defaultLimit) {
    let parsed;
    if (typeof rawLimit === 'number') {
        parsed = Number.isInteger(rawLimit) ? rawLimit : NaN;
    } else if (typeof rawLimit === 'string' && /^\s*[0-9]+\s*$/.test(rawLimit)) {
        parsed = parseInt(rawLimit, 10);
    } else {
        parsed = NaN;
    }

    if (Number.isNaN(parsed) || parsed < 1) {
        return defaultLimit;
    }
    return Math.min(parsed, MAX_PAGE_LIMIT);
}
