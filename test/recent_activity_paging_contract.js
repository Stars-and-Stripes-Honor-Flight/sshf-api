/**
 * Pinned contract for GET /recent-activity paging and filters (issue #207).
 *
 * Production code does not import this file. Model tests compare
 * RecentActivityRequest.plan() to activityPlan(). Route tests build the
 * CouchDB URL and the filtered page from the same rules.
 *
 * Path A is no lastname, recby, from, or to filter. lastname that
 * normalizes to empty, recby that trims to empty, and blank from/to are
 * not filters. Path A is today's read: skip only when offset > 0, limit
 * equal to the page size (not limit+1), descending=true, no startkey or
 * endkey. total_rows is the view's own total_rows. has_more is
 * offset + returned rows < that total. There is no second read.
 *
 * Path B is any real filter. One descending read, newest first, limit
 * 10000, no skip. startkey is the inclusive "to" end and endkey is the
 * inclusive "from" end. A date-only bound is YYYY-MM-DD. Its startkey is
 * that date plus "\ufff0" so the whole UTC day is included. Its endkey is
 * the bare date, which sorts before every ISO timestamp on that day,
 * with or without milliseconds. A timestamp bound is the trimmed caller
 * string, used as the key unchanged. Node then keeps rows with
 * lastNamePrefixMatch on value.last and a lowercase contains on
 * value.recby, and pages that array with pageFromArray. The view's
 * total_rows is not the response total.
 *
 * Questions A (whether production has more than 10000 person rows) and B
 * (whether every history id is YYYY-MM-DDThh:mm:ssZ) are unanswered. These
 * tests do not assume either answer. They pin the 10000 cap and the
 * warning, and they compare date bounds as text keys.
 */
import { parsePageLimit, parsePageOffset } from '../models/page_limit.js';
import { normalizeLastName } from '../models/paged_response.js';

export const ACTIVITY_VIEWS = Object.freeze({
    modified: 'admin_recent_changes',
    added: 'admin_recent_additions',
    call: 'admin_recent_call_changes',
    flight: 'admin_recent_flight_changes',
    pairing: 'admin_recent_pairing_changes'
});

export const ACTIVITY_DEFAULT_LIMIT = 20;
export const ACTIVITY_FETCH_LIMIT = 10000;

export const FROM_ERROR = 'from must be a UTC date (YYYY-MM-DD) or timestamp (YYYY-MM-DDThh:mm:ss[.sss]Z)';
export const TO_ERROR = 'to must be a UTC date (YYYY-MM-DD) or timestamp (YYYY-MM-DDThh:mm:ss[.sss]Z)';
export const RANGE_ERROR = 'from must not be later than to';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

function calendarOk(year, month, day, hour, minute, second, millis) {
    if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59 || millis > 999) {
        return false;
    }
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day
        && date.getUTCHours() === hour
        && date.getUTCMinutes() === minute
        && date.getUTCSeconds() === second
        && date.getUTCMilliseconds() === millis;
}

/**
 * Parse one from/to value.
 * Empty, missing, or whitespace is no filter.
 * YYYY-MM-DD is a whole UTC day. A timestamp is
 * YYYY-MM-DDThh:mm:ssZ with an optional 1 to 3 digit fraction.
 * Calendar overflow (2026-02-31) and any other text is an error.
 * Fractional seconds count as a fraction of a second: ".1" is 100ms.
 * @param {*} raw
 * @returns {{empty: true}|{error: true}|{empty: false, kind: string, value: string, startMs: number, endMs: number}}
 */
export function parseActivityBound(raw) {
    if (raw === undefined || raw === null) {
        return { empty: true };
    }
    if (typeof raw !== 'string') {
        return { error: true };
    }
    const value = raw.trim();
    if (value === '') {
        return { empty: true };
    }
    const dateMatch = DATE_ONLY.exec(value);
    if (dateMatch) {
        const year = Number(dateMatch[1]);
        const month = Number(dateMatch[2]);
        const day = Number(dateMatch[3]);
        if (!calendarOk(year, month, day, 0, 0, 0, 0)) {
            return { error: true };
        }
        return {
            empty: false,
            kind: 'date',
            value,
            startMs: Date.UTC(year, month - 1, day, 0, 0, 0, 0),
            endMs: Date.UTC(year, month - 1, day, 23, 59, 59, 999)
        };
    }
    const timeMatch = TIMESTAMP.exec(value);
    if (timeMatch) {
        const year = Number(timeMatch[1]);
        const month = Number(timeMatch[2]);
        const day = Number(timeMatch[3]);
        const hour = Number(timeMatch[4]);
        const minute = Number(timeMatch[5]);
        const second = Number(timeMatch[6]);
        const fraction = timeMatch[7];
        const millis = fraction === undefined ? 0 : Number(fraction.padEnd(3, '0'));
        if (!calendarOk(year, month, day, hour, minute, second, millis)) {
            return { error: true };
        }
        const instant = Date.UTC(year, month - 1, day, hour, minute, second, millis);
        return {
            empty: false,
            kind: 'timestamp',
            value,
            startMs: instant,
            endMs: instant
        };
    }
    return { error: true };
}

function boundKey(bound, role) {
    if (!bound) {
        return null;
    }
    if (role === 'to' && bound.kind === 'date') {
        return `${bound.value}\ufff0`;
    }
    return bound.value;
}

/**
 * @param {Object} [data]
 * @returns {{path: 'A'|'B', view: string|null, startkey: string|null, endkey: string|null, offset: number, limit: number, filters: Object}}
 */
export function activityPlan(data = {}) {
    const type = data.type || '';
    const lastname = data.lastname == null ? '' : String(data.lastname);
    const lastnameKey = normalizeLastName(lastname);
    const recby = String(data.recby ?? '').trim().toLowerCase();
    const from = parseActivityBound(data.from);
    const to = parseActivityBound(data.to);
    if (from.error) {
        throw new Error(FROM_ERROR);
    }
    if (to.error) {
        throw new Error(TO_ERROR);
    }
    if (!from.empty && !to.empty && from.startMs > to.endMs) {
        throw new Error(RANGE_ERROR);
    }
    const fromBound = from.empty ? null : { kind: from.kind, value: from.value };
    const toBound = to.empty ? null : { kind: to.kind, value: to.value };
    const filtered = Boolean(lastnameKey || recby || fromBound || toBound);
    return {
        path: filtered ? 'B' : 'A',
        view: ACTIVITY_VIEWS[type] || null,
        startkey: boundKey(toBound, 'to'),
        endkey: boundKey(fromBound, 'from'),
        offset: parsePageOffset(data.offset),
        limit: parsePageLimit(data.limit, ACTIVITY_DEFAULT_LIMIT),
        filters: {
            lastnameKey,
            recby,
            from: fromBound,
            to: toBound
        }
    };
}

export function truncationWarning(viewName) {
    return `GET /recent-activity read ${ACTIVITY_FETCH_LIMIT} rows from ${viewName}; results may be truncated`;
}
