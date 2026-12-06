import { QueryRequest } from './query_request.js';
import { buildSearchCatalog } from './search_catalog.js';
import { FLIGHT_BUSES } from './veteran.js';
import { busLabel } from '../utils/bus_label.js';

const ALLOWED_KEYS = new Set(['types', 'text', 'conditions', 'limit', 'bookmark']);
const RECORD_TYPES = new Set(['Veteran', 'Guardian']);
const MAX_CONDITIONS = 25;
const MAX_TEXT_LENGTH = 200;
const MAX_TEXT_TOKENS = 4;
const MAX_WILDCARDS = 3;
const MAX_ENUM_VALUES = 20;
const MAX_BOOKMARK_LENGTH = 2000;

const PHONE_FIELDS = ['address.phone_day', 'address.phone_eve', 'address.phone_mbl'];
const FREE_TEXT_FIELDS = {
    first: ['name.first', 'name.nickname'],
    email: 'address.email'
};

const NONE_EMPTY_FIELDS = new Set([
    'flight.bus',
    'flight.id',
    'flight.training',
    'apparel.jacket_size',
    'apparel.shirt_size',
    'apparel.delivery',
    'apparel.item',
    'shirt.size',
    'medical.food_restriction',
    'accommodations.room_type'
]);

const ROW_FIELDS = Object.freeze([
    '_id',
    'address.city',
    'address.phone_day',
    'address.state',
    'app_date',
    'flight.bus',
    'flight.id',
    'flight.status',
    'guardian.id',
    'guardian.name',
    'name.first',
    'name.last',
    'name.nickname',
    'type',
    'veteran.pairings'
]);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/;

/**
 * @param {string} value
 * @returns {string}
 */
export function escapeRegex(value) {
    if (typeof value !== 'string') {
        throw new Error('Validation failed: text value must be a string');
    }
    if (/[\u0000-\u001F\u007F]/.test(value)) {
        throw new Error('Validation failed: control characters are not allowed');
    }
    let result = '';
    for (const char of value) {
        if (/[a-zA-Z0-9-,]/.test(char) || (char.charCodeAt(0) > 127 && /\p{L}/u.test(char))) {
            result += char;
        } else {
            result += `\\${char}`;
        }
    }
    return result;
}

function assertPlainObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Validation failed: ${label} must be an object`);
    }
}

let cachedCatalogFields = null;

function catalogFieldsByPath() {
    if (!cachedCatalogFields) {
        const catalog = buildSearchCatalog();
        const map = new Map(catalog.fields.map((field) => [field.field, field]));
        cachedCatalogFields = { catalog, map };
    }
    return cachedCatalogFields;
}

function busCodeForValue(value) {
    if (FLIGHT_BUSES.includes(value)) {
        return value;
    }
    for (const code of FLIGHT_BUSES) {
        if (code !== 'None' && busLabel(code) === value) {
            return code;
        }
    }
    throw new Error(`Validation failed: invalid enum value for flight.bus: ${value}`);
}

function isValidCalendarDate(year, month, day) {
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
    }
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

function nextIsoDate(isoDate) {
    const [, y, m, d] = ISO_DATE.exec(isoDate);
    const next = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + 1));
    const year = String(next.getUTCFullYear()).padStart(4, '0');
    const month = String(next.getUTCMonth() + 1).padStart(2, '0');
    const day = String(next.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function validateDateValue(value, fieldPath) {
    if (typeof value !== 'string' || !value) {
        throw new Error('Validation failed: date value must be a non-empty string');
    }
    if (/[\u0000-\u001F\u007F]/.test(value)) {
        throw new Error('Validation failed: control characters are not allowed');
    }
    const dateMatch = ISO_DATE.exec(value);
    if (dateMatch) {
        if (isValidCalendarDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]))) {
            return value;
        }
        throw new Error(`Validation failed: invalid date value for ${fieldPath}`);
    }
    if (fieldPath.startsWith('metadata.')) {
        const dtMatch = ISO_DATETIME.exec(value);
        if (dtMatch) {
            const year = Number(dtMatch[1]);
            const month = Number(dtMatch[2]);
            const day = Number(dtMatch[3]);
            const hour = Number(dtMatch[4]);
            const minute = Number(dtMatch[5]);
            const second = Number(dtMatch[6]);
            if (isValidCalendarDate(year, month, day) && hour <= 23 && minute <= 59 && second <= 59) {
                return value;
            }
        }
    }
    throw new Error(`Validation failed: invalid date value for ${fieldPath}`);
}

function normalizeEnumValues(fieldMeta, recordTypes, rawValue) {
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];
    if (values.length === 0 || values.length > MAX_ENUM_VALUES) {
        throw new Error('Validation failed: enum value count out of range');
    }
    for (const value of values) {
        if (typeof value !== 'string') {
            throw new Error('Validation failed: enum values must be strings');
        }
    }

    const normalized = fieldMeta.field === 'flight.bus'
        ? values.map(busCodeForValue)
        : values;

    for (const value of normalized) {
        for (const recordType of recordTypes) {
            const allowed = fieldMeta.optionsByRecordType?.[recordType]
                ? fieldMeta.optionsByRecordType[recordType].map((option) => option.value)
                : fieldMeta.options?.map((option) => option.value);
            if (!allowed || !allowed.includes(value)) {
                throw new Error(`Validation failed: invalid enum value for ${fieldMeta.field}`);
            }
        }
    }
    return normalized;
}

function emptyClause(fieldPath) {
    const parts = [{ [fieldPath]: { $exists: false } }, { [fieldPath]: null }, { [fieldPath]: '' }];
    if (NONE_EMPTY_FIELDS.has(fieldPath)) {
        parts.push({ [fieldPath]: 'None' });
    }
    return { $or: parts };
}

function notEmptyClause(fieldPath) {
    return { $not: emptyClause(fieldPath) };
}

function emptyArrayClause(fieldPath) {
    return {
        $or: [
            { [fieldPath]: { $exists: false } },
            { [fieldPath]: null },
            { [fieldPath]: { $size: 0 } }
        ]
    };
}

function notEmptyArrayClause(fieldPath) {
    return { $not: emptyArrayClause(fieldPath) };
}

function wildcardPattern(value) {
    const stars = (value.match(/\*/g) || []).length;
    if (stars > MAX_WILDCARDS) {
        throw new Error('Validation failed: too many wildcards');
    }
    let body = '';
    for (const char of value) {
        body += char === '*' ? '.*' : escapeRegex(char);
    }
    return `^(?is)${body}$`;
}

function textPattern(op, value, caseSensitive) {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT_LENGTH) {
        throw new Error('Validation failed: invalid text value');
    }
    if (/[\u0000-\u001F\u007F]/.test(value)) {
        throw new Error('Validation failed: control characters are not allowed');
    }
    if (op === 'wildcard') {
        return { $regex: wildcardPattern(value) };
    }
    const escaped = escapeRegex(value);
    if (caseSensitive) {
        if (op === 'equals') {
            return { $eq: value };
        }
        if (op === 'starts_with') {
            return { $regex: `^${escaped}` };
        }
        if (op === 'contains') {
            return { $regex: `(?s)${escaped}` };
        }
    }
    if (op === 'equals') {
        return { $regex: `^(?i)${escaped}$` };
    }
    if (op === 'starts_with') {
        return { $regex: `^(?i)${escaped}` };
    }
    if (op === 'contains') {
        return { $regex: `(?is)${escaped}` };
    }
    throw new Error(`Validation failed: unsupported text operator ${op}`);
}

function lastNamePattern(token) {
    const stripped = token.replace(/['. -]+/g, '').toLowerCase();
    if (!stripped) {
        return null;
    }
    const chars = Array.from(stripped);
    const segments = [];
    for (let index = 0; index < chars.length; index += 1) {
        segments.push(escapeRegex(chars[index]));
        if (index < chars.length - 1) {
            segments.push("['. -]*");
        }
    }
    return { $regex: `(?i)${segments.join('')}` };
}

function phonePattern(digits) {
    const body = digits.split('').map((digit, index) => (
        index < digits.length - 1 ? `${digit}[^0-9]*` : digit
    )).join('');
    return { $regex: body };
}

function compileCondition(condition, fieldMap) {
    assertPlainObject(condition, 'condition');
    const { field, op, value } = condition;
    if (typeof field !== 'string' || field.startsWith('$') || !fieldMap.has(field)) {
        throw new Error('Validation failed: unknown field');
    }
    const fieldMeta = fieldMap.get(field);
    if (!fieldMeta.operators.includes(op)) {
        throw new Error(`Validation failed: operator ${op} is not allowed for ${field}`);
    }

    if (field === 'veteran.pairings.id' || field === 'veteran.pairings.name') {
        const subKey = field === 'veteran.pairings.id' ? 'id' : 'name';
        if (op === 'is_empty') {
            return emptyArrayClause('veteran.pairings');
        }
        if (op === 'is_not_empty') {
            return notEmptyArrayClause('veteran.pairings');
        }
        const pattern = textPattern(op, value, false);
        return { 'veteran.pairings': { $elemMatch: { [subKey]: pattern } } };
    }

    if (fieldMeta.type === 'text') {
        if (op === 'is_empty') {
            return emptyClause(field);
        }
        if (op === 'is_not_empty') {
            return notEmptyClause(field);
        }
        if (value === null || Array.isArray(value) || typeof value === 'object') {
            throw new Error('Validation failed: invalid text value type');
        }
        return { [field]: textPattern(op, value, fieldMeta.caseSensitive === true) };
    }

    if (fieldMeta.type === 'boolean') {
        if (op === 'is_empty') {
            return emptyClause(field);
        }
        if (op === 'is_not_empty') {
            return notEmptyClause(field);
        }
        if (typeof value !== 'boolean') {
            throw new Error('Validation failed: boolean value required');
        }
        if (op === 'is') {
            return { [field]: value };
        }
        return { [field]: { $not: { $eq: value } } };
    }

    if (fieldMeta.type === 'number') {
        if (op === 'is_empty' || op === 'is_not_empty') {
            return op === 'is_empty' ? emptyClause(field) : notEmptyClause(field);
        }
        if (op === 'between') {
            if (!Array.isArray(value) || value.length !== 2) {
                throw new Error('Validation failed: between requires a two-element array');
            }
            const [min, max] = value;
            if (
                typeof min !== 'number'
                || typeof max !== 'number'
                || !Number.isFinite(min)
                || !Number.isFinite(max)
                || min > max
            ) {
                throw new Error('Validation failed: invalid between range');
            }
            return { [field]: { $gte: min, $lte: max } };
        }
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error('Validation failed: number value required');
        }
        if (op === 'equals') {
            return { [field]: value };
        }
        if (op === 'before') {
            return { [field]: { $lt: value } };
        }
        if (op === 'after') {
            return { [field]: { $gt: value } };
        }
    }

    if (fieldMeta.type === 'date') {
        if (op === 'is_empty' || op === 'is_not_empty') {
            return op === 'is_empty' ? emptyClause(field) : notEmptyClause(field);
        }
        const isMetadataTimestamp = field.startsWith('metadata.');
        if (op === 'between') {
            if (!Array.isArray(value) || value.length !== 2) {
                throw new Error('Validation failed: between requires a two-element array');
            }
            const min = validateDateValue(value[0], field);
            const max = validateDateValue(value[1], field);
            if (min > max) {
                throw new Error('Validation failed: invalid between range');
            }
            if (isMetadataTimestamp && ISO_DATE.test(max)) {
                return { [field]: { $gte: min, $lt: nextIsoDate(max) } };
            }
            return { [field]: { $gte: min, $lte: max } };
        }
        const dateValue = validateDateValue(value, field);
        if (op === 'equals') {
            if (isMetadataTimestamp && ISO_DATE.test(dateValue)) {
                return { [field]: { $gte: dateValue, $lt: nextIsoDate(dateValue) } };
            }
            return { [field]: dateValue };
        }
        if (op === 'before') {
            return { [field]: { $lt: dateValue } };
        }
        if (op === 'after') {
            if (isMetadataTimestamp && ISO_DATE.test(dateValue)) {
                return { [field]: { $gte: nextIsoDate(dateValue) } };
            }
            return { [field]: { $gt: dateValue } };
        }
    }

    if (fieldMeta.type === 'enum') {
        if (op === 'is_empty') {
            return emptyClause(field);
        }
        if (op === 'is_not_empty') {
            return notEmptyClause(field);
        }
        throw new Error(`Validation failed: enum operator ${op} requires separate handling`);
    }

    throw new Error(`Validation failed: unsupported field type for ${field}`);
}

function compileEnumCondition(condition, fieldMeta, recordTypes) {
    const { field, op, value } = condition;
    if (!fieldMeta.operators.includes(op)) {
        throw new Error(`Validation failed: operator ${op} is not allowed for ${field}`);
    }
    if (op === 'is_empty') {
        return emptyClause(field);
    }
    if (op === 'is_not_empty') {
        return notEmptyClause(field);
    }
    const normalized = normalizeEnumValues(fieldMeta, recordTypes, value);
    if (op === 'is') {
        return normalized.length === 1
            ? { [field]: { $eq: normalized[0] } }
            : { [field]: { $in: normalized } };
    }
    if (op === 'is_not') {
        return normalized.length === 1
            ? { [field]: { $not: { $eq: normalized[0] } } }
            : { [field]: { $not: { $in: normalized } } };
    }
    throw new Error(`Validation failed: operator ${op} is not allowed for ${field}`);
}

function intersectTypes(current, next) {
    const set = new Set(next);
    return current.filter((type) => set.has(type));
}

function resolveNarrowedTypes(selectedTypes, conditions, fieldMap) {
    let runningTypes = [...selectedTypes];
    if (!Array.isArray(conditions)) {
        return runningTypes;
    }
    for (const condition of conditions) {
        const fieldMeta = fieldMap.get(condition.field);
        if (!fieldMeta) {
            throw new Error('Validation failed: unknown field');
        }
        const nextTypes = intersectTypes(runningTypes, fieldMeta.recordTypes);
        if (nextTypes.length === 0) {
            throw new Error(`Validation failed: field ${condition.field} is not available for ${runningTypes.join(', ')}`);
        }
        runningTypes = nextTypes;
    }
    return runningTypes;
}

function fieldsProjection() {
    return [...ROW_FIELDS];
}

export class StructuredSearchRequest {
    constructor(data = {}) {
        assertPlainObject(data, 'request body');
        const keys = Object.keys(data);
        const unknown = keys.filter((key) => !ALLOWED_KEYS.has(key));
        if (unknown.length > 0) {
            throw new Error(`Validation failed: unknown keys not allowed: ${unknown.join(', ')}`);
        }

        this.types = data.types;
        this.text = data.text;
        this.conditions = data.conditions;
        this.limit = data.limit;
        this.bookmark = data.bookmark;

        this.validate();
    }

    validate() {
        let selectedTypes;
        if (this.types === undefined) {
            selectedTypes = ['Veteran', 'Guardian'];
        } else {
            if (!Array.isArray(this.types) || this.types.length === 0) {
                throw new Error('Validation failed: types must be a non-empty array');
            }
            for (const type of this.types) {
                if (!RECORD_TYPES.has(type)) {
                    throw new Error('Validation failed: invalid record type');
                }
            }
            selectedTypes = [...new Set(this.types)];
        }

        if (this.text !== undefined && typeof this.text !== 'string') {
            throw new Error('Validation failed: text must be a string');
        }
        if (typeof this.text === 'string') {
            if (this.text.length > MAX_TEXT_LENGTH) {
                throw new Error('Validation failed: text is too long');
            }
            if (/[\u0000-\u001F\u007F]/.test(this.text)) {
                throw new Error('Validation failed: control characters are not allowed');
            }
            const tokens = this.text.trim().split(/\s+/).filter(Boolean);
            if (tokens.length > MAX_TEXT_TOKENS) {
                throw new Error('Validation failed: too many text tokens');
            }
        }

        if (this.conditions !== undefined) {
            if (!Array.isArray(this.conditions)) {
                throw new Error('Validation failed: conditions must be an array');
            }
            if (this.conditions.length > MAX_CONDITIONS) {
                throw new Error('Validation failed: too many conditions');
            }
            for (const condition of this.conditions) {
                if (!condition || typeof condition !== 'object' || Array.isArray(condition)) {
                    throw new Error('Validation failed: each condition must be an object');
                }
            }
        }

        if (this.bookmark !== undefined) {
            if (typeof this.bookmark !== 'string' || this.bookmark.length > MAX_BOOKMARK_LENGTH) {
                throw new Error('Validation failed: invalid bookmark');
            }
        }

        const { catalog, map: fieldMap } = catalogFieldsByPath();
        const narrowedTypes = resolveNarrowedTypes(selectedTypes, this.conditions, fieldMap);

        const conditionClauses = [];
        if (Array.isArray(this.conditions)) {
            for (const condition of this.conditions) {
                const fieldMeta = fieldMap.get(condition.field);
                const clause = fieldMeta.type === 'enum'
                    ? compileEnumCondition(condition, fieldMeta, narrowedTypes)
                    : compileCondition(condition, fieldMap);
                conditionClauses.push(clause);
            }
        }

        const andParts = [];
        if (narrowedTypes.length === 1) {
            andParts.push({ type: narrowedTypes[0] });
        } else {
            andParts.push({ type: { $in: narrowedTypes } });
        }
        andParts.push(...conditionClauses);

        if (typeof this.text === 'string' && this.text.trim()) {
            const tokens = this.text.trim().split(/\s+/).filter(Boolean);
            for (const token of tokens) {
                const orParts = [];
                const letters = /\p{L}/u.test(token);
                if (letters) {
                    const lastPattern = lastNamePattern(token);
                    if (lastPattern) {
                        orParts.push({ 'name.last': lastPattern });
                    }
                    const escaped = escapeRegex(token);
                    orParts.push({ 'name.first': { $regex: `^(?i)${escaped}` } });
                    orParts.push({ 'name.nickname': { $regex: `^(?i)${escaped}` } });
                    orParts.push({ [FREE_TEXT_FIELDS.email]: { $regex: `(?is)${escaped}` } });
                }
                const digits = token.replace(/\D/g, '');
                if (digits.length >= 3 && digits.length <= 15) {
                    for (const phoneField of PHONE_FIELDS) {
                        orParts.push({ [phoneField]: phonePattern(digits) });
                    }
                }
                if (orParts.length > 0) {
                    andParts.push({ $or: orParts });
                }
            }
        }

        const limit = this.normalizeLimit();
        const compiled = {
            selector: andParts.length === 1 ? andParts[0] : { $and: andParts },
            fields: fieldsProjection(),
            limit,
            catalogVersion: catalog.version
        };
        if (this.bookmark !== undefined) {
            compiled.bookmark = this.bookmark;
        }

        this._selectedTypes = selectedTypes;
        this._narrowedTypes = narrowedTypes;
        this._compiled = compiled;
    }

    compile() {
        const result = {
            selector: this._compiled.selector,
            fields: [...this._compiled.fields],
            limit: this._compiled.limit,
            catalogVersion: this._compiled.catalogVersion
        };
        if (this._compiled.bookmark !== undefined) {
            result.bookmark = this._compiled.bookmark;
        }
        return result;
    }

    normalizeLimit() {
        if (
            this.limit === undefined
            || this.limit === null
            || this.limit === ''
            || typeof this.limit === 'boolean'
            || typeof this.limit === 'object'
        ) {
            return QueryRequest.DEFAULT_LIMIT;
        }
        const num = Number(this.limit);
        if (!Number.isFinite(num)) {
            return QueryRequest.DEFAULT_LIMIT;
        }
        const truncated = Math.trunc(num);
        if (truncated < QueryRequest.MIN_LIMIT) {
            return QueryRequest.MIN_LIMIT;
        }
        if (truncated > QueryRequest.MAX_LIMIT) {
            return QueryRequest.MAX_LIMIT;
        }
        return truncated;
    }

    toRequestBody() {
        const compiled = this._compiled;
        const query = new QueryRequest({
            selector: compiled.selector,
            fields: [...compiled.fields],
            limit: compiled.limit,
            bookmark: compiled.bookmark
        });
        return query.toRequestBody({ update: true });
    }
}