/**
 * Map contracts for the four additive possible-match views (issue #173).
 *
 *   couchdb/design/basic/views/match_by_last_name/map.js
 *   couchdb/design/basic/views/match_by_phone/map.js
 *   couchdb/design/hf-app-review/views/match_by_last_name/map.js
 *   couchdb/design/hf-app-review/views/match_by_phone/map.js
 *
 * Keys are strings, not the one-element arrays used by all_by_name.
 * Last-name keys are lowercased with the same punctuation strip as
 * all_by_name: apostrophes, periods, and spaces. Hyphens stay.
 * Phone keys are digits only. A phone is emitted when the raw value is
 * longer than 4 characters and contains at least one digit. An 11-digit
 * key that starts with 1 drops that leading 1. A 10-digit key is
 * unchanged, including one that already starts with 1. Every other
 * length is unchanged. The basic phone view emits day, evening, and
 * mobile, including when an earlier phone is present. The review views
 * read Last-Name, Primary-Phone, and Mobile-Phone and emit only for
 * app_status New or Hold. A missing app_status is treated as New,
 * matching ReviewApplication.
 */
import { expect } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const BASIC_LAST = 'couchdb/design/basic/views/match_by_last_name/map.js';
const BASIC_PHONE = 'couchdb/design/basic/views/match_by_phone/map.js';
const REVIEW_LAST = 'couchdb/design/hf-app-review/views/match_by_last_name/map.js';
const REVIEW_PHONE = 'couchdb/design/hf-app-review/views/match_by_phone/map.js';

function readMap(relativePath) {
    const file = join(repoRoot, relativePath);
    expect(existsSync(file), `missing ${relativePath}`).to.equal(true);
    return readFileSync(file, 'utf8');
}

function emitRows(mapSource, docs) {
    const rows = [];
    let currentId = null;
    const context = createContext({
        emit(key, value) {
            rows.push({ id: currentId, key, value });
        }
    });
    const mapFn = runInContext(`(${mapSource})`, context, { filename: 'map.js' });

    for (const doc of docs) {
        currentId = doc._id;
        try {
            mapFn(doc);
        } catch (error) {
            throw new Error(`map failed for ${doc._id}: ${error.message}`);
        }
    }
    return rows;
}

