/**
 * Expected GET /search contract for issues #205 and #70.
 *
 * Production code does not implement this yet. Tests compare SearchRequest
 * and the route against these builders. Keep the key layout here and in the
 * view tests the same.
 *
 * Name list keys use prefixRange (lowercase, apostrophes, periods, and all
 * whitespace removed, hyphens kept). Untyped list reads the existing view.
 * Typed list reads the new view. Counts always read the new _count view,
 * one query per type, Veteran then Guardian.
 *
 * Phone keys are a 6-tuple:
 *   [scopeKind, scopeStatus, scopeFlight, type, mode, digits]
 * scopeKind is "all" | "status" | "flight" | "status+flight".
 * The unused scope slot is "". mode is "prefix" or "last4".
 */
import { parsePageLimit, parsePageOffset } from '../models/page_limit.js';
import { prefixRange } from '../models/paged_response.js';
import { QueryRequest } from '../models/query_request.js';

export const PERSON_TYPES = ['Veteran', 'Guardian'];
export const PHONE_FETCH_LIMIT = 10000;
export const PHONE_VIEW = 'all_by_scope_and_phone';

export const TYPE_ERROR = 'Validation failed: type must be Veteran or Guardian';
export const PHONE_ERROR = 'Validation failed: phone_num must contain at least 3 numeric digits';
export const COUNT_ERROR = 'Failed to count search results';
export const SEARCH_ERROR = 'Failed to search';

export const NAME_VIEWS = {
    allList: 'all_by_name',
    allCount: 'all_by_type_and_name',
    statusList: 'all_by_status_and_name',
    statusCount: 'all_by_status_type_and_name',
    flightList: 'all_by_flight_and_name',
    flightCount: 'all_by_flight_type_and_name'
};

const NAME_COUNT_VIEWS = [
    NAME_VIEWS.allCount,
    NAME_VIEWS.statusCount,
    NAME_VIEWS.flightCount
];

export function isNameCountView(viewName) {
    return NAME_COUNT_VIEWS.includes(viewName);
}

export function normalizePhoneDigits(raw) {
    let digits = String(raw ?? '').replace(/[^0-9]/g, '');
    if (digits.length === 11 && digits.startsWith('1')) {
        digits = digits.slice(1);
    }
    return digits;
}

export function providedPhoneDigits(rawPhone) {
    if (!rawPhone) {
        return '';
    }
    return normalizePhoneDigits(rawPhone);
}

function defaults(input) {
    return {
        status: input.status || 'Active',
        flight: input.flight || 'All',
        lastname: input.lastname || '',
        phone_num: input.phone_num || '',
        limit: parsePageLimit(input.limit, 25, QueryRequest.MAX_LIMIT),
        offset: parsePageOffset(input.offset),
        type: input.type === undefined || input.type === null ? null : input.type
    };
}

function nameScope(fields) {
    let { status, flight } = fields;
    if (status !== 'All' && flight !== 'All') {
        flight = 'All';
    }
    const range = prefixRange(fields.lastname);
    const types = fields.type ? [fields.type] : PERSON_TYPES.slice();

    if (status !== 'All') {
        const countFor = (personType) => ({
            type: personType,
            start: [status, personType, range.startkey],
            end: [status, personType, range.endkey]
        });
        const typed = Boolean(fields.type);
        return {
            status,
            flight,
            lastnameKey: range.startkey,
            listView: typed ? NAME_VIEWS.statusCount : NAME_VIEWS.statusList,
            countView: NAME_VIEWS.statusCount,
            listReduce: typed ? false : null,
            listStart: typed ? [status, fields.type, range.startkey] : [status, range.startkey],
            listEnd: typed ? [status, fields.type, range.endkey] : [status, range.endkey],
            countGroupLevel: 2,
            types,
            counts: types.map(countFor)
        };
    }

    if (flight !== 'All') {
        const countFor = (personType) => ({
            type: personType,
            start: [flight, personType, range.startkey],
            end: [flight, personType, range.endkey]
        });
        const typed = Boolean(fields.type);
        return {
            status,
            flight,
            lastnameKey: range.startkey,
            listView: typed ? NAME_VIEWS.flightCount : NAME_VIEWS.flightList,
            countView: NAME_VIEWS.flightCount,
            listReduce: typed ? false : null,
            listStart: typed ? [flight, fields.type, range.startkey] : [flight, range.startkey],
            listEnd: typed ? [flight, fields.type, range.endkey] : [flight, range.endkey],
            countGroupLevel: 2,
            types,
            counts: types.map(countFor)
        };
    }

    const countFor = (personType) => ({
        type: personType,
        start: [personType, range.startkey],
        end: [personType, range.endkey]
    });
    const typed = Boolean(fields.type);
    return {
        status,
        flight,
        lastnameKey: range.startkey,
        listView: typed ? NAME_VIEWS.allCount : NAME_VIEWS.allList,
        countView: NAME_VIEWS.allCount,
        listReduce: typed ? false : null,
        listStart: typed ? [fields.type, range.startkey] : [range.startkey],
        listEnd: typed ? [fields.type, range.endkey] : [range.endkey],
        countGroupLevel: 1,
        types,
        counts: types.map(countFor)
    };
}

