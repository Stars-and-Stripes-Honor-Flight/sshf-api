import { parsePageLimit } from './page_limit.js';
import { QueryRequest } from './query_request.js';

export class SearchRequest {
    static PHONE_PREFILTER_FETCH_LIMIT = 10000;
    static DEFAULT_LIMIT = 25;

    constructor(data = {}) {
        // Set defaults
        this.limit = parsePageLimit(
            data.limit,
            SearchRequest.DEFAULT_LIMIT,
            QueryRequest.MAX_LIMIT
        );
        this.lastname = data.lastname || '';
        // basic/all_by_name, all_by_status_and_name, and all_by_flight_and_name
        // emit doc.name.last.replace(/['\. ]/g, '') with case unchanged.
        this.lastnameKey = String(this.lastname).replace(/['\. ]/g, '');
        this.status = data.status || 'Active';
        this.flight = data.flight || 'All';
        this.phone_num = data.phone_num || '';
        this.digitsOnlyPhone = String(this.phone_num).replace(/[^0-9]/g, '');

        // Validate and enforce rules
        this.validateAndNormalize();
    }

    validateAndNormalize() {
        // For non-phone searches, if Status is not 'All' then Flight must be 'All'
        if (!this.digitsOnlyPhone && this.status !== 'All' && this.flight !== 'All') {
            this.flight = 'All';
        }

        // For phone searches, require at least 3 numeric digits.
        if (this.phone_num && this.digitsOnlyPhone.length < 3) {
            throw new Error('Validation failed: phone_num must contain at least 3 numeric digits');
        }
    }

    needsPhonePostFilter() {
        return this.getViewName() === 'all_by_phone_number2'
            && (this.status !== 'All' || this.flight !== 'All');
    }

    getViewName() {
        if (this.digitsOnlyPhone) {
            return 'all_by_phone_number2';
        }
        if (this.status !== 'All') {
            return 'all_by_status_and_name';
        }
        if (this.flight !== 'All') {
            return 'all_by_flight_and_name';
        }
        return 'all_by_name';
    }

    // Convert to query parameters for CouchDB
    toQueryParams() {
        const params = new URLSearchParams();
        const viewName = this.getViewName();
        
        const dbLimit = this.needsPhonePostFilter()
            ? SearchRequest.PHONE_PREFILTER_FETCH_LIMIT
            : this.limit;
        params.append('limit', dbLimit);

        // Set startkey and endkey based on view type
        if (viewName === 'all_by_phone_number2') {
            const startKey = JSON.stringify([this.digitsOnlyPhone]);
            const endKey = JSON.stringify([this.digitsOnlyPhone + '\ufff0']);
            params.append('startkey', startKey);
            params.append('endkey', endKey);
        }
        else if (viewName === 'all_by_status_and_name') {
            const startKey = JSON.stringify([this.status, this.lastnameKey]);
            const endKey = JSON.stringify([this.status, '\ufff0']);
            params.append('startkey', startKey);
            params.append('endkey', endKey);
        } 
        else if (viewName === 'all_by_flight_and_name') {
            const startKey = JSON.stringify([this.flight, this.lastnameKey]);
            const endKey = JSON.stringify([this.flight, '\ufff0']);
            params.append('startkey', startKey);
            params.append('endkey', endKey);
        }
        else {  // all_by_name view
            const startKey = JSON.stringify([this.lastnameKey]);
            const endKey = JSON.stringify(['\ufff0']);
            params.append('startkey', startKey);
            params.append('endkey', endKey);
        }
        
        return params.toString();
    }

    // Convert to JSON object
    toJSON() {
        return {
            limit: this.limit,
            lastname: this.lastname,
            status: this.status,
            flight: this.flight,
            phone_num: this.phone_num,
            viewName: this.getViewName()
        };
    }
} 