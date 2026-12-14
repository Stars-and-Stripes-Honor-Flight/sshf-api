import { parsePageLimit, parsePageOffset } from './page_limit.js';
import { normalizeLastName, prefixRange } from './paged_response.js';
import { QueryRequest } from './query_request.js';

export const SEARCH_TYPE_ERROR = 'Validation failed: type must be Veteran or Guardian';
export const SEARCH_PHONE_ERROR = 'Validation failed: phone_num must contain at least 3 numeric digits';

const PERSON_TYPES = ['Veteran', 'Guardian'];
const ANY_TYPE = '*';
export const PHONE_VIEW = 'all_by_scope_and_phone';
export const PHONE_FETCH_LIMIT = 10000;

const NAME_VIEWS = {
    all: 'all_by_type_and_name',
    status: 'all_by_status_type_and_name',
    flight: 'all_by_flight_type_and_name'
};

function normalizePhoneDigits(raw) {
    let digits = String(raw ?? '').replace(/[^0-9]/g, '');
    if (digits.length === 11 && digits.startsWith('1')) {
        digits = digits.slice(1);
    }
    return digits;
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

function buildPhonePlan(fields) {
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

function buildNamePlan(fields) {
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

export class SearchRequest {
    static PHONE_PREFILTER_FETCH_LIMIT = PHONE_FETCH_LIMIT;
    static DEFAULT_LIMIT = 25;

    constructor(data = {}) {
        this.limit = parsePageLimit(
            data.limit,
            SearchRequest.DEFAULT_LIMIT,
            QueryRequest.MAX_LIMIT
        );
        this.offset = parsePageOffset(data.offset);
        this.lastname = data.lastname || '';
        this.lastnameKey = normalizeLastName(this.lastname);
        this.status = data.status || 'Active';
        this.flight = data.flight || 'All';
        this.phone_num = data.phone_num || '';

        this.digitsOnlyPhone = normalizePhoneDigits(this.phone_num);
        if (this.phone_num && this.digitsOnlyPhone.length < 3) {
            throw new Error(SEARCH_PHONE_ERROR);
        }

        if (data.type === undefined || data.type === null) {
            this.type = null;
        } else if (data.type === 'Veteran' || data.type === 'Guardian') {
            this.type = data.type;
        } else {
            throw new Error(SEARCH_TYPE_ERROR);
        }

        this.validateAndNormalize();
    }

    validateAndNormalize() {
        if (this.status !== 'All' && this.flight !== 'All') {
            this.flight = 'All';
        }
    }

    isPhoneSearch() {
        return Boolean(this.phone_num);
    }

    plan() {
        const fields = {
            status: this.status,
            flight: this.flight,
            lastname: this.lastname,
            phone_num: this.phone_num,
            offset: this.offset,
            limit: this.limit,
            type: this.type
        };
        if (this.isPhoneSearch()) {
            return buildPhonePlan(fields);
        }
        return buildNamePlan(fields);
    }

    getViewName() {
        const plan = this.plan();
        if (plan.path === 'phone') {
            return plan.view;
        }
        return plan.listView;
    }

    toQueryParams() {
        const plan = this.plan();
        if (plan.path !== 'name') {
            return '';
        }
        const params = new URLSearchParams();
        params.append('limit', plan.couchLimit);
        params.append('startkey', JSON.stringify(plan.listStart));
        params.append('endkey', JSON.stringify(plan.listEnd));
        params.append('reduce', 'false');
        if (plan.offset > 0) {
            params.append('skip', plan.offset);
        }
        return params.toString();
    }

    toJSON() {
        return {
            limit: this.limit,
            offset: this.offset,
            lastname: this.lastname,
            type: this.type,
            status: this.status,
            flight: this.flight,
            phone_num: this.phone_num,
            viewName: this.getViewName()
        };
    }
}