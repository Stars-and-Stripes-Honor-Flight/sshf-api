/**
 * POST /search/structured compile contract (issues #172, #211).
 *
 * models/structured_search_request.js exports:
 * - export function escapeRegex(value)
 * - export class StructuredSearchRequest
 *     constructor(data) throws Error 'Validation failed: ...'
 *     compile() -> { selector, fields, limit, bookmark?, catalogVersion }
 *     toRequestBody() -> the QueryRequest body, with update: true
 *
 * Text equals/starts_with/contains/wildcard are case-insensitive regexes.
 * flight.id is caseSensitive, so equals uses $eq. contains is unanchored
 * (?is). is_not and is_not_empty wrap the positive test in $not because
 * Mango $ne/$nin do not match a document that lacks the field.
 */
import { expect } from 'chai';
import { QueryRequest } from '../models/query_request.js';

const FIXED_SELECTOR_KEYS = new Set([
    '$and', '$or', '$not', '$elemMatch',
    '$eq', '$in', '$lt', '$gt', '$gte', '$lte',
    '$regex', '$exists', '$size',
    'type'
]);

const PHONE_FIELDS = ['address.phone_day', 'address.phone_eve', 'address.phone_mbl'];

function compileMangoRegex(pattern) {
    let source = pattern;
    let flags = '';
    source = source.replace(/\(\?([ims]+)\)/, (_match, flag) => {
        flags += flag;
        return '';
    });
    return new RegExp(source, flags);
}

function visit(node, visitor) {
    if (Array.isArray(node)) {
        node.forEach((item) => visit(item, visitor));
        return;
    }
    if (!node || typeof node !== 'object') {
        return;
    }
    visitor(node);
    for (const value of Object.values(node)) {
        visit(value, visitor);
    }
}

function clausesFor(selector, field) {
    const found = [];
    visit(selector, (node) => {
        if (Object.prototype.hasOwnProperty.call(node, field)) {
            found.push(node[field]);
        }
    });
    return found;
}

function regexFor(selector, field) {
    const patterns = clausesFor(selector, field)
        .map((clause) => (clause && typeof clause.$regex === 'string' ? clause.$regex : null))
        .filter(Boolean);
    expect(patterns, field).to.have.length(1);
    return patterns[0];
}

function assertSelectorKeys(selector, catalogFields) {
    const allowedFields = new Set(catalogFields);
    const bad = [];
    const walk = (node, parentKey) => {
        if (Array.isArray(node)) {
            node.forEach((item) => walk(item, parentKey));
            return;
        }
        if (!node || typeof node !== 'object') {
            return;
        }
        for (const [key, child] of Object.entries(node)) {
            const allowed = FIXED_SELECTOR_KEYS.has(key)
                || allowedFields.has(key)
                || (parentKey === '$elemMatch' && (key === 'id' || key === 'name'));
            if (!allowed) {
                bad.push(key);
            }
            walk(child, key);
        }
    };
    walk(selector, null);
    expect(bad, `unexpected selector keys in ${JSON.stringify(selector)}`).to.deep.equal([]);
}

function typeClause(selector) {
    const clauses = clausesFor(selector, 'type');
    expect(clauses, 'selector always contains type').to.have.length(1);
    const clause = clauses[0];
    if (typeof clause === 'string') {
        return [clause];
    }
    if (clause && clause.$eq) {
        return [clause.$eq];
    }
    if (clause && Array.isArray(clause.$in)) {
        return clause.$in;
    }
    expect.fail(`unexpected type clause ${JSON.stringify(clause)}`);
    return [];
}

async function loadCompiler() {
    let compiler;
    try {
        compiler = await import('../models/structured_search_request.js');
    } catch (error) {
        expect.fail(`models/structured_search_request.js is not implemented (${error.message})`);
    }
    expect(compiler.escapeRegex, 'escapeRegex').to.be.a('function');
    expect(compiler.StructuredSearchRequest, 'StructuredSearchRequest').to.be.a('function');
    return compiler;
}

async function loadFieldNames() {
    let catalogModule;
    try {
        catalogModule = await import('../models/search_catalog.js');
    } catch (error) {
        expect.fail(`models/search_catalog.js is not implemented (${error.message})`);
    }
    return catalogModule.buildSearchCatalog().fields.map((field) => field.field);
}

function requestFor(StructuredSearchRequest, data) {
    return new StructuredSearchRequest(data);
}

