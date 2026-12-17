import { buildSearchCatalog } from './search_catalog.js';
import { StructuredSearchRequest } from './structured_search_request.js';
import { FLIGHT_BUSES } from './veteran.js';
import { busLabel } from '../utils/bus_label.js';
import { containsSsn, redactSsn } from '../utils/ssn_guard.js';

export const MAX_EXPLANATION_LENGTH = 300;

const VALID_TYPES = new Set(['Veteran', 'Guardian']);
const MAX_CONDITIONS = 25;
const MAX_TEXT_LENGTH = 200;
const MAX_TEXT_TOKENS = 4;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const RAW_BUS_CODE = /\b(Alpha|Bravo)([1-5])\b/g;

function normalizeTypes(rawTypes) {
    if (!Array.isArray(rawTypes)) {
        return ['Veteran', 'Guardian'];
    }
    const valid = [...new Set(rawTypes.filter((type) => VALID_TYPES.has(type)))];
    return valid.length > 0 ? valid : ['Veteran', 'Guardian'];
}

function sanitizeText(rawText) {
    if (typeof rawText !== 'string') {
        return '';
    }
    const trimmed = rawText.trim();
    if (!trimmed || trimmed.length > MAX_TEXT_LENGTH || CONTROL_CHARS.test(trimmed)) {
        return '';
    }
    if (containsSsn(trimmed)) {
        return '';
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length > MAX_TEXT_TOKENS) {
        return '';
    }
    return trimmed;
}

function toBusCode(value) {
    if (typeof value !== 'string') {
        return value;
    }
    if (FLIGHT_BUSES.includes(value)) {
        return value;
    }
    for (const code of FLIGHT_BUSES) {
        if (code !== 'None' && busLabel(code) === value) {
            return code;
        }
    }
    return value;
}

function extractConditionValue(rawCondition, fieldMeta) {
    if ('value' in rawCondition && rawCondition.value !== undefined) {
        return rawCondition.value;
    }
    const { op } = rawCondition;
    if (op === 'between') {
        const start = rawCondition.rangeStart;
        const end = rawCondition.rangeEnd;
        if (start === undefined || start === null || end === undefined || end === null) {
            return undefined;
        }
        if (fieldMeta.type === 'number') {
            const min = typeof start === 'number' ? start : (String(start).trim() === '' ? NaN : Number(start));
            const max = typeof end === 'number' ? end : (String(end).trim() === '' ? NaN : Number(end));
            return [min, max];
        }
        return [String(start).trim(), String(end).trim()];
    }
    if (fieldMeta.type === 'enum' && Array.isArray(rawCondition.stringValues) && rawCondition.stringValues.length > 0) {
        return rawCondition.stringValues;
    }
    if (fieldMeta.type === 'boolean' && typeof rawCondition.booleanValue === 'boolean') {
        return rawCondition.booleanValue;
    }
    if (fieldMeta.type === 'number' && typeof rawCondition.numberValue === 'number') {
        return rawCondition.numberValue;
    }
    if (typeof rawCondition.stringValue === 'string') {
        return rawCondition.stringValue;
    }
    if (Array.isArray(rawCondition.stringValues) && rawCondition.stringValues.length > 0) {
        return rawCondition.stringValues;
    }
    return undefined;
}

function valueContainsSsn(value) {
    if (typeof value === 'string') {
        return containsSsn(value);
    }
    if (Array.isArray(value)) {
        return value.some((item) => typeof item === 'string' && containsSsn(item));
    }
    return false;
}

function describeClause(rawCondition) {
    if (!rawCondition || typeof rawCondition !== 'object' || Array.isArray(rawCondition)) {
        return 'invalid condition';
    }
    const field = typeof rawCondition.field === 'string' ? redactSsn(rawCondition.field) : 'unknown';
    const op = typeof rawCondition.op === 'string' ? redactSsn(rawCondition.op) : 'unknown';
    return `${field} ${op}`.trim();
}

function narrowTypesForCondition(runningTypes, fieldMeta, normalized) {
    const fieldTypes = new Set(fieldMeta.recordTypes || []);
    let narrowed = runningTypes.filter((type) => fieldTypes.has(type));
    if (
        narrowed.length > 0
        && fieldMeta.type === 'enum'
        && fieldMeta.optionsByRecordType
        && (normalized.op === 'is' || normalized.op === 'is_not')
    ) {
        const values = Array.isArray(normalized.value) ? normalized.value : [normalized.value];
        narrowed = narrowed.filter((type) => {
            const allowed = fieldMeta.optionsByRecordType[type]?.map((opt) => opt.value) || [];
            return values.every((val) => allowed.includes(val));
        });
    }
    return narrowed;
}

