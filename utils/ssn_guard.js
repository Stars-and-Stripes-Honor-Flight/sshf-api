const FORMATTED_SSN = /(?<!\d)\d{3}[-\s]\d{2}[-\s]\d{4}(?!\d)/g;
const CONTEXTUAL_SSN = /(\b(?:ssn|ss\s*#|social\s+security(?:\s*(?:number|no\.?|#))?)\s*[:#-]?\s*)\d{9}(?!\d)/gi;

const FORMATTED_SSN_TEST = /(?<!\d)\d{3}[-\s]\d{2}[-\s]\d{4}(?!\d)/;
const CONTEXTUAL_SSN_TEST = /\b(?:ssn|ss\s*#|social\s+security(?:\s*(?:number|no\.?|#))?)\s*[:#-]?\s*\d{9}(?!\d)/i;

/**
 * Return true if the string contains a formatted or contextual SSN.
 * @param {unknown} value
 * @returns {boolean}
 */
export function containsSsn(value) {
    if (typeof value !== 'string' || value.trim() === '') {
        return false;
    }
    return FORMATTED_SSN_TEST.test(value) || CONTEXTUAL_SSN_TEST.test(value);
}

/**
 * Scrub formatted or contextual SSNs from a string for safe logging or display.
 * @param {unknown} value
 * @returns {string}
 */
export function redactSsn(value) {
    if (typeof value !== 'string') {
        return '';
    }
    return value
        .replace(FORMATTED_SSN, '[REDACTED_SSN]')
        .replace(CONTEXTUAL_SSN, '$1[REDACTED_SSN]');
}
