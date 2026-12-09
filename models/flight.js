import { trimStringValues } from '../utils/trim_strings.js';

const STOP_LABEL_PATTERN = /^[A-Za-z0-9 ./&'-]+$/;
const MAX_STOP_LABELS = 10;
const MAX_STOP_LABEL_LENGTH = 16;
// Person documents use flight.id "None" for "not on a flight", and views such
// as flight_pairings key unassigned people under it.
export const UNASSIGNED_FLIGHT_NAME = 'None';

function defaultStops() {
    return { alpha: [], bravo: [] };
}

function normalizeStopsInput(stops) {
    if (stops === undefined) {
        return defaultStops();
    }
    return stops;
}

function validateStopList(labels, key, errors) {
    if (!Array.isArray(labels)) {
        errors.push(`stops.${key} must be an array`);
        return;
    }
    if (labels.length > MAX_STOP_LABELS) {
        errors.push(`stops.${key} may have at most ${MAX_STOP_LABELS} labels`);
    }
    labels.forEach((item, index) => {
        let label = item;
        if (typeof label === 'number' && Number.isFinite(label)) {
            label = String(label);
        }
        if (typeof label !== 'string') {
            errors.push(`stops.${key}[${index}] must be a string`);
            return;
        }
        label = label.trim();
        if (label.length === 0) {
            errors.push(`stops.${key}[${index}] must be a non-empty string`);
            return;
        }
        if (label.length > MAX_STOP_LABEL_LENGTH) {
            errors.push(`stops.${key}[${index}] must be at most ${MAX_STOP_LABEL_LENGTH} characters`);
        }
        if (!STOP_LABEL_PATTERN.test(label)) {
            errors.push(`stops.${key}[${index}] contains invalid characters`);
        }
    });
}

export class Flight {
    constructor(data = {}) {
        data = trimStringValues(data);
        this._id = data._id || '';
        this._rev = data._rev || '';
        this.type = data.type || 'Flight';
        this.name = data.name || '';
        this.flight_date = data.flight_date || '';
        this.capacity = data.capacity !== undefined ? data.capacity : 0;
        this.completed = data.completed !== undefined ? data.completed : false;
        this.stops = normalizeStopsInput(data.stops);
        this.metadata = {
            created_at: data.metadata?.created_at || '',
            created_by: data.metadata?.created_by || '',
            updated_at: data.metadata?.updated_at || '',
            updated_by: data.metadata?.updated_by || ''
        };
    }

    validate() {
        const errors = [];

        // Type validation
        if (this.type !== 'Flight') {
            errors.push('Document type must be Flight');
        }

        // Name validation - required and non-empty
        if (!this.name || typeof this.name !== 'string' || this.name.trim().length === 0) {
            errors.push('Name is required and must be a non-empty string');
        } else if (this.name.trim() === UNASSIGNED_FLIGHT_NAME) {
            errors.push(`Name ${UNASSIGNED_FLIGHT_NAME} is reserved for people not assigned to a flight`);
        }

        // Flight date validation - required and format YYYY-MM-DD
        if (!this.flight_date) {
            errors.push('Flight date is required');
        } else if (!/^\d{4}-\d{2}-\d{2}$/.test(this.flight_date)) {
            errors.push('Flight date must be in YYYY-MM-DD format');
        }

        // Capacity validation - required and positive integer
        if (this.capacity === undefined || this.capacity === null) {
            errors.push('Capacity is required');
        } else if (!Number.isInteger(this.capacity) || this.capacity <= 0) {
            errors.push('Capacity must be a positive integer');
        }

        // Completed validation - must be boolean
        if (typeof this.completed !== 'boolean') {
            errors.push('Completed must be a boolean value');
        }

        if (this.stops !== undefined) {
            if (this.stops === null || typeof this.stops !== 'object' || Array.isArray(this.stops)) {
                errors.push('stops must be an object');
            } else {
                const keys = Object.keys(this.stops);
                if (keys.some((key) => key !== 'alpha' && key !== 'bravo')) {
                    errors.push('stops may only contain alpha and bravo');
                }
                if (!Object.prototype.hasOwnProperty.call(this.stops, 'alpha')) {
                    errors.push('stops.alpha is required when stops is provided');
                }
                if (!Object.prototype.hasOwnProperty.call(this.stops, 'bravo')) {
                    errors.push('stops.bravo is required when stops is provided');
                }
                if (Object.prototype.hasOwnProperty.call(this.stops, 'alpha')) {
                    validateStopList(this.stops.alpha, 'alpha', errors);
                }
                if (Object.prototype.hasOwnProperty.call(this.stops, 'bravo')) {
                    validateStopList(this.stops.bravo, 'bravo', errors);
                }
            }
        }

        if (errors.length > 0) {
            throw new Error('Validation failed: ' + errors.join('; '));
        }
        
        return true;
    }

    // Update metadata before save
    prepareForSave(user) {
        const userName = user.firstName + ' ' + user.lastName;
        // Format timestamp as yyyy-MM-DDThh:mm:ssZ without milliseconds
        const now = new Date();
        const timestamp = now.toISOString().split('.')[0] + 'Z';
        
        this.metadata.updated_at = timestamp;
        this.metadata.updated_by = userName;
        if (!this.metadata.created_at) {
            this.metadata.created_at = timestamp;
            this.metadata.created_by = userName;
        }
    }

    // New documents never keep client-supplied creation metadata
    prepareForCreate(user) {
        this.metadata.created_at = '';
        this.metadata.created_by = '';
        this.prepareForSave(user);
    }

    toJSON() {
        const stops = this.stops === undefined ? defaultStops() : this.stops;
        const normalizedStops = {
            alpha: Array.isArray(stops.alpha)
                ? stops.alpha.map((item) => (typeof item === 'number' && Number.isFinite(item) ? String(item) : String(item).trim()))
                : [],
            bravo: Array.isArray(stops.bravo)
                ? stops.bravo.map((item) => (typeof item === 'number' && Number.isFinite(item) ? String(item) : String(item).trim()))
                : []
        };
        return {
            _id: this._id,
            _rev: this._rev,
            type: this.type,
            name: this.name,
            flight_date: this.flight_date,
            capacity: this.capacity,
            completed: this.completed,
            stops: normalizedStops,
            metadata: this.metadata
        };
    }

    static fromJSON(json) {
        return new Flight(json);
    }
}

