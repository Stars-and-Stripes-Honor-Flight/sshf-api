import { parsePageLimit, parsePageOffset } from './page_limit.js';
import { normalizeLastName } from './paged_response.js';

const WAITLIST_STATUSES = [
    'Active',
    'Future-Fall',
    'Future-Spring',
    'Future-PostRestriction'
];

const STATUS_ERROR = 'status must be one of Active, Future-Fall, Future-Spring, Future-PostRestriction';

export class WaitlistRequest {
    static DEFAULT_LIMIT = 20;

    constructor(data = {}) {
        // Type is required - 'veterans' or 'guardians'
        this.type = data.type || '';

        // Pagination parameters with defaults
        this.offset = parsePageOffset(data.offset);
        this.limit = parsePageLimit(data.limit, WaitlistRequest.DEFAULT_LIMIT);

        this.lastname = data.lastname ?? '';
        this.lastnameKey = normalizeLastName(this.lastname);
        this.vet_type = data.vet_type ?? '';
        this.group = data.group ?? '';
        this.status = data.status ?? '';
    }

    /**
     * Validates the request parameters
     * @returns {{valid: boolean, error?: string}}
     */
    validate() {
        if (!this.type) {
            return { valid: false, error: 'type parameter is required' };
        }
        if (this.type !== 'veterans' && this.type !== 'guardians') {
            return { valid: false, error: 'type must be either "veterans" or "guardians"' };
        }
        if (this.type === 'guardians') {
            if (this.vet_type) {
                return {
                    valid: false,
                    error: 'The vet_type filter is not supported for guardians waitlist requests'
                };
            }
            if (this.group) {
                return {
                    valid: false,
                    error: 'The group filter is not supported for guardians waitlist requests'
                };
            }
        }
        if (this.status && !WAITLIST_STATUSES.includes(this.status)) {
            return { valid: false, error: STATUS_ERROR };
        }
        return { valid: true };
    }

    /**
     * Returns the CouchDB view name based on type
     * @returns {string|null}
     */
    getViewName() {
        if (this.type === 'veterans') {
            return 'waitlist_veterans';
        }
        if (this.type === 'guardians') {
            return 'waitlist_guardians';
        }
        return null;
    }

    /**
     * Convert to query parameters for CouchDB
     * @returns {string}
     */
    toQueryParams() {
        const params = new URLSearchParams();

        // Use skip for offset-based pagination
        if (this.offset > 0) {
            params.append('skip', this.offset);
        }

        params.append('limit', this.limit);
        params.append('include_docs', 'true');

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