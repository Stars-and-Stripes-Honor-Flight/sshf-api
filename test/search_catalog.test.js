/**
 * GET /search/catalog contract (issues #172, #211).
 *
 * models/search_catalog.js exports:
 * - buildSearchCatalog(options?) -> { version, operatorsByType, fields }
 * - options.metadata merges over the built-in metadata table by field path
 *   before the catalog is built and hashed (version drift hook)
 *
 * Enum lists are exported constants shared by validate() and the catalog.
 */
import { createHash } from 'node:crypto';
import { expect } from 'chai';
import { Veteran, VET_TYPES } from '../models/veteran.js';
import { Guardian, VALID_CREW_POSITIONS } from '../models/guardian.js';
import { busLabel } from '../utils/bus_label.js';

const OPERATORS_BY_TYPE = Object.freeze({
    text: ['equals', 'starts_with', 'contains', 'wildcard', 'is_empty', 'is_not_empty'],
    number: ['equals', 'before', 'after', 'between', 'is_empty', 'is_not_empty'],
    date: ['equals', 'before', 'after', 'between', 'is_empty', 'is_not_empty'],
    enum: ['is', 'is_not', 'is_empty', 'is_not_empty'],
    boolean: ['is', 'is_not', 'is_empty', 'is_not_empty']
});

const LONG_TEXT_OPERATORS = Object.freeze(['equals', 'contains', 'is_empty', 'is_not_empty']);