function nestedFunctionDepths(source) {
    const depths = [];
    const declaration = /function(?:\s+\w+)?\s*\(/g;
    let match;
    let skippedOuter = false;
    while ((match = declaration.exec(source))) {
        if (!skippedOuter) {
            skippedOuter = true;
            continue;
        }
        let depth = 0;
        for (let index = 0; index < match.index; index += 1) {
            if (source[index] === '{') {
                depth += 1;
            } else if (source[index] === '}') {
                depth -= 1;
            }
        }
        depths.push(depth);
    }
    return depths;
}

function keysById(rows) {
    const byId = new Map();
    for (const row of rows) {
        const keys = byId.get(row.id) || [];
        keys.push(row.key);
        byId.set(row.id, keys);
    }
    return byId;
}

function reviewDoc(id, fields = {}) {
    return {
        _id: id,
        type: 'VeteranApp',
        app_status: 'New',
        'First-Name': 'Robert',
        'Last-Name': "O'Brien",
        'Primary-Phone': '(608) 555-0100',
        'Mobile-Phone': '608.555.0101',
        'Emergency-Contact-Phone': '608-555-7777',
        ...fields
    };
}

describe('possible match view maps', () => {
    describe('basic match_by_last_name', () => {
        it('emits a lowercased last name with all_by_name punctuation stripping', () => {
            const rows = emitRows(readMap(BASIC_LAST), [
                { _id: 'v1', type: 'Veteran', name: { first: 'A', last: "O'Brien" } },
                { _id: 'v2', type: 'Guardian', name: { first: 'B', last: 'SMITH' } },
                { _id: 'v3', type: 'Veteran', name: { first: 'C', last: 'Van Der Berg' } },
                { _id: 'v4', type: 'Veteran', name: { first: 'D', last: 'Smith-Jones' } },
                { _id: 'v5', type: 'Veteran', name: { first: 'E', last: 'A. B.' } },
                { _id: 'v6', type: 'Veteran', name: { first: 'F', last: '.' } },
                { _id: 'v7', type: 'Veteran', name: { first: 'G', last: '   ' } },
                { _id: 'v8', type: 'Veteran', name: { first: 'H' } },
                { _id: 'v9', type: 'Veteran' },
                { _id: 'v10', type: 'VeteranApp', 'Last-Name': 'Public' }
            ]);
            const byId = keysById(rows);

            expect(byId.get('v1')).to.deep.equal(['obrien']);
            expect(byId.get('v2')).to.deep.equal(['smith']);
            expect(byId.get('v3')).to.deep.equal(['vanderberg']);
            expect(byId.get('v4')).to.deep.equal(['smith-jones']);
            expect(byId.get('v5')).to.deep.equal(['ab']);
            expect(byId.has('v6')).to.equal(false);
            expect(byId.has('v7')).to.equal(false);
            expect(byId.has('v8')).to.equal(false);
            expect(byId.has('v9')).to.equal(false);
            expect(byId.has('v10')).to.equal(false);
            for (const row of rows) {
                expect(row.key, row.id).to.be.a('string');
            }
        });

        it('indexes only Veteran and Guardian documents and skips a non-string last name', () => {
            const docs = [
                { _id: 'vet', type: 'Veteran', name: { last: 'Smith' } },
                { _id: 'guardian', type: 'Guardian', name: { last: 'Lee' } },
                { _id: 'flight', type: 'Flight', name: { last: 'Smith' } },
                { _id: 'app', type: 'VeteranApp', name: { last: 'Public' } },
                { _id: 'blank-type', name: { last: 'Smith' } },
                { _id: 'number-last', type: 'Veteran', name: { last: 53022 } },
                { _id: 'object-last', type: 'Guardian', name: { last: { value: 'Lee' } } },
                { _id: 'padded', type: 'Veteran', name: { last: '\tO\'Brien\u00A0' } }
            ];
            const rows = emitRows(readMap(BASIC_LAST), docs);
            const byId = keysById(rows);

            expect(byId.get('vet')).to.deep.equal(['smith']);
            expect(byId.get('guardian')).to.deep.equal(['lee']);
            expect(byId.get('padded')).to.deep.equal(['obrien']);
            expect(byId.has('flight')).to.equal(false);
            expect(byId.has('app')).to.equal(false);
            expect(byId.has('blank-type')).to.equal(false);
            expect(byId.has('number-last')).to.equal(false);
            expect(byId.has('object-last')).to.equal(false);
        });
    });

    describe('basic match_by_phone', () => {
        it('emits digits for day, evening, and mobile instead of stopping at the first', () => {
            const rows = emitRows(readMap(BASIC_PHONE), [
                {
                    _id: 'p1',
                    type: 'Veteran',
                    name: { first: 'Ann', last: 'Lee' },
                    address: {
                        phone_day: '(608) 555-0100',
                        phone_eve: '608.555.0101',
                        phone_mbl: '6085550102'
                    }
                },
                {
                    _id: 'p2',
                    type: 'Guardian',
                    name: { first: 'Bob', last: 'Lee' },
                    address: {
                        phone_day: '608-555-0100',
                        phone_mbl: '6085550199'
                    }
                },
                {
                    _id: 'p3',
                    type: 'Veteran',
                    address: {
                        phone_day: '(608) 555-0100',
                        phone_mbl: '608-555-0100'
                    }
                },
                {
                    _id: 'p4',
                    type: 'Veteran',
                    address: { phone_day: '  6085550188  ' }
                },
                { _id: 'p5', type: 'Veteran', address: { phone_day: '1234', phone_eve: 'abcde' } },
                { _id: 'p6', type: 'Veteran', address: { phone_day: '12345' } },
                { _id: 'p7', type: 'Veteran', address: { phone_eve: '12-34' } },
                {
                    _id: 'p8',
                    type: 'Veteran',
                    emerg_contact: { address: { phone: '608-555-7777' } }
                },
                { _id: 'p9', type: 'Veteran', name: { last: 'Lee' } }
            ]);
            const byId = keysById(rows);

            expect(byId.get('p1')).to.deep.equal(['6085550100', '6085550101', '6085550102']);
            expect(byId.get('p2')).to.deep.equal(['6085550100', '6085550199']);
            expect(byId.get('p3')).to.deep.equal(['6085550100', '6085550100']);
            expect(byId.get('p4')).to.deep.equal(['6085550188']);
            expect(byId.has('p5')).to.equal(false);
            expect(byId.get('p6')).to.deep.equal(['12345']);
            expect(byId.get('p7')).to.deep.equal(['1234']);
            expect(byId.has('p8')).to.equal(false);
            expect(byId.has('p9')).to.equal(false);
        });

        it('folds one leading 1 from an 11-digit phone and leaves other lengths unchanged', () => {
            const rows = emitRows(readMap(BASIC_PHONE), [
                {
                    _id: 'fold-day',
                    type: 'Veteran',
                    address: { phone_day: '1-414-555-1234' }
                },
                {
                    _id: 'fold-eve',
                    type: 'Guardian',
                    address: { phone_eve: '14145551234' }
                },
                {
                    _id: 'fold-mbl',
                    type: 'Veteran',
                    address: { phone_mbl: '+1 (414) 555-1234' }
                },
                {
                    _id: 'ten-leading-1',
                    type: 'Veteran',
                    address: { phone_day: '155-555-0100' }
                },
                {
                    _id: 'eleven-other',
                    type: 'Veteran',
                    address: { phone_day: '2-414-555-1234' }
                },
                {
                    _id: 'twelve-leading-1',
                    type: 'Veteran',
                    address: { phone_day: '114145551234' }
                },
                {
                    _id: 'seven',
                    type: 'Veteran',
                    address: { phone_mbl: '555-1234' }
                }
            ]);
            const byId = keysById(rows);

            expect(byId.get('fold-day')).to.deep.equal(['4145551234']);
            expect(byId.get('fold-eve')).to.deep.equal(['4145551234']);
            expect(byId.get('fold-mbl')).to.deep.equal(['4145551234']);
            expect(byId.get('ten-leading-1')).to.deep.equal(['1555550100']);
            expect(byId.get('eleven-other')).to.deep.equal(['24145551234']);
            expect(byId.get('twelve-leading-1')).to.deep.equal(['114145551234']);
            expect(byId.get('seven')).to.deep.equal(['5551234']);
        });

        it('indexes a numeric phone and a phone padded with tab or non-breaking space', () => {
            const rows = emitRows(readMap(BASIC_PHONE), [
                { _id: 'numeric', type: 'Veteran', address: { phone_day: 6085550100 } },
                { _id: 'padded', type: 'Guardian', address: { phone_mbl: '\t608-555-0101\u00A0' } },
                { _id: 'short-number', type: 'Veteran', address: { phone_day: 1234 } },
                { _id: 'flight', type: 'Flight', address: { phone_day: '608-555-0199' } }
            ]);
            const byId = keysById(rows);

            expect(byId.get('numeric')).to.deep.equal(['6085550100']);
            expect(byId.get('padded')).to.deep.equal(['6085550101']);
            expect(byId.has('short-number')).to.equal(false);
            expect(byId.has('flight')).to.equal(false);
        });

        it('declares helper functions directly in the map, not inside a block', () => {
            const depths = nestedFunctionDepths(readMap(BASIC_PHONE));
            expect(depths.every((depth) => depth === 1), depths.join(',')).to.equal(true);
        });
    });

    describe('hf-app-review match_by_last_name', () => {
        it('emits the stripped last name only for New and Hold applications', () => {
            const rows = emitRows(readMap(REVIEW_LAST), [
                reviewDoc('new-app'),
                reviewDoc('hold-app', { app_status: 'Hold', type: 'GuardianApp', 'Last-Name': 'SMITH' }),
                reviewDoc('missing-status', { app_status: undefined, 'Last-Name': 'Van Der Berg' }),
                reviewDoc('accepted', { app_status: 'Accepted' }),
                reviewDoc('rejected', { app_status: 'Rejected' }),
                reviewDoc('trash', { app_status: 'Trash' }),
                reviewDoc('lower-status', { app_status: 'new' }),
                reviewDoc('hyphen', { 'Last-Name': 'Smith-Jones' }),
                reviewDoc('blank', { 'Last-Name': '.' }),
                reviewDoc('legacy-only', { 'Last-Name': undefined, name: { last: 'Public' } })
            ]);
            const byId = keysById(rows);

            expect(byId.get('new-app')).to.deep.equal(['obrien']);
            expect(byId.get('hold-app')).to.deep.equal(['smith']);
            expect(byId.get('missing-status')).to.deep.equal(['vanderberg']);
            expect(byId.get('hyphen')).to.deep.equal(['smith-jones']);
            expect(byId.has('accepted')).to.equal(false);
            expect(byId.has('rejected')).to.equal(false);
            expect(byId.has('trash')).to.equal(false);
            expect(byId.has('lower-status')).to.equal(false);
            expect(byId.has('blank')).to.equal(false);
            expect(byId.has('legacy-only')).to.equal(false);
        });

        it('does not throw when Last-Name is not a string and trims outer whitespace', () => {
            const rows = emitRows(readMap(REVIEW_LAST), [
                reviewDoc('padded', { 'Last-Name': '\tO\'Brien\u00A0' }),
                reviewDoc('number', { 'Last-Name': 53022 }),
                reviewDoc('object', { 'Last-Name': { value: 'Lee' } })
            ]);
            const byId = keysById(rows);

            expect(byId.get('padded')).to.deep.equal(['obrien']);
            expect(byId.has('number')).to.equal(false);
            expect(byId.has('object')).to.equal(false);
        });

        it('treats a missing status as New only when disposition is missing or Edited', () => {
            const rows = emitRows(readMap(REVIEW_LAST), [
                reviewDoc('edited-new', { disposition: 'Edited', 'Last-Name': 'Smith' }),
                reviewDoc('edited-missing', {
                    disposition: 'Edited',
                    app_status: undefined,
                    'Last-Name': 'Lee'
                }),
                reviewDoc('edited-hold', {
                    disposition: 'Edited',
                    app_status: 'Hold',
                    'Last-Name': 'Ng'
                }),
                reviewDoc('edited-accepted', { disposition: 'Edited', app_status: 'Accepted' }),
                reviewDoc('other', { disposition: 'Imported', 'Last-Name': 'Smith' }),
                reviewDoc('null-disposition', { disposition: null, 'Last-Name': 'Smith' }),
                reviewDoc('blank-disposition', { disposition: '', 'Last-Name': 'Smith' })
            ]);
            const byId = keysById(rows);

            expect(byId.get('edited-new')).to.deep.equal(['smith']);
            expect(byId.get('edited-missing')).to.deep.equal(['lee']);
            expect(byId.get('edited-hold')).to.deep.equal(['ng']);
            expect(byId.has('edited-accepted')).to.equal(false);
            expect(byId.has('other')).to.equal(false);
            expect(byId.has('null-disposition')).to.equal(false);
            expect(byId.has('blank-disposition')).to.equal(false);
        });
    });

    describe('hf-app-review match_by_phone', () => {
        it('emits digits for every primary and mobile phone on New and Hold applications', () => {
            const rows = emitRows(readMap(REVIEW_PHONE), [
                reviewDoc('new-app'),
                reviewDoc('hold-app', {
                    app_status: 'Hold',
                    type: 'GuardianApp',
                    'Primary-Phone': '608-555-0100',
                    'Mobile-Phone': '6085550199'
                }),
                reviewDoc('same-number', {
                    'Primary-Phone': '(608) 555-0100',
                    'Mobile-Phone': '608-555-0100'
                }),
                reviewDoc('missing-status', { app_status: undefined }),
                reviewDoc('accepted', { app_status: 'Accepted' }),
                reviewDoc('rejected', { app_status: 'Rejected' }),
                reviewDoc('trash', { app_status: 'Trash' }),
                reviewDoc('short', { 'Primary-Phone': '1234', 'Mobile-Phone': 'abcde' }),
                reviewDoc('five', { 'Primary-Phone': '12345', 'Mobile-Phone': '' }),
                reviewDoc('emergency-only', {
                    'Primary-Phone': '',
                    'Mobile-Phone': '',
                    'Emergency-Contact-Phone': '608-555-7777'
                })
            ]);
            const byId = keysById(rows);

            expect(byId.get('new-app')).to.deep.equal(['6085550100', '6085550101']);
            expect(byId.get('hold-app')).to.deep.equal(['6085550100', '6085550199']);
            expect(byId.get('same-number')).to.deep.equal(['6085550100', '6085550100']);
            expect(byId.get('missing-status')).to.deep.equal(['6085550100', '6085550101']);
            expect(byId.has('accepted')).to.equal(false);
            expect(byId.has('rejected')).to.equal(false);
            expect(byId.has('trash')).to.equal(false);
            expect(byId.has('short')).to.equal(false);
            expect(byId.get('five')).to.deep.equal(['12345']);
            expect(byId.has('emergency-only')).to.equal(false);
            for (const row of rows) {
                expect(row.key, row.id).to.be.a('string');
                expect(row.key, row.id).to.match(/^\d+$/);
            }
        });

        it('folds one leading 1 from an 11-digit phone and leaves other lengths unchanged', () => {
            const rows = emitRows(readMap(REVIEW_PHONE), [
                reviewDoc('fold-primary', { 'Primary-Phone': '1-414-555-1234', 'Mobile-Phone': '' }),
                reviewDoc('fold-mobile', {
                    app_status: 'Hold',
                    type: 'GuardianApp',
                    'Primary-Phone': '',
                    'Mobile-Phone': '+1 (414) 555-9999'
                }),
                reviewDoc('fold-both', {
                    'Primary-Phone': '1-414-555-1234',
                    'Mobile-Phone': '414-555-1234'
                }),
                reviewDoc('ten-leading-1', { 'Primary-Phone': '155-555-0100', 'Mobile-Phone': '' }),
                reviewDoc('eleven-other', { 'Primary-Phone': '2-414-555-1234', 'Mobile-Phone': '' }),
                reviewDoc('twelve-leading-1', { 'Primary-Phone': '114145551234', 'Mobile-Phone': '' }),
                reviewDoc('seven', { 'Primary-Phone': '555-1234', 'Mobile-Phone': '' })
            ]);
            const byId = keysById(rows);

            expect(byId.get('fold-primary')).to.deep.equal(['4145551234']);
            expect(byId.get('fold-mobile')).to.deep.equal(['4145559999']);
            expect(byId.get('fold-both')).to.deep.equal(['4145551234', '4145551234']);
            expect(byId.get('ten-leading-1')).to.deep.equal(['1555550100']);
            expect(byId.get('eleven-other')).to.deep.equal(['24145551234']);
            expect(byId.get('twelve-leading-1')).to.deep.equal(['114145551234']);
            expect(byId.get('seven')).to.deep.equal(['5551234']);
        });

        it('indexes a numeric phone and a phone padded with tab or non-breaking space', () => {
            const rows = emitRows(readMap(REVIEW_PHONE), [
                reviewDoc('numeric', { 'Primary-Phone': 6085550100, 'Mobile-Phone': '' }),
                reviewDoc('padded', { 'Primary-Phone': '\t608-555-0101\u00A0', 'Mobile-Phone': '' }),
                reviewDoc('short-number', { 'Primary-Phone': 1234, 'Mobile-Phone': '' })
            ]);
            const byId = keysById(rows);

            expect(byId.get('numeric')).to.deep.equal(['6085550100']);
            expect(byId.get('padded')).to.deep.equal(['6085550101']);
            expect(byId.has('short-number')).to.equal(false);
        });

        it('treats a missing status as New only when disposition is missing or Edited', () => {
            const rows = emitRows(readMap(REVIEW_PHONE), [
                reviewDoc('edited-missing', {
                    disposition: 'Edited',
                    app_status: undefined,
                    'Primary-Phone': '608-555-0100',
                    'Mobile-Phone': ''
                }),
                reviewDoc('other', {
                    disposition: 'Imported',
                    'Primary-Phone': '608-555-0199',
                    'Mobile-Phone': ''
                })
            ]);
            const byId = keysById(rows);

            expect(byId.get('edited-missing')).to.deep.equal(['6085550100']);
            expect(byId.has('other')).to.equal(false);
        });

        it('declares helper functions directly in the map, not inside a block', () => {
            const depths = nestedFunctionDepths(readMap(REVIEW_PHONE));
            expect(depths.every((depth) => depth === 1), depths.join(',')).to.equal(true);
        });
    });
});
