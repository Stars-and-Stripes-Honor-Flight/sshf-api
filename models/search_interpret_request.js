import { containsSsn } from '../utils/ssn_guard.js';
import { trimIfString } from '../utils/trim_strings.js';

export const MAX_QUESTION_LENGTH = 500;
export const MAX_FLIGHT_CONTEXT = 50;

const MAX_FLIGHT_NAME_LENGTH = 100;
const MAX_FLIGHT_DATE_LENGTH = 32;
const ALLOWED_KEYS = new Set(['question', 'flights']);
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function assertPlainObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Validation failed: ${label} must be an object`);
    }
}

function normalizeFlights(rawFlights) {
    if (rawFlights === undefined) {
        return [];
    }
    if (!Array.isArray(rawFlights)) {
        throw new Error('Validation failed: flights must be an array');
    }
    if (rawFlights.length > MAX_FLIGHT_CONTEXT) {
        throw new Error(`Validation failed: flights cannot exceed ${MAX_FLIGHT_CONTEXT} entries`);
    }
    return rawFlights.map((item, index) => {
        assertPlainObject(item, `flights[${index}]`);
        if (typeof item.name !== 'string') {
            throw new Error(`Validation failed: flights[${index}].name must be a string`);
        }
        const name = trimIfString(item.name);
        if (!name || name.length > MAX_FLIGHT_NAME_LENGTH) {
            throw new Error(`Validation failed: flights[${index}].name length is invalid`);
        }
        if (CONTROL_CHARS.test(name)) {
            throw new Error('Validation failed: control characters are not allowed');
        }
        if (containsSsn(name)) {
            throw new Error('Validation failed: SSNs are not permitted in flight context');
        }

        let flightDate = '';
        if (item.flight_date !== undefined && item.flight_date !== null) {
            if (typeof item.flight_date !== 'string') {
                throw new Error(`Validation failed: flights[${index}].flight_date must be a string`);
            }
            if (CONTROL_CHARS.test(item.flight_date)) {
                throw new Error('Validation failed: control characters are not allowed');
            }
            flightDate = trimIfString(item.flight_date);
            if (flightDate.length > MAX_FLIGHT_DATE_LENGTH) {
                throw new Error(`Validation failed: flights[${index}].flight_date is too long`);
            }
            if (containsSsn(flightDate)) {
                throw new Error('Validation failed: SSNs are not permitted in flight context');
            }
        }

        return { name, flight_date: flightDate };
    });
}

/**
 * Validates and normalizes POST /search/interpret request payloads.
 */
export class SearchInterpretRequest {
    constructor(data = {}) {
        assertPlainObject(data, 'request body');
        const unknown = Object.keys(data).filter((key) => !ALLOWED_KEYS.has(key));
        if (unknown.length > 0) {
            throw new Error(`Validation failed: unknown keys not allowed: ${unknown.join(', ')}`);
        }

        if (typeof data.question !== 'string') {
            throw new Error('Validation failed: question must be a string');
        }
        if (CONTROL_CHARS.test(data.question)) {
            throw new Error('Validation failed: control characters are not allowed');
        }
        const question = trimIfString(data.question);
        if (question.length === 0) {
            throw new Error('Validation failed: question is required');
        }
        if (question.length > MAX_QUESTION_LENGTH) {
            throw new Error(`Validation failed: question cannot exceed ${MAX_QUESTION_LENGTH} characters`);
        }
        if (containsSsn(question)) {
            throw new Error('Validation failed: SSNs are not permitted in search questions');
        }

        this.question = question;
        this.flights = normalizeFlights(data.flights);
    }
}
