import { createHash } from 'node:crypto';
import { Veteran, VET_TYPES, VETERAN_FLIGHT_STATUSES, FLIGHT_BUSES, APPAREL_JACKET_SIZES,
    APPAREL_SHIRT_SIZES, VETERAN_APPAREL_DELIVERIES, APPAREL_ITEMS, VETERAN_MEDICAL_LEVELS,
    FOOD_RESTRICTIONS, ROOM_TYPES, SERVICE_BRANCHES, MEDIA_PERMISSIONS, HOW_HEARD_ABOUT, GENDERS } from './veteran.js';
import { Guardian, VALID_CREW_POSITIONS, GUARDIAN_FLIGHT_STATUSES, GUARDIAN_APPAREL_DELIVERIES,
    GUARDIAN_MEDICAL_LEVELS, GUARDIAN_SHIRT_SIZES, FLIGHT_TRAINING_TYPES, NOTES_SERVICE } from './guardian.js';
import { busLabel } from '../utils/bus_label.js';

export const OPERATORS_BY_TYPE = Object.freeze({
    text: ['equals', 'starts_with', 'contains', 'wildcard', 'is_empty', 'is_not_empty'],
    number: ['equals', 'before', 'after', 'between', 'is_empty', 'is_not_empty'],
    date: ['equals', 'before', 'after', 'between', 'is_empty', 'is_not_empty'],
    enum: ['is', 'is_not', 'is_empty', 'is_not_empty'],
    boolean: ['is', 'is_not', 'is_empty', 'is_not_empty']
});

const LONG_TEXT_OPERATORS = Object.freeze(['equals', 'contains', 'is_empty', 'is_not_empty']);

const EXCLUDED_EXACT = new Set([
    '_id',
    '_rev',
    'type',
    'veteran.pairings',
    'metadata.created_by',
    'metadata.updated_by'
]);

const SYNTHETIC_FIELDS = Object.freeze([
    { field: 'veteran.pairings.id', recordTypes: ['Guardian'] },
    { field: 'veteran.pairings.name', recordTypes: ['Guardian'] }
]);

const GROUP_BY_PREFIX = Object.freeze({
    name: 'Name',
    address: 'Address',
    alt_contact: 'Alternate contact',
    emerg_contact: 'Emergency contact',
    service: 'Service',
    flight: 'Flight',
    medical: 'Medical',
    guardian: 'Guardian',
    veteran: 'Veteran',
    apparel: 'Apparel',
    accommodations: 'Accommodations',
    mail_call: 'Mail call',
    call: 'Call',
    homecoming: 'Homecoming',
    metadata: 'Metadata',
    shirt: 'Apparel',
    crew: 'Crew',
    notes: 'Notes',
    vet_type: 'Veteran',
    weight: 'Medical',
    app_date: 'Application',
    birth_date: 'Name',
    gender: 'Name',
    media_interview_ok: 'Media',
    media_newspaper_ok: 'Media',
    occupation: 'Guardian'
});

const LABEL_OVERRIDES = Object.freeze({
    'flight.bus': 'Bus',
    'flight.id': 'Flight ID',
    'flight.booksOrdered': 'Books ordered',
    'vet_type': 'Veteran type',
    'app_date': 'Application date',
    'birth_date': 'Birth date',
    'guardian.id': 'Paired guardian ID',
    'guardian.name': 'Paired guardian name',
    'veteran.pairings.id': 'Paired veteran ID',
    'veteran.pairings.name': 'Paired veteran name',
    'metadata.created_at': 'Created at',
    'metadata.updated_at': 'Updated at',
    'crew.crew_position': 'Crew position',
    'crew.comms_username': 'Comms username',
    'media_interview_ok': 'Media interview OK',
    'media_newspaper_ok': 'Media newspaper OK',
    'call.how_heard_about': 'How heard about',
    'medical.food_restriction': 'Food restriction',
    'medical.alt_level': 'Alternate medical level',
    'shirt.size': 'Shirt size',
    'notes.service': 'Service notes'
});

function leafName(path) {
    const dot = path.lastIndexOf('.');
    return dot === -1 ? path : path.slice(dot + 1);
}

function isExcluded(path) {
    return EXCLUDED_EXACT.has(path) || leafName(path) === 'history';
}

function isLongPath(path) {
    const leaf = leafName(path);
    return leaf === 'notes'
        || leaf.endsWith('_notes')
        || leaf === 'status_note'
        || path === 'medical.limitations'
        || path === 'notes.other';
}