const VETERAN_FLIGHT_STATUSES = Object.freeze([
    'Active', 'Flown', 'Deceased', 'Removed', 'Future-Spring', 'Future-Fall', 'Future-PostRestriction'
]);
const GUARDIAN_FLIGHT_STATUSES = Object.freeze([...VETERAN_FLIGHT_STATUSES, 'Copied']);
const FLIGHT_BUSES = Object.freeze([
    'None', 'Alpha1', 'Alpha2', 'Alpha3', 'Alpha4', 'Alpha5',
    'Bravo1', 'Bravo2', 'Bravo3', 'Bravo4', 'Bravo5'
]);
const APPAREL_JACKET_SIZES = Object.freeze(['None', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL']);
const APPAREL_SHIRT_SIZES = Object.freeze([
    'None', 'WXS', 'WS', 'WM', 'WL', 'WXL', 'W2XL', 'W3XL', 'W4XL', 'W5XL',
    'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'
]);
const VETERAN_APPAREL_DELIVERIES = Object.freeze(['None', 'Mailed', 'Pickup', 'Delivered']);
const GUARDIAN_APPAREL_DELIVERIES = Object.freeze(['None', 'Mailed', 'Training', 'Home']);
const APPAREL_ITEMS = Object.freeze(['None', 'Jacket', 'Polo', 'Both']);
const VETERAN_MEDICAL_LEVELS = Object.freeze(['1', '2', '3', '3.5', '4']);
const GUARDIAN_MEDICAL_LEVELS = Object.freeze(['A', 'B', 'C', 'D']);
const FOOD_RESTRICTIONS = Object.freeze(['None', 'Gluten Free', 'Vegetarian', 'Vegan']);
const ROOM_TYPES = Object.freeze(['None', 'Double', 'Single']);
const SERVICE_BRANCHES = Object.freeze(['Unknown', 'Army', 'Air Force', 'Navy', 'Marines', 'Coast Guard']);
const MEDIA_PERMISSIONS = Object.freeze(['Yes', 'No', 'Unknown']);
const HOW_HEARD_ABOUT = Object.freeze([
    'Unknown', 'VA or vet org', 'radio segment', 'tv interview or segment',
    'school or community event', 'an SSHF event or fundraiser',
    'newspaper or magazine ad or story', 'social media', 'family or friend',
    'airport signage or experience', 'Kwik Trip Pump ad', 'other'
]);
const GENDERS = Object.freeze(['M', 'F']);
const GUARDIAN_SHIRT_SIZES = Object.freeze(['None', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL']);
const FLIGHT_TRAINING_TYPES = Object.freeze(['None', 'Main', 'Previous', 'Phone', 'Web', 'Make-up']);
const NOTES_SERVICE = Object.freeze(['Y', 'N']);

const SHARED_EXPORTS = Object.freeze({
    FLIGHT_BUSES,
    APPAREL_JACKET_SIZES,
    APPAREL_SHIRT_SIZES,
    APPAREL_ITEMS,
    FOOD_RESTRICTIONS,
    ROOM_TYPES,
    HOW_HEARD_ABOUT,
    GENDERS
});

const EXCLUDED_EXACT = new Set([
    '_id',
    '_rev',
    'type',
    'veteran.pairings',
    'metadata.created_by',
    'metadata.updated_by'
]);

const PAIRING_SUBFIELDS = new Set([
    'veteran.pairings.id',
    'veteran.pairings.name'
]);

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

function setPath(root, path, value) {
    const parts = path.split('.');
    let cursor = root;
    for (let index = 0; index < parts.length; index += 1) {
        const key = parts[index];
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            throw new Error(`Refusing prototype path ${path}`);
        }
        if (index === parts.length - 1) {
            cursor[key] = value;
            return;
        }
        cursor = cursor[key];
    }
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

function validVeteranData() {
    return {
        type: 'Veteran',
        name: { first: 'Pat', middle: 'Q', last: 'Sample', nickname: 'Skip' },
        birth_date: '1945-01-01',
        gender: 'M',
        address: {
            street: '1 Main St',
            city: 'Town',
            state: 'WI',
            zip: '53703',
            county: 'Dane',
            phone_day: '262-555-0100',
            phone_eve: '262-555-0101',
            phone_mbl: '262-555-0102',
            email: 'pat.sample@example.test'
        },
        service: { branch: 'Army', rank: 'SGT', dates: '1942-1945', activity: 'Sample' },
        flight: { id: 'SSHF-Nov2026', status: 'Active', bus: 'Alpha4', seat: '1A' },
        medical: { level: '2', alt_level: '2', food_restriction: 'None' },
        weight: '180',
        app_date: '2024-03-10',
        apparel: { jacket_size: 'M', shirt_size: 'M', delivery: 'Pickup', item: 'Jacket' },
        accommodations: { room_type: 'Double' },
        call: { how_heard_about: 'Unknown' },
        media_interview_ok: 'Unknown',
        media_newspaper_ok: 'Unknown',
        vet_type: 'WWII'
    };
}

function validGuardianData() {
    return {
        type: 'Guardian',
        name: { first: 'Alex', middle: 'R', last: 'Example', nickname: 'Al' },
        birth_date: '1965-05-15',
        gender: 'F',
        address: {
            street: '2 Oak St',
            city: 'Town',
            state: 'WI',
            zip: '53703',
            county: 'Dane',
            phone_day: '262-555-0199',
            email: 'alex.example@example.test'
        },
        flight: {
            id: 'SSHF-Nov2026',
            status: 'Active',
            bus: 'Alpha1',
            seat: '1B',
            training: 'Main'
        },
        medical: { level: 'B', food_restriction: 'None' },
        weight: '140',
        app_date: '2024-03-10',
        apparel: { jacket_size: 'M', shirt_size: 'M', delivery: 'Training', item: 'Polo' },
        accommodations: { room_type: 'Single' },
        shirt: { size: 'M' },
        notes: { service: 'N' },
        call: { how_heard_about: 'Unknown' },
        crew: { crew_position: '', comms_username: '' }
    };
}

async function loadModels() {
    const veteranModule = await import('../models/veteran.js');
    const guardianModule = await import('../models/guardian.js');
    return { veteranModule, guardianModule };
}

function expectExport(moduleObject, moduleName, exportName, expected) {
    const actual = moduleObject[exportName];
    expect(actual, `${moduleName} must export ${exportName}`).to.deep.equal(expected);
}

async function loadCatalogModule() {
    let catalogModule;
    try {
        catalogModule = await import('../models/search_catalog.js');
    } catch (error) {
        expect.fail(`models/search_catalog.js is not implemented (${error.message})`);
    }
    expect(catalogModule.buildSearchCatalog, 'buildSearchCatalog').to.be.a('function');
    return catalogModule;
}

function fieldByPath(catalog, path) {
    const matches = catalog.fields.filter((field) => field.field === path);
    expect(matches, path).to.have.length(1);
    return matches[0];
}

function optionValues(field, recordType) {
    if (field.optionsByRecordType && field.optionsByRecordType[recordType]) {
        return field.optionsByRecordType[recordType].map((option) => option.value);
    }
    return (field.options || []).map((option) => option.value);
}

describe('search catalog', () => {
    describe('model enum constants match validate()', () => {
        it('exports the validate() enum arrays from veteran.js and guardian.js', async () => {
            const { veteranModule, guardianModule } = await loadModels();
            expectExport(veteranModule, 'veteran.js', 'VET_TYPES', [...VET_TYPES]);
            expectExport(veteranModule, 'veteran.js', 'VETERAN_FLIGHT_STATUSES', [...VETERAN_FLIGHT_STATUSES]);
            expectExport(veteranModule, 'veteran.js', 'VETERAN_APPAREL_DELIVERIES', [...VETERAN_APPAREL_DELIVERIES]);
            expectExport(veteranModule, 'veteran.js', 'VETERAN_MEDICAL_LEVELS', [...VETERAN_MEDICAL_LEVELS]);
            expectExport(veteranModule, 'veteran.js', 'SERVICE_BRANCHES', [...SERVICE_BRANCHES]);
            expectExport(veteranModule, 'veteran.js', 'MEDIA_PERMISSIONS', [...MEDIA_PERMISSIONS]);
            expectExport(guardianModule, 'guardian.js', 'VALID_CREW_POSITIONS', [...VALID_CREW_POSITIONS]);
            expectExport(guardianModule, 'guardian.js', 'GUARDIAN_FLIGHT_STATUSES', [...GUARDIAN_FLIGHT_STATUSES]);
            expectExport(guardianModule, 'guardian.js', 'GUARDIAN_APPAREL_DELIVERIES', [...GUARDIAN_APPAREL_DELIVERIES]);
            expectExport(guardianModule, 'guardian.js', 'GUARDIAN_MEDICAL_LEVELS', [...GUARDIAN_MEDICAL_LEVELS]);
            expectExport(guardianModule, 'guardian.js', 'GUARDIAN_SHIRT_SIZES', [...GUARDIAN_SHIRT_SIZES]);
            expectExport(guardianModule, 'guardian.js', 'FLIGHT_TRAINING_TYPES', [...FLIGHT_TRAINING_TYPES]);
            expectExport(guardianModule, 'guardian.js', 'NOTES_SERVICE', [...NOTES_SERVICE]);
            for (const [name, expected] of Object.entries(SHARED_EXPORTS)) {
                expectExport(veteranModule, 'veteran.js', name, [...expected]);
                expectExport(guardianModule, 'guardian.js', name, [...expected]);
                expect(guardianModule[name], `guardian.js re-exports ${name} from veteran.js`)
                    .to.equal(veteranModule[name]);
            }
        });

        it('accepts every exported enum value in validate() and rejects a value outside the list', async () => {
            const { veteranModule, guardianModule } = await loadModels();
            const cases = [
                ['flight.status', veteranModule.VETERAN_FLIGHT_STATUSES, 'Invalid flight status', Veteran, validVeteranData],
                ['flight.bus', veteranModule.FLIGHT_BUSES, 'Invalid bus assignment', Veteran, validVeteranData],
                ['apparel.jacket_size', veteranModule.APPAREL_JACKET_SIZES, 'Invalid jacket size', Veteran, validVeteranData],
                ['apparel.shirt_size', veteranModule.APPAREL_SHIRT_SIZES, 'Invalid shirt size', Veteran, validVeteranData],
                ['apparel.delivery', veteranModule.VETERAN_APPAREL_DELIVERIES, 'Invalid delivery method', Veteran, validVeteranData],
                ['apparel.item', veteranModule.APPAREL_ITEMS, 'Invalid apparel item', Veteran, validVeteranData],
                ['medical.level', veteranModule.VETERAN_MEDICAL_LEVELS, 'Medical level must be', Veteran, validVeteranData],
                ['medical.alt_level', veteranModule.VETERAN_MEDICAL_LEVELS, 'Medical level must be', Veteran, validVeteranData],
                ['medical.food_restriction', veteranModule.FOOD_RESTRICTIONS, 'Invalid food restriction', Veteran, validVeteranData],
                ['accommodations.room_type', veteranModule.ROOM_TYPES, 'Invalid room type', Veteran, validVeteranData],
                ['service.branch', veteranModule.SERVICE_BRANCHES, 'Invalid service branch', Veteran, validVeteranData],
                ['media_interview_ok', veteranModule.MEDIA_PERMISSIONS, 'Media interview permission', Veteran, validVeteranData],
                ['media_newspaper_ok', veteranModule.MEDIA_PERMISSIONS, 'Media newspaper permission', Veteran, validVeteranData],
                ['call.how_heard_about', veteranModule.HOW_HEARD_ABOUT, 'Invalid how heard about', Veteran, validVeteranData],
                ['gender', veteranModule.GENDERS, 'Gender must be', Veteran, validVeteranData],
                ['vet_type', veteranModule.VET_TYPES, 'Invalid veteran type', Veteran, validVeteranData],
                ['flight.status', guardianModule.GUARDIAN_FLIGHT_STATUSES, 'Invalid flight status', Guardian, validGuardianData],
                ['flight.bus', guardianModule.FLIGHT_BUSES, 'Invalid bus assignment', Guardian, validGuardianData],
                ['apparel.delivery', guardianModule.GUARDIAN_APPAREL_DELIVERIES, 'Invalid delivery method', Guardian, validGuardianData],
                ['medical.level', guardianModule.GUARDIAN_MEDICAL_LEVELS, 'Medical level must be', Guardian, validGuardianData],
                ['shirt.size', guardianModule.GUARDIAN_SHIRT_SIZES, 'Invalid shirt size', Guardian, validGuardianData],
                ['flight.training', guardianModule.FLIGHT_TRAINING_TYPES, 'Invalid training type', Guardian, validGuardianData],
                ['notes.service', guardianModule.NOTES_SERVICE, 'Service notes must be', Guardian, validGuardianData],
                ['call.how_heard_about', guardianModule.HOW_HEARD_ABOUT, 'Invalid how heard about', Guardian, validGuardianData]
            ];

            for (const [path, values, invalidMessage, Model, factory] of cases) {
                expect(values, `${Model.name} ${path}`).to.be.an('array').that.is.not.empty;
                for (const value of values) {
                    const record = new Model(factory());
                    setPath(record, path, value);
                    expect(() => record.validate(), `${Model.name} ${path}=${value}`).to.not.throw();
                }
                const rejected = new Model(factory());
                setPath(rejected, path, 'Not A Real Value');
                expect(() => rejected.validate(), `${Model.name} ${path}`).to.throw(invalidMessage);
            }

            const crew = new Guardian(validGuardianData());
            for (const position of guardianModule.VALID_CREW_POSITIONS) {
                crew.crew.crew_position = position;
                crew.crew.comms_username = position ? 'sample.crew' : '';
                expect(() => crew.validate(), position || '(empty crew)').to.not.throw();
            }
            crew.crew.crew_position = 'Not A Real Position';
            crew.crew.comms_username = 'sample.crew';
            expect(() => crew.validate()).to.throw('Invalid crew position');
        });

        it('does not format-validate app_date, so the catalog must not assume a dev-data date type', () => {
            const veteran = new Veteran(validVeteranData());
            veteran.app_date = 'not-a-date';
            expect(() => veteran.validate()).to.not.throw();

            const guardian = new Guardian(validGuardianData());
            guardian.app_date = '03/10/2024';
            expect(() => guardian.validate()).to.not.throw();
        });
    });

    describe('buildSearchCatalog', () => {
        let buildSearchCatalog;
        let catalogError;

        beforeEach(async () => {
            catalogError = null;
            buildSearchCatalog = null;
            try {
                ({ buildSearchCatalog } = await loadCatalogModule());
            } catch (error) {
                catalogError = error;
                buildSearchCatalog = null;
            }
        });

        function catalog() {
            if (!buildSearchCatalog) {
                throw catalogError;
            }
            return buildSearchCatalog();
        }

        it('classifies every Veteran and Guardian leaf, and a synthetic extra leaf is unclassified', () => {
            const result = catalog();
            const veteranLeaves = leavesOf(new Veteran().toJSON());
            const guardianLeaves = leavesOf(new Guardian().toJSON());
            const catalogPaths = new Set(result.fields.map((field) => field.field));

            function unclassified(paths) {
                return paths.filter((path) => !catalogPaths.has(path) && !isExcluded(path));
            }

            expect(unclassified(veteranLeaves), 'Veteran leaves').to.deep.equal([]);
            expect(unclassified(guardianLeaves), 'Guardian leaves').to.deep.equal([]);

            const veteranDoc = new Veteran().toJSON();
            veteranDoc.synthetic = { extra_leaf: 'x' };
            expect(unclassified(leavesOf(veteranDoc))).to.deep.equal(['synthetic.extra_leaf']);

            const allowed = new Set([...veteranLeaves, ...guardianLeaves, ...PAIRING_SUBFIELDS]);
            for (const field of result.fields) {
                expect(allowed.has(field.field), `unexpected catalog field ${field.field}`).to.equal(true);
                const onVeteran = veteranLeaves.includes(field.field);
                const onGuardian = guardianLeaves.includes(field.field);
                if (onVeteran && onGuardian) {
                    expect(field.recordTypes, field.field).to.have.members(['Veteran', 'Guardian']);
                    expect(field.recordTypes, field.field).to.have.length(2);
                } else if (onVeteran) {
                    expect(field.recordTypes, field.field).to.deep.equal(['Veteran']);
                } else if (onGuardian) {
                    expect(field.recordTypes, field.field).to.deep.equal(['Guardian']);
                }
            }
        });

        it('keeps _id, _rev, type, history, and the other excluded paths out of the catalog', () => {
            const result = catalog();
            const paths = new Set(result.fields.map((field) => field.field));
            for (const path of [
                '_id',
                '_rev',
                'type',
                'flight.history',
                'call.history',
                'guardian.history',
                'veteran.history',
                'metadata.created_by',
                'metadata.updated_by',
                'veteran.pairings'
            ]) {
                expect(isExcluded(path), path).to.equal(true);
                expect(paths.has(path), path).to.equal(false);
            }
            expect(paths.has('metadata.created_at')).to.equal(true);
            expect(paths.has('metadata.updated_at')).to.equal(true);
        });

        it('includes the fields the model walk must not drop', () => {
            const result = catalog();
            for (const path of [
                'vet_type',
                'crew.crew_position',
                'flight.group',
                'flight.nofly',
                'flight.training',
                'flight.training_notes',
                'flight.training_see_doc',
                'flight.training_complete',
                'flight.booksOrdered',
                'weight',
                'flight.id',
                'birth_date',
                'app_date',
                'metadata.created_at',
                'metadata.updated_at'
            ]) {
                const field = fieldByPath(result, path);
                expect(field.label, path).to.be.a('string').that.is.not.empty;
                expect(field.group, path).to.be.a('string').that.is.not.empty;
            }
        });

        it('sources vet_type and crew.crew_position from the existing model constants', async () => {
            const result = catalog();
            const { guardianModule } = await loadModels();
            const vetType = fieldByPath(result, 'vet_type');
            expect(vetType.type).to.equal('enum');
            expect(vetType.recordTypes).to.deep.equal(['Veteran']);
            expect(vetType.options.map((option) => option.value)).to.deep.equal([...VET_TYPES]);
            expect(vetType.options.map((option) => option.label)).to.deep.equal([...VET_TYPES]);
            expect(vetType.optionsByRecordType).to.equal(null);
            expect(VET_TYPES).to.have.length(8);

            const crew = fieldByPath(result, 'crew.crew_position');
            const positions = guardianModule.VALID_CREW_POSITIONS.filter((value) => value !== '');
            expect(crew.type).to.equal('enum');
            expect(crew.recordTypes).to.deep.equal(['Guardian']);
            expect(crew.options.map((option) => option.value)).to.deep.equal(positions);
            expect(crew.options.map((option) => option.label)).to.deep.equal(positions);
            expect(crew.optionsByRecordType).to.equal(null);
        });

        it('uses exported constants for enum options, with optionsByRecordType where the lists differ', async () => {
            const result = catalog();
            const { veteranModule, guardianModule } = await loadModels();

            function expectShared(path, values, options = {}) {
                const field = fieldByPath(result, path);
                expect(field.type, path).to.equal('enum');
                expect(field.options.map((option) => option.value), path).to.deep.equal([...values]);
                if (!options.skipLabelCheck) {
                    expect(field.options.map((option) => option.label), path).to.deep.equal([...values]);
                }
                expect(field.optionsByRecordType, path).to.equal(null);
            }

            function expectDivergent(path, veteranValues, guardianValues) {
                const field = fieldByPath(result, path);
                expect(field.type, path).to.equal('enum');
                expect(field.optionsByRecordType, path).to.be.an('object');
                expect(optionValues(field, 'Veteran'), path).to.deep.equal([...veteranValues]);
                expect(optionValues(field, 'Guardian'), path).to.deep.equal([...guardianValues]);
                const union = field.options.map((option) => option.value);
                expect([...union].sort(), path).to.deep.equal(
                    [...new Set([...veteranValues, ...guardianValues])].sort()
                );
            }

            expectDivergent(
                'flight.status',
                veteranModule.VETERAN_FLIGHT_STATUSES,
                guardianModule.GUARDIAN_FLIGHT_STATUSES
            );
            expectDivergent(
                'apparel.delivery',
                veteranModule.VETERAN_APPAREL_DELIVERIES,
                guardianModule.GUARDIAN_APPAREL_DELIVERIES
            );
            expectDivergent(
                'medical.level',
                veteranModule.VETERAN_MEDICAL_LEVELS,
                guardianModule.GUARDIAN_MEDICAL_LEVELS
            );

            expectShared('flight.bus', veteranModule.FLIGHT_BUSES, { skipLabelCheck: true });

            expectShared('apparel.jacket_size', veteranModule.APPAREL_JACKET_SIZES);
            expectShared('apparel.shirt_size', veteranModule.APPAREL_SHIRT_SIZES);
            expectShared('apparel.item', veteranModule.APPAREL_ITEMS);
            expectShared('medical.food_restriction', veteranModule.FOOD_RESTRICTIONS);
            expectShared('accommodations.room_type', veteranModule.ROOM_TYPES);
            expectShared('call.how_heard_about', veteranModule.HOW_HEARD_ABOUT);
            expectShared('gender', veteranModule.GENDERS);

            const altLevel = fieldByPath(result, 'medical.alt_level');
            expect(altLevel.recordTypes).to.deep.equal(['Veteran']);
            expect(altLevel.options.map((option) => option.value)).to.deep.equal(
                [...veteranModule.VETERAN_MEDICAL_LEVELS]
            );

            const branch = fieldByPath(result, 'service.branch');
            expect(branch.recordTypes).to.deep.equal(['Veteran']);
            expect(branch.options.map((option) => option.value)).to.deep.equal(
                [...veteranModule.SERVICE_BRANCHES]
            );

            for (const path of ['media_interview_ok', 'media_newspaper_ok']) {
                const field = fieldByPath(result, path);
                expect(field.recordTypes, path).to.deep.equal(['Veteran']);
                expect(field.options.map((option) => option.value), path).to.deep.equal(
                    [...veteranModule.MEDIA_PERMISSIONS]
                );
            }

            const training = fieldByPath(result, 'flight.training');
            expect(training.recordTypes).to.deep.equal(['Guardian']);
            expect(training.options.map((option) => option.value)).to.deep.equal(
                [...guardianModule.FLIGHT_TRAINING_TYPES]
            );

            const serviceNotes = fieldByPath(result, 'notes.service');
            expect(serviceNotes.type).to.equal('enum');
            expect(serviceNotes.recordTypes).to.deep.equal(['Guardian']);
            expect(serviceNotes.long).to.not.equal(true);
            expect(serviceNotes.options.map((option) => option.value)).to.deep.equal(
                [...guardianModule.NOTES_SERVICE]
            );

            const shirt = fieldByPath(result, 'shirt.size');
            expect(shirt.type).to.equal('enum');
            expect(shirt.recordTypes).to.have.members(['Veteran', 'Guardian']);
            expect(shirt.recordTypes).to.have.length(2);
            expect(shirt.optionsByRecordType).to.equal(null);
            expect(shirt.options.map((option) => option.value)).to.deep.equal(
                [...guardianModule.GUARDIAN_SHIRT_SIZES]
            );
        });

        it('labels flight.bus with the ten color names plus None', () => {
            const bus = fieldByPath(catalog(), 'flight.bus');
            expect(bus.label).to.equal('Bus');
            expect(bus.group).to.equal('Flight');
            expect(bus.type).to.equal('enum');
            expect(bus.recordTypes).to.have.members(['Veteran', 'Guardian']);
            expect(bus.options.map((option) => option.value)).to.deep.equal([...FLIGHT_BUSES]);
            expect(bus.optionsByRecordType).to.equal(null);
            for (const option of bus.options) {
                if (option.value === 'None') {
                    expect(option.label).to.equal('None');
                } else {
                    expect(option.label, option.value).to.equal(busLabel(option.value));
                }
            }
            expect(bus.options.map((option) => option.label)).to.include.members([
                'Alpha Red', 'Alpha White', 'Alpha Blue', 'Alpha Green', 'Alpha Gold',
                'Bravo Red', 'Bravo White', 'Bravo Blue', 'Bravo Green', 'Bravo Gold'
            ]);
        });

        it('sets operators from operatorsByType, and long text omits wildcard', () => {
            const result = catalog();
            expect(result.operatorsByType).to.deep.equal(OPERATORS_BY_TYPE);
            const veteran = new Veteran().toJSON();
            const guardian = new Guardian().toJSON();

            for (const field of result.fields) {
                expect(OPERATORS_BY_TYPE[field.type], `${field.field} type`).to.be.an('array');
                if (field.long === true || isLongPath(field.field)) {
                    expect(field.long, field.field).to.equal(true);
                    expect(field.operators, field.field).to.deep.equal([...LONG_TEXT_OPERATORS]);
                    expect(field.operators, field.field).to.not.include('wildcard');
                } else {
                    expect(field.operators, field.field).to.deep.equal(OPERATORS_BY_TYPE[field.type]);
                }

                const samples = [valueAt(veteran, field.field), valueAt(guardian, field.field)];
                if (samples.some((value) => typeof value === 'boolean')) {
                    expect(field.type, field.field).to.equal('boolean');
                }
                if (samples.some((value) => typeof value === 'number')) {
                    expect(field.type, field.field).to.equal('number');
                }
            }

            expect(fieldByPath(result, 'address.city').long).to.not.equal(true);
            expect(fieldByPath(result, 'medical.limitations').operators).to.not.include('wildcard');
            expect(fieldByPath(result, 'flight.status_note').operators).to.not.include('wildcard');
            expect(fieldByPath(result, 'notes.other').operators).to.not.include('wildcard');
        });

        it('types weight as text, booksOrdered as number, booleans as boolean, and flight.id as case-sensitive text', () => {
            const result = catalog();
            const weight = fieldByPath(result, 'weight');
            expect(weight.type).to.equal('text');
            expect(weight.recordTypes).to.have.members(['Veteran', 'Guardian']);

            const books = fieldByPath(result, 'flight.booksOrdered');
            expect(books.type).to.equal('number');
            expect(books.recordTypes).to.deep.equal(['Guardian']);

            const nofly = fieldByPath(result, 'flight.nofly');
            expect(nofly.type).to.equal('boolean');

            const flightId = fieldByPath(result, 'flight.id');
            expect(flightId.type).to.equal('text');
            expect(flightId.caseSensitive).to.equal(true);

            expect(fieldByPath(result, 'birth_date').type).to.equal('date');
            expect(fieldByPath(result, 'metadata.created_at').type).to.equal('date');
            expect(fieldByPath(result, 'metadata.updated_at').type).to.equal('date');

            const appDate = fieldByPath(result, 'app_date');
            expect(appDate.recordTypes).to.have.members(['Veteran', 'Guardian']);
            expect(['date', 'text']).to.include(appDate.type);
            expect(appDate.operators).to.deep.equal(OPERATORS_BY_TYPE[appDate.type]);
        });

        it('hashes a sorted catalog payload and changes the hash when metadata changes', () => {
            const first = catalog();
            const second = buildSearchCatalog();
            expect(first.version).to.match(/^[0-9a-f]{64}$/);
            expect(first.version).to.not.match(/^[0-9a-f]{8}$/);
            expect(first.version).to.equal(catalogHash(first));
            expect(second).to.deep.equal(first);

            const relabeled = buildSearchCatalog({
                metadata: {
                    'address.city': { label: 'Municipality' }
                }
            });
            expect(fieldByPath(relabeled, 'address.city').label).to.equal('Municipality');
            expect(relabeled.version).to.not.equal(first.version);
            expect(relabeled.version).to.equal(catalogHash(relabeled));

            const gender = fieldByPath(first, 'gender');
            const extraGender = buildSearchCatalog({
                metadata: {
                    gender: {
                        options: [...gender.options, { value: 'X', label: 'X' }]
                    }
                }
            });
            expect(fieldByPath(extraGender, 'gender').options.map((option) => option.value)).to.include('X');
            expect(extraGender.version).to.not.equal(first.version);
        });

        it('exposes paired guardian and veteran id and name fields', () => {
            const result = catalog();
            const labels = {
                'guardian.id': /paired guardian(?:\/veteran)? id/i,
                'guardian.name': /paired guardian(?:\/veteran)? name/i,
                'veteran.pairings.id': /paired (?:guardian\/)?veteran id/i,
                'veteran.pairings.name': /paired (?:guardian\/)?veteran name/i
            };
            for (const [path, pattern] of Object.entries(labels)) {
                const field = fieldByPath(result, path);
                expect(field.label, path).to.match(pattern);
                expect(field.type, path).to.equal('text');
            }
            expect(fieldByPath(result, 'guardian.id').recordTypes).to.deep.equal(['Veteran']);
            expect(fieldByPath(result, 'guardian.name').recordTypes).to.deep.equal(['Veteran']);
            expect(fieldByPath(result, 'veteran.pairings.id').recordTypes).to.deep.equal(['Guardian']);
            expect(fieldByPath(result, 'veteran.pairings.name').recordTypes).to.deep.equal(['Guardian']);
            expect(fieldByPath(result, 'guardian.id').label).to.equal('Paired guardian ID');
            expect(fieldByPath(result, 'guardian.name').label).to.equal('Paired guardian name');
        });

        it('memoizes and freezes the default catalog while still honoring metadata overrides', () => {
            const first = buildSearchCatalog();
            const second = buildSearchCatalog();
            expect(second).to.equal(first);
            expect(Object.isFrozen(first)).to.equal(true);
            expect(Object.isFrozen(first.fields)).to.equal(true);
            expect(Object.isFrozen(first.fields[0])).to.equal(true);

            const overridden = buildSearchCatalog({
                metadata: { 'address.city': { label: 'Township' } }
            });
            expect(overridden).to.not.equal(first);
            expect(fieldByPath(first, 'address.city').label).to.equal('City');
            expect(fieldByPath(overridden, 'address.city').label).to.equal('Township');
        });
    });
});
