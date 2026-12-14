import { parsePageOffset } from './page_limit.js';
import { normalizeLastName } from './paged_response.js';
import { REVIEW_APPLICATION_STATUSES } from './review_application.js';

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 500;

const STATUS_ERROR = 'Invalid application status';
const TYPE_ERROR = 'Application type must be VeteranApp or GuardianApp';

const APPLICATION_TYPES = ['VeteranApp', 'GuardianApp'];

function parseReviewListLimit(rawLimit) {
    let parsed;
    if (Array.isArray(rawLimit) && rawLimit.length === 1) {
        parsed = parseInt(rawLimit[0], 10);
    } else {
        parsed = parseInt(rawLimit, 10);
    }
    if (Number.isNaN(parsed)) {
        return DEFAULT_LIMIT;
    }
    return Math.min(Math.max(parsed, 1), MAX_LIMIT);
}

function parseType(rawType) {
    if (rawType === undefined || rawType === null) {
        return null;
    }
    if (typeof rawType !== 'string') {
        return rawType;
    }
    return rawType;
}

export class ReviewListRequest {
    constructor(data = {}) {
        this.status = data.status === undefined ? 'New' : data.status;
        this.type = parseType(data.type);
        if (this.type === undefined) {
            this.type = null;
        }
        this.offset = parsePageOffset(data.offset);
        this.limit = parseReviewListLimit(data.limit);
        this.lastname = data.lastname ?? '';
        this.lastnameKey = normalizeLastName(this.lastname);
    }

    validate() {
        if (!REVIEW_APPLICATION_STATUSES.includes(this.status)) {
            return { valid: false, error: STATUS_ERROR };
        }
        if (this.type !== null && !APPLICATION_TYPES.includes(this.type)) {
            return { valid: false, error: TYPE_ERROR };
        }
        return { valid: true };
    }

    plan() {
        const validation = this.validate();
        if (!validation.valid) {
            return null;
        }

        if (this.lastnameKey) {
            return {
                path: 'lastname',
                view: 'apps_by_status_last_name',
                status: this.status,
                type: this.type,
                lastnameKey: this.lastnameKey,
                offset: this.offset,
                limit: this.limit
            };
        }

        if (this.type !== null) {
            return {
                path: 'status-type',
                view: 'apps_by_status_type',
                status: this.status,
                type: this.type,
                lastnameKey: '',
                offset: this.offset,
                limit: this.limit
            };
        }

        return {
            path: 'status',
            view: 'new_apps',
            status: this.status,
            type: null,
            lastnameKey: '',
            offset: this.offset,
            limit: this.limit
        };
    }
}