function leavesOf(value, prefix = '') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return prefix ? [prefix] : [];
    }
    const keys = Object.keys(value);
    if (keys.length === 0) {
        return prefix ? [prefix] : [];
    }
    const paths = [];
    for (const key of keys) {
        const path = prefix ? `${prefix}.${key}` : key;
        paths.push(...leavesOf(value[key], path));
    }
    return paths;
}

function valueAt(root, path) {
    return path.split('.').reduce((cursor, key) => (
        cursor == null ? undefined : cursor[key]
    ), root);
}

function canonicalJson(value) {
    if (Array.isArray(value)) {
        return value.map(canonicalJson);
    }
    if (value && typeof value === 'object') {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            sorted[key] = canonicalJson(value[key]);
        }
        return sorted;
    }
    return value;
}

function catalogHash(catalog) {
    const payload = { ...catalog };
    delete payload.version;
    return createHash('sha256').update(JSON.stringify(canonicalJson(payload))).digest('hex');
}

function humanizeLeaf(leaf) {
    return leaf
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\b\w/g, (char) => char.toUpperCase());
}

function defaultGroup(path) {
    const root = path.includes('.') ? path.split('.')[0] : path;
    return GROUP_BY_PREFIX[root] || humanizeLeaf(root);
}

function defaultLabel(path) {
    if (LABEL_OVERRIDES[path]) {
        return LABEL_OVERRIDES[path];
    }
    return humanizeLeaf(leafName(path));
}

function optionPairs(values, labelFn = (value) => value) {
    return values.map((value) => ({ value, label: labelFn(value) }));
}

function busOptionLabel(value) {
    return value === 'None' ? 'None' : busLabel(value);
}

function buildEnumConfig(path) {
    const divergent = {
        'flight.status': {
            Veteran: VETERAN_FLIGHT_STATUSES,
            Guardian: GUARDIAN_FLIGHT_STATUSES
        },
        'apparel.delivery': {
            Veteran: VETERAN_APPAREL_DELIVERIES,
            Guardian: GUARDIAN_APPAREL_DELIVERIES
        },
        'medical.level': {
            Veteran: VETERAN_MEDICAL_LEVELS,
            Guardian: GUARDIAN_MEDICAL_LEVELS
        }
    };

    if (divergent[path]) {
        const veteranValues = [...divergent[path].Veteran];
        const guardianValues = [...divergent[path].Guardian];
        const union = [...new Set([...veteranValues, ...guardianValues])].sort();
        return {
            type: 'enum',
            options: optionPairs(union),
            optionsByRecordType: {
                Veteran: optionPairs(veteranValues),
                Guardian: optionPairs(guardianValues)
            }
        };
    }

    const veteranOnly = {
        vet_type: VET_TYPES,
        'medical.alt_level': VETERAN_MEDICAL_LEVELS,
        'service.branch': SERVICE_BRANCHES,
        media_interview_ok: MEDIA_PERMISSIONS,
        media_newspaper_ok: MEDIA_PERMISSIONS
    };
    const guardianOnly = {
        'crew.crew_position': VALID_CREW_POSITIONS.filter((value) => value !== ''),
        'flight.training': FLIGHT_TRAINING_TYPES,
        'notes.service': NOTES_SERVICE
    };
    const shared = {
        'flight.bus': { values: FLIGHT_BUSES, labelFn: busOptionLabel },
        'apparel.jacket_size': APPAREL_JACKET_SIZES,
        'apparel.shirt_size': APPAREL_SHIRT_SIZES,
        'apparel.item': APPAREL_ITEMS,
        'medical.food_restriction': FOOD_RESTRICTIONS,
        'accommodations.room_type': ROOM_TYPES,
        'call.how_heard_about': HOW_HEARD_ABOUT,
        'shirt.size': GUARDIAN_SHIRT_SIZES,
        gender: GENDERS
    };

    if (veteranOnly[path]) {
        const values = [...veteranOnly[path]];
        return { type: 'enum', options: optionPairs(values), optionsByRecordType: null };
    }
    if (guardianOnly[path]) {
        const values = [...guardianOnly[path]];
        return { type: 'enum', options: optionPairs(values), optionsByRecordType: null };
    }
    if (shared[path]) {
        const entry = shared[path];
        const raw = entry && typeof entry === 'object' && !Array.isArray(entry) && entry.values
            ? entry.values
            : entry;
        const values = [...raw];
        const labelFn = entry.labelFn || ((value) => value);
        return { type: 'enum', options: optionPairs(values, labelFn), optionsByRecordType: null };
    }
    return null;
}

