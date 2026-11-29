export const CONFLICT_CODES = Object.freeze({
    Vietnam: 'VN',
    Korea: 'K',
    'Cold War': 'CW',
    'Gulf War': 'GW'
});

export const BRANCH_CODES = Object.freeze({
    Army: 'A',
    'Air Force': 'AF',
    Navy: 'N',
    Marines: 'M',
    'Coast Guard': 'CG'
});

export const MED_LEVEL_LABELS = Object.freeze({
    1: '1.0',
    2: '2.0',
    3: '3.0',
    4: '4.0',
    3.5: '3.5'
});

/**
 * @param {unknown} value
 * @returns {string}
 */
export function conflictCode(value) {
    if (value === null || value === undefined || value === '') {
        return '';
    }
    if (typeof value !== 'string') {
        return String(value);
    }
    return Object.prototype.hasOwnProperty.call(CONFLICT_CODES, value)
        ? CONFLICT_CODES[value]
        : value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function branchCode(value) {
    if (value === null || value === undefined || value === '') {
        return '';
    }
    if (typeof value !== 'string') {
        return String(value);
    }
    return Object.prototype.hasOwnProperty.call(BRANCH_CODES, value)
        ? BRANCH_CODES[value]
        : value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function medLevelLabel(value) {
    if (value === null || value === undefined || value === '') {
        return '';
    }
    const asString = typeof value === 'string' ? value : String(value);
    if (Object.prototype.hasOwnProperty.call(MED_LEVEL_LABELS, asString)) {
        return MED_LEVEL_LABELS[asString];
    }
    const trimmed = asString.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        const asNumber = Number(trimmed);
        if (Object.prototype.hasOwnProperty.call(MED_LEVEL_LABELS, asNumber)) {
            return MED_LEVEL_LABELS[asNumber];
        }
        return asNumber.toFixed(1);
    }
    return asString;
}