export function namePlan(input = {}) {
    const fields = defaults(input);
    const scope = nameScope(fields);
    return {
        path: 'name',
        listView: scope.listView,
        countView: scope.countView,
        type: fields.type,
        types: scope.types,
        status: scope.status,
        flight: scope.flight,
        lastname: fields.lastname,
        lastnameKey: scope.lastnameKey,
        offset: fields.offset,
        limit: fields.limit,
        couchLimit: fields.limit + 1,
        listReduce: scope.listReduce,
        listStart: scope.listStart,
        listEnd: scope.listEnd,
        countGroupLevel: scope.countGroupLevel,
        counts: scope.counts
    };
}

function phoneScope(status, flight) {
    if (status !== 'All' && flight !== 'All') {
        return { scopeKind: 'status+flight', scopeStatus: status, scopeFlight: flight };
    }
    if (flight !== 'All') {
        return { scopeKind: 'flight', scopeStatus: '', scopeFlight: flight };
    }
    if (status !== 'All') {
        return { scopeKind: 'status', scopeStatus: status, scopeFlight: '' };
    }
    return { scopeKind: 'all', scopeStatus: '', scopeFlight: '' };
}

export function phonePlan(input = {}) {
    const fields = defaults(input);
    const digits = normalizePhoneDigits(fields.phone_num);
    const scope = phoneScope(fields.status, fields.flight);
    const types = fields.type ? [fields.type] : PERSON_TYPES.slice();
    const modes = digits.length === 4 ? ['prefix', 'last4'] : ['prefix'];
    const reads = [];

    for (const mode of modes) {
        for (const personType of types) {
            if (mode === 'prefix') {
                reads.push({
                    mode,
                    type: personType,
                    start: [
                        scope.scopeKind,
                        scope.scopeStatus,
                        scope.scopeFlight,
                        personType,
                        'prefix',
                        digits
                    ],
                    end: [
                        scope.scopeKind,
                        scope.scopeStatus,
                        scope.scopeFlight,
                        personType,
                        'prefix',
                        `${digits}\ufff0`
                    ]
                });
            } else {
                reads.push({
                    mode,
                    type: personType,
                    key: [
                        scope.scopeKind,
                        scope.scopeStatus,
                        scope.scopeFlight,
                        personType,
                        'last4',
                        digits
                    ]
                });
            }
        }
    }

    return {
        path: 'phone',
        view: PHONE_VIEW,
        digits,
        modes,
        scopeKind: scope.scopeKind,
        scopeStatus: scope.scopeStatus,
        scopeFlight: scope.scopeFlight,
        type: fields.type,
        types,
        status: fields.status,
        flight: fields.flight,
        lastname: fields.lastname,
        offset: fields.offset,
        limit: fields.limit,
        fetchLimit: PHONE_FETCH_LIMIT,
        reads
    };
}

export function phoneScopeTuples(doc) {
    const status = (doc.flight && doc.flight.status) || '';
    const flightId = (doc.flight && doc.flight.id) || '';
    return [
        ['all', '', ''],
        ['status', status, ''],
        ['flight', '', flightId],
        ['status+flight', status, flightId]
    ];
}

/**
 * Phones a Veteran or Guardian record emits, day then evening then mobile.
 * A later field with the same normalized digits is dropped.
 * @returns {{type: string, raw: string, digits: string}[]}
 */
export function phonesToIndex(doc) {
    if (!doc || (doc.type !== 'Veteran' && doc.type !== 'Guardian') || !doc.address) {
        return [];
    }
    const fields = [
        ['day', doc.address.phone_day],
        ['evening', doc.address.phone_eve],
        ['mobile', doc.address.phone_mbl]
    ];
    const kept = [];
    const seen = new Set();
    for (const [type, raw] of fields) {
        if (typeof raw !== 'string' || raw.length <= 4) {
            continue;
        }
        const digits = normalizePhoneDigits(raw);
        if (!digits || seen.has(digits)) {
            continue;
        }
        seen.add(digits);
        kept.push({ type, raw, digits });
    }
    return kept;
}

export function expectedPhoneEmits(doc) {
    const phones = phonesToIndex(doc);
    const emits = [];
    for (const phone of phones) {
        for (const [scopeKind, scopeStatus, scopeFlight] of phoneScopeTuples(doc)) {
            emits.push({
                key: [scopeKind, scopeStatus, scopeFlight, doc.type, 'prefix', phone.digits],
                phone
            });
            if (phone.digits.length >= 4) {
                emits.push({
                    key: [
                        scopeKind,
                        scopeStatus,
                        scopeFlight,
                        doc.type,
                        'last4',
                        phone.digits.slice(-4)
                    ],
                    phone
                });
            }
        }
    }
    return emits;
}