function normalizeExplanation(rawExplanation) {
    if (typeof rawExplanation !== 'string') {
        return '';
    }
    const normalized = redactSsn(rawExplanation.trim())
        .replace(RAW_BUS_CODE, (_, prefix, num) => busLabel(`${prefix}${num}`));
    if (normalized.length <= MAX_EXPLANATION_LENGTH) {
        return normalized;
    }
    return normalized.slice(0, MAX_EXPLANATION_LENGTH);
}

function sanitizeUnsupported(rawUnsupported) {
    if (!Array.isArray(rawUnsupported)) {
        return [];
    }
    const items = [];
    for (const entry of rawUnsupported) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const clause = typeof entry.clause === 'string' ? redactSsn(entry.clause.trim()) : '';
        if (!clause) {
            continue;
        }
        const reason = typeof entry.reason === 'string' && entry.reason.trim()
            ? redactSsn(entry.reason.trim())
            : 'Unsupported search constraint';
        items.push({ clause, reason });
    }
    return items;
}

/**
 * Validate, normalize, and sanitize raw Vertex AI interpret output into a
 * StructuredSearchRequest-compatible result payload.
 * @param {unknown} rawOutput
 * @param {{ catalog?: object }} [options]
 * @returns {{ structured: object, explanation: string, dropped: Array<{ clause: string, reason: string }>, catalogVersion: string }}
 */
export function buildSearchInterpretResult(rawOutput, options = {}) {
    if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) {
        const error = new Error('Invalid model output: expected an object');
        error.code = 'INVALID_MODEL_OUTPUT';
        throw error;
    }

    const catalog = options.catalog ?? buildSearchCatalog();
    const fieldMap = new Map((catalog.fields || []).map((field) => [field.field, field]));

    let runningTypes = normalizeTypes(rawOutput.types);
    const text = sanitizeText(rawOutput.text);
    const dropped = [];
    const validConditions = [];

    const rawConditions = Array.isArray(rawOutput.conditions) ? rawOutput.conditions : [];
    for (const rawCond of rawConditions) {
        if (validConditions.length >= MAX_CONDITIONS) {
            dropped.push({
                clause: describeClause(rawCond),
                reason: `Exceeded maximum of ${MAX_CONDITIONS} conditions`
            });
            continue;
        }
        if (!rawCond || typeof rawCond !== 'object' || Array.isArray(rawCond)) {
            dropped.push({ clause: 'invalid condition', reason: 'Condition must be an object' });
            continue;
        }
        const { field, op } = rawCond;
        if (typeof field !== 'string' || field.startsWith('$') || !fieldMap.has(field)) {
            dropped.push({
                clause: describeClause(rawCond),
                reason: 'Unknown or disallowed search field'
            });
            continue;
        }
        const fieldMeta = fieldMap.get(field);
        if (typeof op !== 'string' || !fieldMeta.operators.includes(op)) {
            dropped.push({
                clause: describeClause(rawCond),
                reason: `Operator ${String(op)} is not allowed for ${field}`
            });
            continue;
        }

        let normalized;
        if (op === 'is_empty' || op === 'is_not_empty') {
            normalized = { field, op };
        } else {
            let value = extractConditionValue(rawCond, fieldMeta);
            if (valueContainsSsn(value)) {
                dropped.push({
                    clause: describeClause(rawCond),
                    reason: 'SSNs are not permitted in search filters'
                });
                continue;
            }
            if (field === 'flight.bus' && (op === 'is' || op === 'is_not')) {
                value = Array.isArray(value) ? value.map(toBusCode) : toBusCode(value);
            }
            normalized = { field, op, value };
        }

        const candidateTypes = narrowTypesForCondition(runningTypes, fieldMeta, normalized);
        if (candidateTypes.length === 0) {
            dropped.push({
                clause: describeClause(rawCond),
                reason: `Field ${field} conflicts with selected record types (${runningTypes.join(', ')})`
            });
            continue;
        }

        try {
            new StructuredSearchRequest({ types: candidateTypes, conditions: [normalized] });
        } catch (error) {
            dropped.push({
                clause: describeClause(rawCond),
                reason: redactSsn(error.message)
            });
            continue;
        }

        runningTypes = candidateTypes;
        validConditions.push(normalized);
    }

    dropped.push(...sanitizeUnsupported(rawOutput.unsupported));

    const structured = {
        types: runningTypes,
        text,
        conditions: validConditions
    };
    const explanation = normalizeExplanation(rawOutput.explanation);

    if (structured.conditions.length === 0 && structured.text === '') {
        const error = new Error('Could not translate question into any supported search filters');
        error.code = 'EMPTY_INTERPRETATION';
        error.dropped = dropped;
        throw error;
    }

    // Final hard invariant: output is guaranteed to be accepted by POST /search/structured.
    new StructuredSearchRequest(structured);

    return {
        structured,
        explanation,
        dropped,
        catalogVersion: catalog.version
    };
}