describe('StructuredSearchRequest', () => {
    describe('escapeRegex', () => {
        const literals = [
            ['.*', '\\.\\*', 'abc'],
            ['^', '\\^', 'start'],
            ['$', '\\$', 'end'],
            ['(a+)+', '\\(a\\+\\)\\+', 'aaa'],
            ['[0-9]', '\\[0-9\\]', '5'],
            ['\\', '\\\\', 'E'],
            ['|', '\\|', 'a'],
            ['?', '\\?', ''],
            ['+', '\\+', 'a'],
            ['{1,3}', '\\{1,3\\}', 'aaa'],
            ['\\E', '\\\\E', 'E'],
            ['é', 'é', 'e'],
            [' ', '\\ ', 'ab']
        ];

        it('escapes every ASCII non-alphanumeric character and leaves unicode letters', async () => {
            const { escapeRegex } = await loadCompiler();
            for (const [raw, escaped] of literals) {
                expect(escapeRegex(raw), JSON.stringify(raw)).to.equal(escaped);
            }
            expect(() => escapeRegex('a\u0001b')).to.throw(/Validation failed/);
            expect(() => escapeRegex('line\n')).to.throw(/Validation failed/);
        });

        it('compiles each escaped literal so the regex matches only that literal', async () => {
            const { escapeRegex } = await loadCompiler();
            for (const [raw, escaped, negative] of literals) {
                const equals = compileMangoRegex(`^(?i)${escapeRegex(raw)}$`);
                const contains = compileMangoRegex(`(?is)${escapeRegex(raw)}`);
                expect(equals.test(raw), `equals ${JSON.stringify(raw)}`).to.equal(true);
                expect(equals.test(raw.toUpperCase()), `equals case ${JSON.stringify(raw)}`).to.equal(true);
                expect(equals.test(`x${raw}`), `equals prefix ${JSON.stringify(raw)}`).to.equal(false);
                expect(equals.test(`${raw}x`), `equals suffix ${JSON.stringify(raw)}`).to.equal(false);
                expect(contains.test(`xx${raw}yy`), `contains ${JSON.stringify(raw)}`).to.equal(true);
                if (negative !== raw) {
                    expect(contains.test(negative), `contains negative ${JSON.stringify(raw)}`).to.equal(false);
                }
                expect(escapeRegex(raw)).to.equal(escaped);
            }
        });
    });

    describe('text operators', () => {
        it('anchors starts_with and equals, leaves contains unanchored, and keeps wildcard metacharacters literal', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            const starts = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'name.last', op: 'starts_with', value: 'Sm' }]
            }).compile();
            const startsPattern = regexFor(starts.selector, 'name.last');
            const startsRegex = compileMangoRegex(startsPattern);
            expect(startsPattern).to.equal('^(?i)Sm');
            expect(startsRegex.test('Smith')).to.equal(true);
            expect(startsRegex.test('smith')).to.equal(true);
            expect(startsRegex.test('xxSmith')).to.equal(false);

            const equals = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'address.city', op: 'equals', value: 'Racine' }]
            }).compile();
            const equalsPattern = regexFor(equals.selector, 'address.city');
            const equalsRegex = compileMangoRegex(equalsPattern);
            expect(equalsPattern).to.equal('^(?i)Racine$');
            expect(equalsRegex.test('Racine')).to.equal(true);
            expect(equalsRegex.test('racine')).to.equal(true);
            expect(equalsRegex.test('RacineX')).to.equal(false);
            expect(equalsRegex.test('XRacine')).to.equal(false);

            const contains = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'address.city', op: 'contains', value: 'mi' }]
            }).compile();
            const containsPattern = regexFor(contains.selector, 'address.city');
            const containsRegex = compileMangoRegex(containsPattern);
            expect(containsPattern).to.equal('(?is)mi');
            expect(containsRegex.test('Smith')).to.equal(true);
            expect(containsRegex.test('xxMIyy')).to.equal(true);
            expect(containsRegex.test('Sth')).to.equal(false);

            const wildcard = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'name.last', op: 'wildcard', value: 'Sm*th' }]
            }).compile();
            const wildcardPattern = regexFor(wildcard.selector, 'name.last');
            const wildcardRegex = compileMangoRegex(wildcardPattern);
            expect(wildcardPattern).to.equal('^(?is)Sm.*th$');
            expect(wildcardRegex.test('Smith')).to.equal(true);
            expect(wildcardRegex.test('Smyth')).to.equal(true);
            expect(wildcardRegex.test('smith')).to.equal(true);
            expect(wildcardRegex.test('Smithers')).to.equal(false);
            expect(wildcardRegex.test('xxSmith')).to.equal(false);

            const literalStar = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'name.last', op: 'wildcard', value: 'S.*th' }]
            }).compile();
            const literalPattern = regexFor(literalStar.selector, 'name.last');
            const literalRegex = compileMangoRegex(literalPattern);
            expect(literalPattern).to.equal('^(?is)S\\..*th$');
            expect(literalRegex.test('S.th')).to.equal(true);
            expect(literalRegex.test('S.XXXth')).to.equal(true);
            expect(literalRegex.test('Smith')).to.equal(false);
            expect(literalRegex.test('SXth')).to.equal(false);

            const flightId = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.id', op: 'equals', value: 'SSHF-Nov2026' }]
            }).compile();
            expect(clausesFor(flightId.selector, 'flight.id')).to.deep.equal([
                { $eq: 'SSHF-Nov2026' }
            ]);
            expect(JSON.stringify(flightId.selector)).to.not.include('(?i)');
        });

        it('rejects more than 3 wildcards, values over 200 characters, control characters, and empty values', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const rejected = [
                { field: 'name.last', op: 'wildcard', value: 'a*b*c*d*e' },
                { field: 'name.last', op: 'equals', value: 'a'.repeat(201) },
                { field: 'name.last', op: 'contains', value: 'bad\u0007value' },
                { field: 'name.last', op: 'equals', value: '' },
                { field: 'name.last', op: 'starts_with', value: '' },
                { field: 'name.last', op: 'wildcard', value: '' }
            ];
            for (const condition of rejected) {
                expect(
                    () => requestFor(StructuredSearchRequest, { conditions: [condition] }),
                    JSON.stringify(condition)
                ).to.throw(/Validation failed/);
            }

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'name.last', op: 'wildcard', value: 'a*b*c*d' }]
            })).to.not.throw();
            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'name.last', op: 'equals', value: 'a'.repeat(200) }]
            })).to.not.throw();
        });
    });

    describe('allowlist and value types', () => {
        it('rejects unknown fields, $-prefixed fields, the wrong record type, and operators the field does not allow', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const rejected = [
                [{ field: 'not.a.field', op: 'equals', value: 'x' }, /Validation failed/],
                [{ field: '$where', op: 'equals', value: 'x' }, /Validation failed/],
                [{ field: 'address.city', op: 'is', value: 'Town' }, /Validation failed/],
                [{ field: 'flight.nofly', op: 'contains', value: 'true' }, /Validation failed/],
                [{ field: 'medical.limitations', op: 'wildcard', value: 'cane*' }, /Validation failed/]
            ];
            for (const [condition, pattern] of rejected) {
                expect(
                    () => requestFor(StructuredSearchRequest, { conditions: [condition] }),
                    JSON.stringify(condition)
                ).to.throw(pattern);
            }

            expect(() => requestFor(StructuredSearchRequest, {
                types: ['Veteran'],
                conditions: [{ field: 'crew.crew_position', op: 'is', value: 'Medical Team' }]
            })).to.throw(/field crew\.crew_position is not available for Veteran/);

            expect(() => requestFor(StructuredSearchRequest, {
                types: ['Guardian'],
                conditions: [{ field: 'vet_type', op: 'is', value: 'WWII' }]
            })).to.throw(/field vet_type is not available for Guardian/);
        });

        it('rejects objects, nested arrays, null, and arrays on operators that are not is or is_not', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const fieldNames = await loadFieldNames();
            const rejected = [
                { field: 'flight.booksOrdered', op: 'equals', value: { $ne: 1 } },
                { field: 'flight.status', op: 'is', value: [['Active']] },
                { field: 'address.city', op: 'equals', value: null },
                { field: 'address.city', op: 'equals', value: ['Town'] },
                { field: 'flight.nofly', op: 'is', value: 'true' }
            ];
            for (const condition of rejected) {
                expect(
                    () => requestFor(StructuredSearchRequest, { conditions: [condition] }),
                    JSON.stringify(condition)
                ).to.throw(/Validation failed/);
            }

            const compiled = requestFor(StructuredSearchRequest, {
                text: 'sample',
                conditions: [
                    { field: 'address.city', op: 'contains', value: 'Town' },
                    { field: 'flight.bus', op: 'is', value: ['Alpha Green', 'Alpha4'] },
                    { field: 'flight.nofly', op: 'is', value: false }
                ]
            }).compile();
            assertSelectorKeys(compiled.selector, fieldNames);
            expect(JSON.stringify(compiled.selector)).to.not.include('"$ne"');
            expect(JSON.stringify(compiled.selector)).to.not.include('"$set"');
        });

        it('rejects an inverted between, a bad date, and a non-numeric number', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const rejected = [
                { field: 'flight.booksOrdered', op: 'between', value: [10, 1] },
                { field: 'birth_date', op: 'between', value: ['2024-12-31', '2024-01-01'] },
                { field: 'birth_date', op: 'equals', value: '03/10/2024' },
                { field: 'birth_date', op: 'before', value: 'not-a-date' },
                { field: 'flight.booksOrdered', op: 'equals', value: '12' },
                { field: 'flight.booksOrdered', op: 'after', value: { min: 1 } }
            ];
            for (const condition of rejected) {
                expect(
                    () => requestFor(StructuredSearchRequest, { conditions: [condition] }),
                    JSON.stringify(condition)
                ).to.throw(/Validation failed/);
            }

            const between = requestFor(StructuredSearchRequest, {
                types: ['Guardian'],
                conditions: [{ field: 'flight.booksOrdered', op: 'between', value: [1, 5] }]
            }).compile();
            expect(clausesFor(between.selector, 'flight.booksOrdered')[0]).to.deep.equal({
                $gte: 1,
                $lte: 5
            });

            const sameDay = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'birth_date', op: 'between', value: ['2024-03-10', '2024-03-10'] }]
            }).compile();
            expect(clausesFor(sameDay.selector, 'birth_date')[0]).to.include({
                $gte: '2024-03-10',
                $lte: '2024-03-10'
            });

            const iso = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'after', value: '2024-03-10T15:04:05Z' }]
            }).compile();
            expect(clausesFor(iso.selector, 'metadata.created_at')[0]).to.deep.equal({
                $gt: '2024-03-10T15:04:05Z'
            });

            const before = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'birth_date', op: 'before', value: '2020-01-01' }]
            }).compile();
            expect(clausesFor(before.selector, 'birth_date')[0]).to.deep.equal({
                $lt: '2020-01-01'
            });
        });

        it('rejects non-finite numbers, invalid calendar dates, and malformed ISO timestamps', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const rejected = [
                { field: 'flight.booksOrdered', op: 'equals', value: Number.NaN },
                { field: 'flight.booksOrdered', op: 'after', value: Number.POSITIVE_INFINITY },
                { field: 'flight.booksOrdered', op: 'between', value: [Number.NEGATIVE_INFINITY, 5] },
                { field: 'flight.booksOrdered', op: 'between', value: [1, Number.NaN] },
                { field: 'birth_date', op: 'equals', value: '2024-99-99' },
                { field: 'birth_date', op: 'equals', value: '2024-02-31' },
                { field: 'birth_date', op: 'equals', value: '2023-02-29' },
                { field: 'metadata.created_at', op: 'equals', value: '2024-03-10Tgarbage' },
                { field: 'metadata.created_at', op: 'equals', value: '2024-03-10Tgarbage\u0007' },
                { field: 'metadata.created_at', op: 'after', value: '2024-03-10T25:00:00Z' },
                { field: 'metadata.created_at', op: 'before', value: '2024-03-10T12:00:00' }
            ];
            for (const condition of rejected) {
                expect(
                    () => requestFor(StructuredSearchRequest, { conditions: [condition] }),
                    JSON.stringify(condition)
                ).to.throw(/Validation failed/);
            }

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'birth_date', op: 'equals', value: '2024-02-29' }]
            })).to.not.throw();
            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.updated_at', op: 'equals', value: '2024-03-10T15:04:05.123Z' }]
            })).to.not.throw();
        });

        it('expands YYYY-MM-DD bounds to full-day boundaries on metadata timestamp fields', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            const equalsDay = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'equals', value: '2024-03-10' }]
            }).compile();
            expect(clausesFor(equalsDay.selector, 'metadata.created_at')[0]).to.deep.equal({
                $gte: '2024-03-10',
                $lt: '2024-03-11'
            });

            const yearEnd = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.updated_at', op: 'equals', value: '2024-12-31' }]
            }).compile();
            expect(clausesFor(yearEnd.selector, 'metadata.updated_at')[0]).to.deep.equal({
                $gte: '2024-12-31',
                $lt: '2025-01-01'
            });

            const beforeDay = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'before', value: '2024-03-10' }]
            }).compile();
            expect(clausesFor(beforeDay.selector, 'metadata.created_at')[0]).to.deep.equal({
                $lt: '2024-03-10'
            });

            const afterDay = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'after', value: '2024-03-10' }]
            }).compile();
            expect(clausesFor(afterDay.selector, 'metadata.created_at')[0]).to.deep.equal({
                $gte: '2024-03-11'
            });

            const betweenDays = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'between', value: ['2024-03-01', '2024-03-10'] }]
            }).compile();
            expect(clausesFor(betweenDays.selector, 'metadata.created_at')[0]).to.deep.equal({
                $gte: '2024-03-01',
                $lt: '2024-03-11'
            });

            const betweenMixed = requestFor(StructuredSearchRequest, {
                conditions: [{
                    field: 'metadata.created_at',
                    op: 'between',
                    value: ['2024-03-01', '2024-03-10T15:04:05Z']
                }]
            }).compile();
            expect(clausesFor(betweenMixed.selector, 'metadata.created_at')[0]).to.deep.equal({
                $gte: '2024-03-01',
                $lte: '2024-03-10T15:04:05Z'
            });

            const exactTs = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'metadata.created_at', op: 'equals', value: '2024-03-10T15:04:05Z' }]
            }).compile();
            expect(clausesFor(exactTs.selector, 'metadata.created_at')[0]).to.equal('2024-03-10T15:04:05Z');
        });
    });

    describe('enums, emptiness, and record types', () => {
        it('normalizes bus color labels to codes and compiles is arrays as $in', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const fromLabel = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is', value: 'Alpha Green' }]
            }).compile();
            const fromCode = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is', value: 'Alpha4' }]
            }).compile();
            expect(clausesFor(fromLabel.selector, 'flight.bus')).to.deep.equal([{ $eq: 'Alpha4' }]);
            expect(clausesFor(fromCode.selector, 'flight.bus')).to.deep.equal([{ $eq: 'Alpha4' }]);

            const many = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is', value: ['Alpha Green', 'Bravo1'] }]
            }).compile();
            expect(clausesFor(many.selector, 'flight.bus')).to.deep.equal([
                { $in: ['Alpha4', 'Bravo1'] }
            ]);

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is', value: 'Purple' }]
            })).to.throw(/Validation failed/);

            expect(() => requestFor(StructuredSearchRequest, {
                types: ['Veteran'],
                conditions: [{ field: 'medical.level', op: 'is', value: 'A' }]
            })).to.throw(/Validation failed/);

            const guardianLevel = requestFor(StructuredSearchRequest, {
                types: ['Guardian'],
                conditions: [{ field: 'medical.level', op: 'is', value: 'A' }]
            }).compile();
            expect(clausesFor(guardianLevel.selector, 'medical.level')).to.deep.equal([{ $eq: 'A' }]);

            // A value has to be valid for every selected type. A and 1 do not overlap.
            expect(() => requestFor(StructuredSearchRequest, {
                types: ['Veteran', 'Guardian'],
                conditions: [{ field: 'medical.level', op: 'is', value: 'A' }]
            })).to.throw(/Validation failed/);

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [{
                    field: 'flight.status',
                    op: 'is',
                    value: Array.from({ length: 21 }, () => 'Active')
                }]
            })).to.throw(/Validation failed/);
        });

        it('wraps is_not and is_not_empty in $not, and treats None as empty only on sentinel fields', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            // $ne/$nin skip documents that do not have the field. $not around the
            // positive comparison still matches those documents.
            const isNot = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.status', op: 'is_not', value: 'Active' }]
            }).compile();
            expect(clausesFor(isNot.selector, 'flight.status')).to.deep.equal([
                { $not: { $eq: 'Active' } }
            ]);
            expect(JSON.stringify(isNot.selector)).to.not.include('"$ne"');

            const isNotMany = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.status', op: 'is_not', value: ['Active', 'Flown'] }]
            }).compile();
            expect(clausesFor(isNotMany.selector, 'flight.status')).to.deep.equal([
                { $not: { $in: ['Active', 'Flown'] } }
            ]);
            expect(JSON.stringify(isNotMany.selector)).to.not.include('"$nin"');

            const busEmpty = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is_empty' }]
            }).compile();
            const busJson = JSON.stringify(busEmpty.selector);
            expect(busJson).to.include('"$exists"');
            expect(busJson).to.include('null');
            expect(busJson).to.include('""');
            expect(busJson).to.include('"None"');

            const cityEmpty = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'address.city', op: 'is_empty' }]
            }).compile();
            const cityJson = JSON.stringify(cityEmpty.selector);
            expect(cityJson).to.include('"$exists"');
            expect(cityJson).to.include('null');
            expect(cityJson).to.include('""');
            expect(cityJson).to.not.include('None');

            for (const field of [
                'flight.id',
                'apparel.jacket_size',
                'shirt.size',
                'medical.food_restriction',
                'accommodations.room_type'
            ]) {
                const compiled = requestFor(StructuredSearchRequest, {
                    conditions: [{ field, op: 'is_empty' }]
                }).compile();
                expect(JSON.stringify(compiled.selector), field).to.include('"None"');
            }

            const limitationsEmpty = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'medical.limitations', op: 'is_empty' }]
            }).compile();
            expect(JSON.stringify(limitationsEmpty.selector)).to.not.include('None');

            const notEmpty = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'flight.bus', op: 'is_not_empty' }]
            }).compile();
            const notEmptyJson = JSON.stringify(notEmpty.selector);
            expect(notEmptyJson).to.include('"$not"');
            expect(notEmptyJson).to.include('"None"');
            expect(notEmptyJson).to.not.include('"$ne"');

            const unpaired = requestFor(StructuredSearchRequest, {
                types: ['Guardian'],
                conditions: [{ field: 'veteran.pairings.id', op: 'is_empty' }]
            }).compile();
            expect(JSON.stringify(unpaired.selector)).to.include('"$size":0');
            expect(clausesFor(unpaired.selector, 'veteran.pairings').some((clause) => (
                clause && clause.$size === 0
            ))).to.equal(true);

            const paired = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'veteran.pairings.id', op: 'equals', value: 'vet-1' }]
            }).compile();
            const pairClauses = clausesFor(paired.selector, 'veteran.pairings');
            expect(pairClauses).to.have.length(1);
            expect(pairClauses[0].$elemMatch.id).to.deep.equal({ $regex: '^(?i)vet-1$' });
            expect(typeClause(paired.selector)).to.deep.equal(['Guardian']);
        });

        it('defaults to both record types, narrows a one-type field, and always selects type', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            const both = requestFor(StructuredSearchRequest, {}).compile();
            expect(typeClause(both.selector)).to.deep.equal(['Veteran', 'Guardian']);

            const city = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'address.city', op: 'equals', value: 'Town' }]
            }).compile();
            expect(typeClause(city.selector)).to.deep.equal(['Veteran', 'Guardian']);

            const veterans = requestFor(StructuredSearchRequest, {
                conditions: [{ field: 'vet_type', op: 'is', value: 'WWII' }]
            }).compile();
            expect(typeClause(veterans.selector)).to.deep.equal(['Veteran']);
            expect(clausesFor(veterans.selector, 'vet_type')).to.deep.equal([{ $eq: 'WWII' }]);

            const guardians = requestFor(StructuredSearchRequest, {
                types: ['Guardian']
            }).compile();
            expect(typeClause(guardians.selector)).to.deep.equal(['Guardian']);

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [
                    { field: 'vet_type', op: 'is', value: 'WWII' },
                    { field: 'crew.crew_position', op: 'is', value: 'Medical Team' }
                ]
            })).to.throw(/Validation failed/);

            expect(() => requestFor(StructuredSearchRequest, {
                types: ['Flight']
            })).to.throw(/Validation failed/);
            expect(() => requestFor(StructuredSearchRequest, {
                types: []
            })).to.throw(/Validation failed/);
        });

        it('handles veteran.pairings is_empty and is_not_empty as array complements including missing and null', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const fieldNames = await loadFieldNames();

            for (const field of ['veteran.pairings.id', 'veteran.pairings.name']) {
                const empty = requestFor(StructuredSearchRequest, {
                    types: ['Guardian'],
                    conditions: [{ field, op: 'is_empty' }]
                }).compile();
                expect(empty.selector, `${field} is_empty`).to.deep.equal({
                    $and: [
                        { type: 'Guardian' },
                        {
                            $or: [
                                { 'veteran.pairings': { $exists: false } },
                                { 'veteran.pairings': null },
                                { 'veteran.pairings': { $size: 0 } }
                            ]
                        }
                    ]
                });
                assertSelectorKeys(empty.selector, [...fieldNames, 'veteran.pairings']);

                const notEmpty = requestFor(StructuredSearchRequest, {
                    types: ['Guardian'],
                    conditions: [{ field, op: 'is_not_empty' }]
                }).compile();
                expect(notEmpty.selector, `${field} is_not_empty`).to.deep.equal({
                    $and: [
                        { type: 'Guardian' },
                        {
                            $not: {
                                $or: [
                                    { 'veteran.pairings': { $exists: false } },
                                    { 'veteran.pairings': null },
                                    { 'veteran.pairings': { $size: 0 } }
                                ]
                            }
                        }
                    ]
                });
                assertSelectorKeys(notEmpty.selector, [...fieldNames, 'veteran.pairings']);
            }
        });

        it('treats None as empty on all None-defaulting apparel and training sentinel fields', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            for (const field of [
                'apparel.shirt_size',
                'apparel.delivery',
                'apparel.item',
                'flight.training'
            ]) {
                const empty = requestFor(StructuredSearchRequest, {
                    conditions: [{ field, op: 'is_empty' }]
                }).compile();
                expect(JSON.stringify(empty.selector), `${field} is_empty`).to.include('"None"');

                const notEmpty = requestFor(StructuredSearchRequest, {
                    conditions: [{ field, op: 'is_not_empty' }]
                }).compile();
                expect(JSON.stringify(notEmpty.selector), `${field} is_not_empty`).to.include('"$not"');
                expect(JSON.stringify(notEmpty.selector), `${field} is_not_empty`).to.include('"None"');
            }
        });

        it('validates narrowed record types regardless of condition order and reports narrowed types on conflict', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            const orderA = requestFor(StructuredSearchRequest, {
                conditions: [
                    { field: 'medical.level', op: 'is', value: 'A' },
                    { field: 'crew.crew_position', op: 'is', value: 'Medical Team' }
                ]
            }).compile();
            const orderB = requestFor(StructuredSearchRequest, {
                conditions: [
                    { field: 'crew.crew_position', op: 'is', value: 'Medical Team' },
                    { field: 'medical.level', op: 'is', value: 'A' }
                ]
            }).compile();
            expect(typeClause(orderA.selector)).to.deep.equal(['Guardian']);
            expect(typeClause(orderB.selector)).to.deep.equal(['Guardian']);
            expect(clausesFor(orderA.selector, 'medical.level')).to.deep.equal([{ $eq: 'A' }]);
            expect(clausesFor(orderA.selector, 'crew.crew_position')).to.deep.equal([{ $eq: 'Medical Team' }]);

            const statusThenCrew = requestFor(StructuredSearchRequest, {
                conditions: [
                    { field: 'flight.status', op: 'is', value: 'Copied' },
                    { field: 'crew.crew_position', op: 'is', value: 'Medical Team' }
                ]
            }).compile();
            expect(typeClause(statusThenCrew.selector)).to.deep.equal(['Guardian']);

            expect(() => requestFor(StructuredSearchRequest, {
                conditions: [
                    { field: 'vet_type', op: 'is', value: 'WWII' },
                    { field: 'crew.crew_position', op: 'is', value: 'Medical Team' }
                ]
            })).to.throw(/field crew\.crew_position is not available for Veteran$/);

            const deduped = requestFor(StructuredSearchRequest, {
                types: ['Veteran', 'Veteran']
            }).compile();
            expect(deduped.selector).to.deep.equal({ type: 'Veteran' });
        });
    });

    describe('free-text box', () => {
        function orGroups(selector) {
            const groups = [];
            visit(selector, (node) => {
                if (Array.isArray(node.$or)) {
                    groups.push(node.$or);
                }
            });
            return groups;
        }

        function phonePatterns(selector) {
            const patterns = [];
            for (const field of PHONE_FIELDS) {
                patterns.push(...clausesFor(selector, field)
                    .map((clause) => clause && clause.$regex)
                    .filter(Boolean));
            }
            return patterns;
        }

        it('ANDs tokens, tolerates last-name punctuation, and matches phone digits anywhere', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const compiled = requestFor(StructuredSearchRequest, {
                text: 'obrien 262-555-0100'
            }).compile();
            expect(orGroups(compiled.selector)).to.have.length(2);

            const lastNames = clausesFor(compiled.selector, 'name.last')
                .map((clause) => clause && clause.$regex)
                .filter(Boolean);
            const lastName = lastNames.find((pattern) => compileMangoRegex(pattern).test("O'Brien"));
            expect(lastName, 'punctuation-tolerant last name').to.be.a('string');
            expect(lastName).to.include("['. -]");
            const lastRegex = compileMangoRegex(lastName);
            expect(lastName).to.match(/^\(\?i\)o\['. -]\*b\['. -]\*r\['. -]\*i\['. -]\*e\['. -]\*n/i);
            expect(lastName.endsWith('$')).to.equal(false);
            expect(lastRegex.test("O'Brien")).to.equal(true);
            expect(lastRegex.test('O. Brien')).to.equal(true);
            expect(lastRegex.test('O Brien')).to.equal(true);
            expect(lastRegex.test('Obrien')).to.equal(true);
            expect(lastRegex.test("O'Brien-Smith")).to.equal(true);
            expect(lastRegex.test('Brien')).to.equal(false);
            expect(lastRegex.test("X'Brien")).to.equal(false);

            const firstNames = clausesFor(compiled.selector, 'name.first')
                .map((clause) => clause && clause.$regex)
                .filter((pattern) => pattern && compileMangoRegex(pattern).test('Obrien'));
            expect(firstNames.length, 'first-name prefix').to.be.at.least(1);
            const first = firstNames[0];
            expect(compileMangoRegex(first).test('Obrien')).to.equal(true);
            expect(first.startsWith('^(?i)')).to.equal(true);
            const nickname = clausesFor(compiled.selector, 'name.nickname')
                .map((clause) => clause && clause.$regex)
                .find((pattern) => pattern && compileMangoRegex(pattern).test('Obrien'));
            expect(nickname, 'nickname prefix').to.be.a('string');
            expect(nickname.startsWith('^(?i)')).to.equal(true);

            const emails = clausesFor(compiled.selector, 'address.email')
                .map((clause) => clause && clause.$regex)
                .filter((pattern) => pattern && pattern.toLowerCase().includes('obrien'));
            expect(emails.length, 'email contains').to.be.at.least(1);
            const email = emails[0];
            expect(compileMangoRegex(email).test('pat.obrien@example.test')).to.equal(true);
            expect(email.startsWith('^')).to.equal(false);

            const phones = phonePatterns(compiled.selector);
            expect(phones).to.have.length(3);
            const phoneSource = phones[0].replace(/^\(\?[ims]+\)/, '');
            const phoneRegex = compileMangoRegex(phones[0]);
            expect(phoneSource).to.equal(
                '2[^0-9]*6[^0-9]*2[^0-9]*5[^0-9]*5[^0-9]*5[^0-9]*0[^0-9]*1[^0-9]*0[^0-9]*0'
            );
            expect(phoneRegex.test('262-555-0100')).to.equal(true);
            expect(phoneRegex.test('(262) 555 0100')).to.equal(true);
            expect(phoneRegex.test('111-555-0100')).to.equal(false);
            for (const field of PHONE_FIELDS) {
                expect(regexFor(compiled.selector, field).replace(/^\(\?[ims]+\)/, '')).to.equal(phoneSource);
            }
        });

        it('adds phone patterns only for a token with 3 to 15 digits', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const letters = requestFor(StructuredSearchRequest, { text: 'ab' }).compile();
            expect(JSON.stringify(letters.selector)).to.not.include('phone_');

            const twoDigits = requestFor(StructuredSearchRequest, { text: '12' }).compile();
            expect(phonePatterns(twoDigits.selector)).to.deep.equal([]);

            const sixteen = requestFor(StructuredSearchRequest, {
                text: '1'.repeat(16)
            }).compile();
            expect(phonePatterns(sixteen.selector)).to.deep.equal([]);

            const three = requestFor(StructuredSearchRequest, { text: '262' }).compile();
            expect(phonePatterns(three.selector)).to.have.length(3);
            expect(compileMangoRegex(phonePatterns(three.selector)[0]).test('x262y')).to.equal(true);

            const fifteen = requestFor(StructuredSearchRequest, {
                text: '1'.repeat(15)
            }).compile();
            expect(phonePatterns(fifteen.selector)).to.have.length(3);
        });

        it('rejects more than 4 tokens, more than 200 characters, and control characters', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            expect(() => requestFor(StructuredSearchRequest, {
                text: 'one two three four'
            })).to.not.throw();
            expect(() => requestFor(StructuredSearchRequest, {
                text: 'one two three four five'
            })).to.throw(/Validation failed/);
            expect(() => requestFor(StructuredSearchRequest, {
                text: 'a'.repeat(200)
            })).to.not.throw();
            expect(() => requestFor(StructuredSearchRequest, {
                text: 'a'.repeat(201)
            })).to.throw(/Validation failed/);
            expect(() => requestFor(StructuredSearchRequest, {
                text: 'bad\u0001text'
            })).to.throw(/Validation failed/);
        });

        it('strips last-name punctuation from search tokens, avoids overlapping quantifiers, and matches non-ASCII letters', async () => {
            const { StructuredSearchRequest } = await loadCompiler();

            const withApostrophe = requestFor(StructuredSearchRequest, { text: "O'Brien" }).compile();
            const plain = requestFor(StructuredSearchRequest, { text: 'obrien' }).compile();
            expect(regexFor(withApostrophe.selector, 'name.last')).to.equal(
                regexFor(plain.selector, 'name.last')
            );
            const pattern = compileMangoRegex(regexFor(withApostrophe.selector, 'name.last'));
            expect(pattern.test('Obrien')).to.equal(true);
            expect(pattern.test("O'Brien")).to.equal(true);
            expect(pattern.test('O Brien')).to.equal(true);

            const repeatedPunct = requestFor(StructuredSearchRequest, {
                text: `a${'-'.repeat(30)}`
            }).compile();
            expect(regexFor(repeatedPunct.selector, 'name.last')).to.equal('(?i)a');

            const unicodeOnly = requestFor(StructuredSearchRequest, { text: 'É' }).compile();
            expect(regexFor(unicodeOnly.selector, 'name.last')).to.equal('(?i)é');
            expect(regexFor(unicodeOnly.selector, 'name.first')).to.equal('^(?i)É');
            expect(regexFor(unicodeOnly.selector, 'name.nickname')).to.equal('^(?i)É');
            expect(regexFor(unicodeOnly.selector, 'address.email')).to.equal('(?is)É');
        });
    });

    describe('bounds and QueryRequest', () => {
        it('defaults limit to 25, clamps it to 1..100, and rejects too many conditions or unknown keys', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            expect(requestFor(StructuredSearchRequest, {}).compile().limit).to.equal(25);
            expect(requestFor(StructuredSearchRequest, { limit: 50 }).compile().limit).to.equal(50);
            expect(requestFor(StructuredSearchRequest, { limit: 1 }).compile().limit).to.equal(1);
            expect(requestFor(StructuredSearchRequest, { limit: 100 }).compile().limit).to.equal(100);
            expect(requestFor(StructuredSearchRequest, { limit: 500 }).compile().limit).to.equal(100);
            expect(requestFor(StructuredSearchRequest, { limit: 0 }).compile().limit).to.equal(1);
            expect(requestFor(StructuredSearchRequest, { limit: -4 }).compile().limit).to.equal(1);

            const conditions = Array.from({ length: 25 }, () => ({
                field: 'address.city',
                op: 'equals',
                value: 'Town'
            }));
            expect(() => requestFor(StructuredSearchRequest, { conditions })).to.not.throw();
            expect(() => requestFor(StructuredSearchRequest, {
                conditions: conditions.concat([{ field: 'address.city', op: 'equals', value: 'Town' }])
            })).to.throw(/Validation failed/);

            for (const extra of [
                { skip: 10 },
                { update: true },
                { sort: [{ 'name.last': 'asc' }] },
                { selector: { type: 'Veteran' } }
            ]) {
                expect(
                    () => requestFor(StructuredSearchRequest, extra),
                    JSON.stringify(extra)
                ).to.throw(/Validation failed/);
            }

            const bookmark = 'g'.repeat(2000);
            const paged = requestFor(StructuredSearchRequest, { bookmark }).compile();
            expect(paged.bookmark).to.equal(bookmark);
            expect(() => requestFor(StructuredSearchRequest, {
                bookmark: 'g'.repeat(2001)
            })).to.throw(/Validation failed/);
            expect(() => requestFor(StructuredSearchRequest, {
                bookmark: 15
            })).to.throw(/Validation failed/);
        });

        it('keeps QueryRequest update false unless the caller passes update true', () => {
            const baseline = new QueryRequest({ selector: { type: 'Veteran' } });
            expect(baseline.toRequestBody().update).to.equal(false);
            expect(baseline.toRequestBody({ update: false }).update).to.equal(false);
            expect(baseline.toRequestBody({}).update).to.equal(false);
            expect(baseline.toRequestBody({ update: true }).update).to.equal(true);
            expect(new QueryRequest({ selector: { type: 'Veteran' } }).toRequestBody().update).to.equal(false);
        });

        it('sends the compiled selector through QueryRequest with update true', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const fieldNames = await loadFieldNames();
            const request = requestFor(StructuredSearchRequest, {
                text: 'sample',
                conditions: [{ field: 'address.city', op: 'equals', value: 'Town' }],
                limit: 40,
                bookmark: 'g1AAA'
            });
            const compiled = request.compile();
            const body = request.toRequestBody();

            expect(body.update).to.equal(true);
            expect(body.limit).to.equal(40);
            expect(body.bookmark).to.equal('g1AAA');
            expect(body.selector).to.deep.equal(compiled.selector);
            expect(body.fields).to.be.an('array').that.includes('_id');
            expect(body.fields.every((field) => !String(field).includes('history'))).to.equal(true);
            expect(body).to.not.have.property('skip');
            expect(body).to.not.have.property('sort');
            expect(compiled.catalogVersion).to.match(/^[0-9a-f]{64}$/);
            assertSelectorKeys(body.selector, fieldNames);

            const { update, ...queryFields } = body;
            expect(update).to.equal(true);
            const roundTrip = new QueryRequest(queryFields).toRequestBody({ update: true });
            expect(roundTrip.update).to.equal(true);
            expect(roundTrip.selector).to.deep.equal(body.selector);
            expect(roundTrip.fields).to.deep.equal(body.fields);
            expect(roundTrip.limit).to.equal(body.limit);
            expect(roundTrip.bookmark).to.equal(body.bookmark);
            expect(typeClause(roundTrip.selector)).to.deep.equal(['Veteran', 'Guardian']);
        });

        it('projects only the 15 row fields needed for shaping and normalizes non-integer limits', async () => {
            const { StructuredSearchRequest } = await loadCompiler();
            const expectedFields = [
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
            ];

            const compiled = requestFor(StructuredSearchRequest, {}).compile();
            expect(compiled.fields).to.deep.equal(expectedFields);
            expect(compiled.fields).to.not.include('medical.limitations');
            expect(compiled.fields).to.not.include('veteran.pairings.id');
            expect(compiled.fields).to.not.include('veteran.pairings.name');

            expect(requestFor(StructuredSearchRequest, { limit: 1.5 }).compile().limit).to.equal(1);
            expect(requestFor(StructuredSearchRequest, { limit: 25.9 }).compile().limit).to.equal(25);
            expect(requestFor(StructuredSearchRequest, { limit: '' }).compile().limit).to.equal(25);
            expect(requestFor(StructuredSearchRequest, { limit: true }).compile().limit).to.equal(25);
            expect(requestFor(StructuredSearchRequest, { limit: [] }).compile().limit).to.equal(25);
            expect(requestFor(StructuredSearchRequest, { limit: Number.POSITIVE_INFINITY }).compile().limit).to.equal(25);
        });
    });
});
