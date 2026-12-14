/**
 * In-memory paging and last-name prefix helpers for GET /waitlist.
 */

export function pageFromArray(items, offset, limit) {
    const total_rows = items.length;
    const rows = items.slice(offset, offset + limit);
    const has_more = offset + limit < total_rows;
    return {
        rows,
        total_rows,
        offset,
        has_more
    };
}

export function splitLimitPlusOne(sourceRows, limit) {
    if (sourceRows.length > limit) {
        return {
            rows: sourceRows.slice(0, limit),
            has_more: true
        };
    }
    return {
        rows: sourceRows.slice(),
        has_more: false
    };
}

export function normalizeLastName(last) {
    return String(last ?? '')
        .replace(/['.\s]/g, '')
        .toLowerCase();
}

export function lastNamePrefixMatch(lastName, prefix) {
    const normalizedPrefix = normalizeLastName(prefix ?? '');
    if (normalizedPrefix === '') {
        return true;
    }
    const normalizedName = normalizeLastName(lastName);
    return normalizedName.startsWith(normalizedPrefix);
}

export function prefixRange(prefix) {
    const startkey = normalizeLastName(prefix);
    return {
        startkey,
        endkey: `${startkey}\ufff0`
    };
}