function inferType(path, veteranDoc, guardianDoc) {
    const enumConfig = buildEnumConfig(path);
    if (enumConfig) {
        return enumConfig;
    }
    if (path === 'weight') {
        return { type: 'text' };
    }
    if (path === 'flight.booksOrdered') {
        return { type: 'number' };
    }
    if (path === 'flight.id') {
        return { type: 'text', caseSensitive: true };
    }
    if (path === 'birth_date' || path === 'app_date'
        || path === 'metadata.created_at' || path === 'metadata.updated_at') {
        return { type: 'date' };
    }

    const samples = [valueAt(veteranDoc, path), valueAt(guardianDoc, path)];
    if (samples.some((value) => typeof value === 'boolean')) {
        return { type: 'boolean' };
    }
    if (samples.some((value) => typeof value === 'number')) {
        return { type: 'number' };
    }
    return { type: 'text' };
}

function recordTypesForPath(path, veteranLeaves, guardianLeaves) {
    const onVeteran = veteranLeaves.includes(path);
    const onGuardian = guardianLeaves.includes(path);
    if (onVeteran && onGuardian) {
        return ['Veteran', 'Guardian'];
    }
    if (onVeteran) {
        return ['Veteran'];
    }
    return ['Guardian'];
}

function deepMergeField(base, override) {
    if (!override || typeof override !== 'object') {
        return base;
    }
    const merged = { ...base, ...override };
    if (override.options) {
        merged.options = override.options.map((option) => ({ ...option }));
    }
    if (override.optionsByRecordType) {
        merged.optionsByRecordType = { ...override.optionsByRecordType };
    }
    return merged;
}

const BUILT_IN_METADATA = Object.freeze(
    (() => {
        const meta = {};
        for (const { field } of SYNTHETIC_FIELDS) {
            meta[field] = { label: defaultLabel(field), group: defaultGroup(field) };
        }
        return meta;
    })()
);

function deepFreeze(value) {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            deepFreeze(item);
        }
    } else {
        for (const prop of Object.values(value)) {
            deepFreeze(prop);
        }
    }
    return Object.freeze(value);
}

let cachedDefaultCatalog = null;

/**
 * @param {{ metadata?: Record<string, object> }} [options]
 * @returns {{ version: string, operatorsByType: typeof OPERATORS_BY_TYPE, fields: object[] }}
 */
export function buildSearchCatalog(options = {}) {
    const hasOverrides = Boolean(
        options && options.metadata && Object.keys(options.metadata).length > 0
    );
    if (!hasOverrides && cachedDefaultCatalog) {
        return cachedDefaultCatalog;
    }

    const metadata = { ...BUILT_IN_METADATA, ...(options.metadata || {}) };
    const veteranDoc = new Veteran().toJSON();
    const guardianDoc = new Guardian().toJSON();
    const veteranLeaves = leavesOf(veteranDoc);
    const guardianLeaves = leavesOf(guardianDoc);

    const paths = new Set();
    for (const path of veteranLeaves) {
        if (!isExcluded(path)) {
            paths.add(path);
        }
    }
    for (const path of guardianLeaves) {
        if (!isExcluded(path)) {
            paths.add(path);
        }
    }
    for (const { field } of SYNTHETIC_FIELDS) {
        paths.add(field);
    }

    const fields = [...paths].sort().map((path) => {
        const synthetic = SYNTHETIC_FIELDS.find((entry) => entry.field === path);
        const typeInfo = inferType(path, veteranDoc, guardianDoc);
        const recordTypes = synthetic
            ? [...synthetic.recordTypes]
            : recordTypesForPath(path, veteranLeaves, guardianLeaves);

        const fieldType = typeInfo.type;
        const long = isLongPath(path);
        const operators = long || typeInfo.long === true
            ? [...LONG_TEXT_OPERATORS]
            : [...OPERATORS_BY_TYPE[fieldType]];

        const field = {
            field: path,
            label: defaultLabel(path),
            group: defaultGroup(path),
            type: fieldType,
            recordTypes,
            operators
        };

        if (long) {
            field.long = true;
        }
        if (typeInfo.caseSensitive) {
            field.caseSensitive = true;
        }
        if (typeInfo.options) {
            field.options = typeInfo.options;
            field.optionsByRecordType = typeInfo.optionsByRecordType ?? null;
        }

        return deepMergeField(field, metadata[path]);
    });

    const catalog = {
        operatorsByType: { ...OPERATORS_BY_TYPE },
        fields
    };
    catalog.version = catalogHash(catalog);
    if (!hasOverrides) {
        cachedDefaultCatalog = deepFreeze(catalog);
        return cachedDefaultCatalog;
    }
    return catalog;
}