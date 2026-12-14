import { parsePageLimit, parsePageOffset } from './page_limit.js';
import { normalizeLastName } from './paged_response.js';

// Valid activity types
const VALID_TYPES = ['modified', 'added', 'call', 'flight', 'pairing'];

// Map of activity types to CouchDB view names
const VIEW_MAP = {
    modified: 'admin_recent_changes',
    added: 'admin_recent_additions',
    call: 'admin_recent_call_changes',
    flight: 'admin_recent_flight_changes',
    pairing: 'admin_recent_pairing_changes'
};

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

function parseActivityBound(raw) {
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

export class RecentActivityRequest {
    static DEFAULT_LIMIT = 20;

    constructor(data = {}) {
        this.type = data.type || '';
        this.offset = parsePageOffset(data.offset);
        this.limit = parsePageLimit(data.limit, RecentActivityRequest.DEFAULT_LIMIT);
        this.lastname = data.lastname == null ? '' : String(data.lastname);
        this.lastnameKey = normalizeLastName(this.lastname);
        this.recby = String(data.recby ?? '').trim().toLowerCase();

        this._fromParse = parseActivityBound(data.from);
        this._toParse = parseActivityBound(data.to);
        this.from = (!this._fromParse.empty && !this._fromParse.error) ? this._fromParse.value : '';
        this.to = (!this._toParse.empty && !this._toParse.error) ? this._toParse.value : '';
    }

    /**
     * Validates the request parameters
     * @returns {{valid: boolean, error?: string}}
     */
    validate() {
        if (!this.type) {
            return { valid: false, error: 'type parameter is required' };
        }
        if (!VALID_TYPES.includes(this.type)) {
            return { valid: false, error: `type must be one of: ${VALID_TYPES.join(', ')}` };
        }
        if (this._fromParse.error) {
            return { valid: false, error: FROM_ERROR };
        }
        if (this._toParse.error) {
            return { valid: false, error: TO_ERROR };
        }
        if (!this._fromParse.empty && !this._toParse.empty && this._fromParse.startMs > this._toParse.endMs) {
            return { valid: false, error: RANGE_ERROR };
        }
        return { valid: true };
    }

    /**
     * Returns the CouchDB view name based on type
     * @returns {string|null}
     */
    getViewName() {
        return VIEW_MAP[this.type] || null;
    }

    /**
     * Execution plan for CouchDB read and optional in-memory filters.
     * @returns {{path: 'A'|'B', view: string|null, startkey: string|null, endkey: string|null, offset: number, limit: number, filters: Object}}
     */
    plan() {
        const fromBound = this._fromParse.empty ? null : { kind: this._fromParse.kind, value: this._fromParse.value };
        const toBound = this._toParse.empty ? null : { kind: this._toParse.kind, value: this._toParse.value };
        const filtered = Boolean(
            this.lastnameKey || this.recby || fromBound || toBound
        );
        return {
            path: filtered ? 'B' : 'A',
            view: VIEW_MAP[this.type] || null,
            startkey: boundKey(toBound, 'to'),
            endkey: boundKey(fromBound, 'from'),
            offset: this.offset,
            limit: this.limit,
            filters: {
                lastnameKey: this.lastnameKey,
                recby: this.recby,
                from: fromBound,
                to: toBound
            }
        };
    }

    /**
     * Convert to query parameters for CouchDB
     * @returns {string}
     */
    toQueryParams() {
        const plan = this.plan();
        const params = new URLSearchParams();

        if (plan.path === 'A') {
            if (plan.offset > 0) {
                params.append('skip', plan.offset);
            }
            params.append('limit', plan.limit);
            params.append('descending', 'true');
        } else {
            params.append('descending', 'true');
            params.append('limit', ACTIVITY_FETCH_LIMIT);
            if (plan.startkey !== null) {
                params.append('startkey', JSON.stringify(plan.startkey));
            }
            if (plan.endkey !== null) {
                params.append('endkey', JSON.stringify(plan.endkey));
            }
        }

        return params.toString();
    }

    /**
     * Convert to JSON object
     * @returns {Object}
     */
    toJSON() {
        return {
            type: this.type,
            offset: this.offset,
            limit: this.limit,
            viewName: this.getViewName()
        };
    }
}