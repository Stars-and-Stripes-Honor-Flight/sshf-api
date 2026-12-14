/**
 * Expected GET /search contract for issues #205 and #70.
 *
 * Production code does not implement this yet. Tests compare SearchRequest
 * and the route against these builders. Keep the key layout here and in the
 * view tests the same.
 *
 * Name list and name count both read the new lowercased-key views. The type
 * slot is "Veteran", "Guardian", or ANY_TYPE ("*"). "*" is not a document
 * type and not a query value. It sorts as its own type slot: a range whose
 * type component is "*" on both bounds cannot include Veteran or Guardian
 * rows, because CouchDB compares that component before the last-name
 * component. The query parser rejects type "*" with the type 400.
 *
 * Untyped search uses "*": list [scope..., "*", prefixRange], then one
 * _count read on those same bounds. Typed search uses the requested type
 * for both reads. group_level stays 1 for [type, last] and 2 for
 * [status|flight, type, last]. The old name views and all_by_phone_number2
 * are not read by GET /search.
 *
 * Phone keys are a 5-tuple:
 *   [scopeKind, scopeValue, type, mode, digits]
 * scopeKind is "all" | "status" | "flight".
 * scopeValue is "" for all, the status for status, and the flight id for
 * flight. scopeKind stays so an empty status does not collide with "all".
 * The request forces flight to All when status is not All, so there is no
 * status+flight scope and no second scope slot. mode is "prefix" or "last4".
 */
import { parsePageLimit, parsePageOffset } from '../models/page_limit.js';
import { prefixRange } from '../models/paged_response.js';
import { QueryRequest } from '../models/query_request.js';

export const PERSON_TYPES = ['Veteran', 'Guardian'];
export const ANY_TYPE = '*';
export const PHONE_FETCH_LIMIT = 10000;
export const PHONE_VIEW = 'all_by_scope_and_phone';

export const TYPE_ERROR = 'Validation failed: type must be Veteran or Guardian';
export const PHONE_ERROR = 'Validation failed: phone_num must contain at least 3 numeric digits';
export const COUNT_ERROR = 'Failed to count search results';
export const SEARCH_ERROR = 'Failed to search';

export const NAME_VIEWS = {
    all: 'all_by_type_and_name',
    status: 'all_by_status_type_and_name',
    flight: 'all_by_flight_type_and_name'
};

const NAME_COUNT_VIEWS = [
    NAME_VIEWS.all,
    NAME_VIEWS.status,
    NAME_VIEWS.flight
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

function forceFlight(status, flight) {
    if (status !== 'All' && flight !== 'All') {
        return 'All';
    }
    return flight;
}

function nameScope(fields) {
    const status = fields.status;
    const flight = forceFlight(status, fields.flight);
    const range = prefixRange(fields.lastname);
    const typeSlot = fields.type || ANY_TYPE;
    let scopeParts = [];
    let view = NAME_VIEWS.all;
    let countGroupLevel = 1;

    if (status !== 'All') {
        scopeParts = [status];
        view = NAME_VIEWS.status;
        countGroupLevel = 2;
    } else if (flight !== 'All') {
        scopeParts = [flight];
        view = NAME_VIEWS.flight;
        countGroupLevel = 2;
    }

    const start = [...scopeParts, typeSlot, range.startkey];
    const end = [...scopeParts, typeSlot, range.endkey];
    return {
        status,
        flight,
        lastnameKey: range.startkey,
        listView: view,
        countView: view,
        listReduce: false,
        listStart: start,
        listEnd: end,
        countGroupLevel,
        types: [typeSlot],
        counts: [{ type: typeSlot, start, end }]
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
    flight = forceFlight(status, flight);
    if (flight !== 'All') {
        return { status, flight, scopeKind: 'flight', scopeValue: flight };
    }
    if (status !== 'All') {
        return { status, flight, scopeKind: 'status', scopeValue: status };
    }
    return { status, flight, scopeKind: 'all', scopeValue: '' };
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
            const prefix = [scope.scopeKind, scope.scopeValue, personType, mode];
            if (mode === 'prefix') {
                reads.push({
                    mode,
                    type: personType,
                    start: [...prefix, digits],
                    end: [...prefix, `${digits}\ufff0`]
                });
            } else {
                reads.push({
                    mode,
                    type: personType,
                    key: [...prefix, digits]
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
        scopeValue: scope.scopeValue,
        type: fields.type,
        types,
        status: scope.status,
        flight: scope.flight,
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
        ['all', ''],
        ['status', status],
        ['flight', flightId]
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
        for (const [scopeKind, scopeValue] of phoneScopeTuples(doc)) {
            emits.push({
                key: [scopeKind, scopeValue, doc.type, 'prefix', phone.digits],
                phone
            });
            if (phone.digits.length >= 4) {
                emits.push({
                    key: [
                        scopeKind,
                        scopeValue,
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
