import { containsSsn } from '../utils/ssn_guard.js';
import { trimIfString } from '../utils/trim_strings.js';
import { isHelpRouteAllowlisted } from '../utils/help_routes.js';

export const MAX_QUESTION_LENGTH = 500;
export const MAX_HISTORY = 3;
export const MAX_HISTORY_ANSWER_LENGTH = 2000;

const ALLOWED_KEYS = new Set(['question', 'currentRoute', 'history']);
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function assertPlainObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Validation failed: ${label} must be an object`);
    }
}

function normalizeCurrentRoute(raw) {
    if (raw === undefined || raw === null) {
        return undefined;
    }
    if (typeof raw !== 'string') {
        throw new Error('Validation failed: currentRoute must be a string');
    }
    if (CONTROL_CHARS.test(raw)) {
        throw new Error('Validation failed: control characters are not allowed');
    }
    const trimmed = trimIfString(raw);
    if (trimmed.length > 200) {
        throw new Error('Validation failed: currentRoute is too long');
    }
    let route = trimmed;
    const queryIndex = route.indexOf('?');
    if (queryIndex >= 0) {
        route = route.slice(0, queryIndex);
    }
    if (route.length > 0 && !isHelpRouteAllowlisted(route)) {
        return undefined;
    }
    return route.length > 0 ? route : undefined;
}

function normalizeHistory(rawHistory) {
    if (rawHistory === undefined) {
        return [];
    }
    if (!Array.isArray(rawHistory)) {
        throw new Error('Validation failed: history must be an array');
    }
    if (rawHistory.length > MAX_HISTORY) {
        throw new Error(`Validation failed: history cannot exceed ${MAX_HISTORY} entries`);
    }
    return rawHistory.map((entry, index) => {
        assertPlainObject(entry, `history[${index}]`);
        const keys = Object.keys(entry);
        if (keys.length !== 2 || !keys.includes('question') || !keys.includes('answer')) {
            throw new Error(`Validation failed: history[${index}] must include question and answer`);
        }
        if (typeof entry.question !== 'string' || typeof entry.answer !== 'string') {
            throw new Error(`Validation failed: history[${index}] question and answer must be strings`);
        }
        if (CONTROL_CHARS.test(entry.question) || CONTROL_CHARS.test(entry.answer)) {
            throw new Error('Validation failed: control characters are not allowed');
        }
        const question = trimIfString(entry.question);
        const answer = trimIfString(entry.answer);
        if (question.length === 0 || answer.length === 0) {
            throw new Error('Validation failed: history entries must be non-empty');
        }
        if (question.length > MAX_QUESTION_LENGTH || answer.length > MAX_HISTORY_ANSWER_LENGTH) {
            throw new Error('Validation failed: history entry exceeds length limits');
        }
        if (containsSsn(question) || containsSsn(answer)) {
            throw new Error('Validation failed: SSNs are not permitted in help history');
        }
        return { question, answer };
    });
}

export class HelpAskRequest {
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
            throw new Error('Validation failed: SSNs are not permitted in help questions');
        }

        this.question = question;
        this.currentRoute = normalizeCurrentRoute(data.currentRoute);
        this.history = normalizeHistory(data.history);
    }
}