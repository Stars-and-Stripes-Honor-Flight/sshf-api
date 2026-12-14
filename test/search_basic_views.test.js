/**
 * New _design/basic views for GET /search (issues #205 and #70).
 *
 * The four existing search views stay byte-for-byte unchanged. all_by_phone_number2
 * stays in this deploy and is removed in a later cleanup. These tests fail
 * until the four new view files exist. No production code is added here.
 *
 * test/design-doc-guard.test.js still lists the current 20 basic views and
 * will reject the new directories as extra views until implementation adds
 * their names. This phase leaves that guard unchanged.
 *
 * Name views, each with reduce.js containing exactly _count:
 * - all_by_type_and_name key [type, normalizedLast]
 *   Same emit guard and value as all_by_name.
 * - all_by_status_type_and_name key [flight.status or "", type, normalizedLast]
 *   Same emit guard and value as all_by_status_and_name.
 * - all_by_flight_type_and_name key [flight.id or "", type, normalizedLast]
 *   Same emit guard and value as all_by_flight_and_name.
 * normalizedLast is normalizeLastName: apostrophes, periods, and all
 * whitespace removed, then lowercase. Hyphens stay. That is wider than the
 * twin maps, which only strip apostrophes, periods, and spaces and keep
 * case. The doc set and the value stay the twin's. The key does not.
 *
 * Phone view all_by_scope_and_phone has no reduce. It emits only Veteran
 * and Guardian docs. For each distinct normalized phone on
 * address.phone_day, phone_eve, and phone_mbl it emits eight keys when the
 * normalized number has at least 4 digits, or four prefix keys otherwise:
 *   [scopeKind, scopeStatus, scopeFlight, type, mode, digits]
 * scopeKind and slots:
 *   all             "", ""
 *   status          flight.status or "", ""
 *   flight          "", flight.id or ""
 *   status+flight   flight.status or "", flight.id or ""
 * mode "prefix" stores the full normalized digits. mode "last4" stores the
 * last 4 and is omitted when the normalized number is shorter than 4.
 * Normalization matches match_by_phone: raw value must be a string longer
 * than 4 characters, digits only, drop one leading 1 only when that leaves
 * 10 digits. Non-strings are skipped. There is no trim before the length
 * check. Identical digits within one doc are emitted once, keeping day,
 * then evening, then mobile.
 *
 * Ambiguity, pinned: "skip empty/<=4 chars as today" follows
 * all_by_phone_number2's raw length check, not match_by_phone's
 * stringify-and-trim. A numeric phone is not indexed.
 *
 * The phone value copies the existing search value and sets phone and
 * matched_phone to the raw string that was kept. matched_phone_type is
 * "day", "evening", or "mobile". Pairing, city, flight, and status use the
 * same expressions as all_by_phone_number2. Fixtures always include
 * name.first, name.last, address.city, and address.state. A missing name
 * or city is not given a separate rule.
 *
 * The status+flight scope is the pinned way to query status and flight
 * together without a post-filter. The written design named three scopes.
 */
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { normalizeLastName } from '../models/paged_response.js';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import {
    NAME_VIEWS,
    PHONE_VIEW,
    expectedPhoneEmits,
    phonesToIndex
} from './search_paging_contract.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const designRoot = join(repoRoot, 'couchdb', 'design', 'basic');

const UNCHANGED = {
    'couchdb/design/basic/views/all_by_name/map.js':
        '5a528d0cfc822c28cef6749a704b7aad564ad4dfe357ba7ecc07966da0374551',
    'couchdb/design/basic/views/all_by_status_and_name/map.js':
        '3b072936fd69eb6190fee96b368a662ea6aef330f42fd124c8b7b4c6e67299ce',
    'couchdb/design/basic/views/all_by_flight_and_name/map.js':
        'c173824560d5f9d4fafac1e1deabd02744b90490b5632cafc594513bd1bb5fec',
    'couchdb/design/basic/views/all_by_phone_number2/map.js':
        'a5136572236a142ca3fac29746ee5d3e04eecdf9ddcb7853c0fe085ef4fec6dd'
};

const NAME_VIEW_FILES = [
    {
        name: NAME_VIEWS.allCount,
        twin: 'couchdb/design/basic/views/all_by_name/map.js',
        key(doc) {
            return [doc.type, normalizeLastName(doc.name.last)];
        }
    },
    {
        name: NAME_VIEWS.statusCount,
        twin: 'couchdb/design/basic/views/all_by_status_and_name/map.js',
        key(doc) {
            return [(doc.flight && doc.flight.status) || '', doc.type, normalizeLastName(doc.name.last)];
        }
    },
    {
        name: NAME_VIEWS.flightCount,
        twin: 'couchdb/design/basic/views/all_by_flight_and_name/map.js',
        key(doc) {
            return [(doc.flight && doc.flight.id) || '', doc.type, normalizeLastName(doc.name.last)];
        }
    }
];

function mapPath(viewName) {
    return join(designRoot, 'views', viewName, 'map.js');
}

function reducePath(viewName) {
    return join(designRoot, 'views', viewName, 'reduce.js');
}

function readMap(relativeOrAbsolute) {
    const file = relativeOrAbsolute.startsWith('couchdb/')
        ? join(repoRoot, relativeOrAbsolute)
        : relativeOrAbsolute;
    expect(existsSync(file), `missing ${file}`).to.equal(true);
    return readFileSync(file, 'utf8');
}

function emitRows(mapSource, docs) {
    const rows = [];
    const thrown = [];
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
            thrown.push({ id: doc._id, name: error.name });
        }
    }
    return { rows, thrown };
}

function byId(rows) {
    return Object.fromEntries(rows.map((row) => [row.id, row]));
}

function sortedIds(rows) {
    return rows.map((row) => row.id).sort();
}

function person(id, overrides = {}) {
    return {
        _id: id,
        type: 'Veteran',
        name: { first: 'Rex', last: 'Sampleton' },
        address: {
            phone_day: '608-555-0100',
            city: 'Faketown',
            state: 'WI'
        },
        app_date: '2024-01-15',
        flight: { id: 'SSHF-Nov2024', status: 'Active' },
        guardian: { name: 'Guin Sample', id: 'g1' },
        ...overrides
    };
}

function nameDocs() {
    return [
        person('vet-active'),
        person('guardian-punct', {
            type: 'Guardian',
            name: { first: 'Guin', last: "O'Sample Ton" },
            veteran: { pairings: [{ name: 'Rex Sampleton', id: 'vet-active' }] }
        }),
        person('upper', { name: { first: 'Uma', last: 'SAMPLETON' } }),
        person('hyphen', { name: { first: 'Hy', last: 'Sample-Ton' } }),
        person('tab', { name: { first: 'Tab', last: 'Tab\tSample' } }),
        person('spaces-only', { name: { first: 'Dot', last: '   ' } }),
        person('no-flight', { flight: undefined }),
        person('other-type', { type: 'Other', guardian: undefined }),
        person('no-last', { name: { first: 'No', last: '' } }),
        person('missing-last', { name: { first: 'No' } })
    ];
}

function pairingFor(doc) {
    if (doc.type === 'Veteran') {
        return {
            pairing: (doc.guardian && doc.guardian.name) || 'None',
            pairingId: (doc.guardian && doc.guardian.id) || ''
        };
    }
    if (doc.type === 'Guardian' && doc.veteran && doc.veteran.pairings && doc.veteran.pairings.length > 0) {
        return {
            pairing: doc.veteran.pairings[0].name || 'None',
            pairingId: doc.veteran.pairings[0].id || ''
        };
    }
    return { pairing: 'None', pairingId: '' };
}

function expectedPhoneValue(doc, phone) {
    const pairing = pairingFor(doc);
    const flight = doc.flight || {};
    return {
        type: doc.type,
        name: `${doc.name.first} ${doc.name.last}`,
        phone: phone.raw,
        city: `${doc.address.city}, ${doc.address.state}`,
        appdate: doc.app_date,
        flight: flight.id || '-',
        status: flight.status || '-',
        pairing: pairing.pairing,
        pairingId: pairing.pairingId,
        matched_phone: phone.raw,
        matched_phone_type: phone.type
    };
}

function emitSignature(rows) {
    return rows
        .map((row) => JSON.stringify({
            id: row.id,
            key: row.key,
            matched_phone: row.value && row.value.matched_phone,
            matched_phone_type: row.value && row.value.matched_phone_type
        }))
        .sort();
}

function expectedSignature(doc) {
    return emitSignature(expectedPhoneEmits(doc).map((entry) => ({
        id: doc._id,
        key: entry.key,
        value: {
            matched_phone: entry.phone.raw,
            matched_phone_type: entry.phone.type
        }
    })));
}

describe('search basic views', () => {
    describe('unchanged views', () => {
        it('keeps the four existing search maps byte-for-byte unchanged', () => {
            for (const [relative, expected] of Object.entries(UNCHANGED)) {
                const text = readFileSync(join(repoRoot, relative), 'utf8').replace(/\r\n/g, '\n');
                const actual = createHash('sha256').update(text).digest('hex');
                expect(actual, relative).to.equal(expected);
            }
        });

        it('does not add reduce.js to the four existing search views', () => {
            for (const viewName of [
                'all_by_name',
                'all_by_status_and_name',
                'all_by_flight_and_name',
                'all_by_phone_number2'
            ]) {
                expect(existsSync(reducePath(viewName)), viewName).to.equal(false);
            }
        });
    });

    describe('name count views', () => {
        for (const spec of NAME_VIEW_FILES) {
            it(`${spec.name} emits the twin doc set and value with a lowercased type key`, () => {
                const docs = nameDocs();
                const oldRun = emitRows(readMap(spec.twin), docs);
                const newRun = emitRows(readMap(mapPath(spec.name)), docs);

                expect(newRun.thrown, `${spec.name} throws`).to.deep.equal([]);
                expect(sortedIds(newRun.rows)).to.deep.equal(sortedIds(oldRun.rows));
                expect(newRun.rows).to.have.lengthOf(oldRun.rows.length);

                const oldById = byId(oldRun.rows);
                const newById = byId(newRun.rows);
                for (const doc of docs) {
                    if (!oldById[doc._id]) {
                        expect(newById[doc._id], doc._id).to.equal(undefined);
                        continue;
                    }
                    expect(newById[doc._id].value, doc._id).to.deep.equal(oldById[doc._id].value);
                    expect(newById[doc._id].key, doc._id).to.deep.equal(spec.key(doc));
                    expect(newById[doc._id].value, doc._id).to.not.have.property('matched_phone');
                }
            });
        }

        it('lowercases a tabbed last name without dropping the doc', () => {
            const doc = person('tab', { name: { first: 'Tab', last: 'Tab\tSample' } });
            const rows = emitRows(
                readMap(mapPath(NAME_VIEWS.allCount)),
                [doc]
            ).rows;

            expect(rows).to.have.lengthOf(1);
            expect(rows[0].key).to.deep.equal(['Veteran', 'tabsample']);
            expect(rows[0].value.name).to.equal('Tab Tab\tSample');
        });

        it('stores _count on the three name views and not on the phone view', () => {
            for (const spec of NAME_VIEW_FILES) {
                const file = reducePath(spec.name);
                expect(existsSync(file), spec.name).to.equal(true);
                const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
                expect(text, spec.name).to.equal('_count');
            }
            expect(existsSync(reducePath(PHONE_VIEW)), PHONE_VIEW).to.equal(false);

            const doc = buildDesignDoc(designRoot);
            for (const spec of NAME_VIEW_FILES) {
                expect(doc.views[spec.name].reduce, spec.name).to.equal('_count');
                expect(doc.views[spec.name].map.length, spec.name).to.be.greaterThan(0);
            }
            expect(Object.keys(doc.views[PHONE_VIEW]).sort()).to.deep.equal(['map']);
            for (const viewName of Object.keys(UNCHANGED).map((relative) => relative.split('/').slice(-2, -1)[0])) {
                expect(Object.keys(doc.views[viewName]).sort(), viewName).to.deep.equal(['map']);
            }
        });
    });

    describe('all_by_scope_and_phone', () => {
        function emitPhone(docs) {
            return emitRows(readMap(mapPath(PHONE_VIEW)), docs);
        }

        it('emits every distinct phone under all four scopes and both match modes', () => {
            const doc = person('multi', {
                address: {
                    phone_day: '(608) 555-0100',
                    phone_eve: '608.555.0100',
                    phone_mbl: '608-555-0102',
                    city: 'Faketown',
                    state: 'WI'
                }
            });
            const run = emitPhone([doc]);

            expect(run.thrown).to.deep.equal([]);
            expect(phonesToIndex(doc).map((phone) => phone.type)).to.deep.equal(['day', 'mobile']);
            expect(emitSignature(run.rows)).to.deep.equal(expectedSignature(doc));
            expect(run.rows).to.have.lengthOf(16);

            const dayPrefix = run.rows.find((row) => (
                row.key[0] === 'status+flight'
                && row.key[4] === 'prefix'
                && row.key[5] === '6085550100'
            ));
            expect(dayPrefix.key).to.deep.equal([
                'status+flight', 'Active', 'SSHF-Nov2024', 'Veteran', 'prefix', '6085550100'
            ]);
            expect(dayPrefix.value).to.deep.equal(expectedPhoneValue(doc, phonesToIndex(doc)[0]));
        });

        it('indexes a mobile-only number and a leading-1 number', () => {
            const mobile = person('mobile-only', {
                type: 'Guardian',
                name: { first: 'Guin', last: 'Sample' },
                address: {
                    phone_mbl: '(608) 555-0199',
                    city: 'Faketown',
                    state: 'WI'
                },
                veteran: { pairings: [{ name: 'Rex Sampleton', id: 'vet-active' }] },
                guardian: undefined
            });
            const folded = person('folded', {
                address: {
                    phone_day: '1-414-555-1234',
                    city: 'Faketown',
                    state: 'WI'
                }
            });
            const run = emitPhone([mobile, folded]);

            expect(run.thrown).to.deep.equal([]);
            expect(phonesToIndex(mobile).map((phone) => phone.type)).to.deep.equal(['mobile']);
            expect(phonesToIndex(folded)[0].digits).to.equal('4145551234');
            expect(emitSignature(run.rows.filter((row) => row.id === 'mobile-only')))
                .to.deep.equal(expectedSignature(mobile));
            expect(emitSignature(run.rows.filter((row) => row.id === 'folded')))
                .to.deep.equal(expectedSignature(folded));
            const mobileRow = run.rows.find((row) => row.id === 'mobile-only' && row.key[4] === 'prefix');
            expect(mobileRow.value).to.deep.equal(expectedPhoneValue(mobile, phonesToIndex(mobile)[0]));
            expect(run.rows.some((row) => row.id === 'folded' && row.key[5] === '14145551234')).to.equal(false);
        });

        it('folds only an 11-digit leading 1 and keeps last4 for short stored numbers', () => {
            const docs = [
                person('ten-leading-1', { address: { phone_day: '155-555-0100', city: 'Faketown', state: 'WI' } }),
                person('eleven-other', { address: { phone_day: '2-414-555-1234', city: 'Faketown', state: 'WI' } }),
                person('twelve', { address: { phone_day: '114145551234', city: 'Faketown', state: 'WI' } }),
                person('ones', { address: { phone_day: '11111111111', city: 'Faketown', state: 'WI' } }),
                person('seven', { address: { phone_mbl: '555-1234', city: 'Faketown', state: 'WI' } }),
                person('five', { address: { phone_day: '12345', city: 'Faketown', state: 'WI' } }),
                person('formatted-four', { address: { phone_eve: '12-34', city: 'Faketown', state: 'WI' } })
            ];
            const run = emitPhone(docs);

            expect(run.thrown).to.deep.equal([]);
            for (const doc of docs) {
                expect(emitSignature(run.rows.filter((row) => row.id === doc._id)), doc._id)
                    .to.deep.equal(expectedSignature(doc));
            }

            const five = run.rows.filter((row) => row.id === 'five');
            expect(five.some((row) => row.key[4] === 'prefix' && row.key[5] === '12345')).to.equal(true);
            expect(five.some((row) => row.key[4] === 'last4' && row.key[5] === '2345')).to.equal(true);
            const four = run.rows.filter((row) => row.id === 'formatted-four');
            expect(four.some((row) => row.key[4] === 'last4' && row.key[5] === '1234')).to.equal(true);
        });

        it('skips empty, short, non-string, and non-person phones', () => {
            const docs = [
                person('short', { address: { phone_day: '1234', phone_eve: 'abcde', city: 'Faketown', state: 'WI' } }),
                person('numeric', { address: { phone_day: 6085550100, city: 'Faketown', state: 'WI' } }),
                person('blank', { address: { city: 'Faketown', state: 'WI' } }),
                person('no-address', { address: undefined }),
                person('flight-doc', { type: 'Flight' }),
                person('app-doc', { type: 'VeteranApp' }),
                person('day-short-mobile-ok', {
                    address: {
                        phone_day: '1234',
                        phone_mbl: '608-555-0102',
                        city: 'Faketown',
                        state: 'WI'
                    }
                })
            ];
            const run = emitPhone(docs);
            const ids = new Set(run.rows.map((row) => row.id));

            expect(run.thrown).to.deep.equal([]);
            expect(ids.has('short')).to.equal(false);
            expect(ids.has('numeric')).to.equal(false);
            expect(ids.has('blank')).to.equal(false);
            expect(ids.has('no-address')).to.equal(false);
            expect(ids.has('flight-doc')).to.equal(false);
            expect(ids.has('app-doc')).to.equal(false);
            expect(ids.has('day-short-mobile-ok')).to.equal(true);
            expect(run.rows.filter((row) => row.id === 'day-short-mobile-ok')
                .every((row) => row.value.matched_phone_type === 'mobile')).to.equal(true);
        });

        it('emits a missing flight as empty scope slots', () => {
            const doc = person('no-flight', {
                flight: undefined,
                address: {
                    phone_day: '608-555-0100',
                    city: 'Faketown',
                    state: 'WI'
                }
            });
            const run = emitPhone([doc]);
            const keys = run.rows.map((row) => row.key);

            expect(keys).to.deep.include(['all', '', '', 'Veteran', 'prefix', '6085550100']);
            expect(keys).to.deep.include(['status', '', '', 'Veteran', 'prefix', '6085550100']);
            expect(keys).to.deep.include(['flight', '', '', 'Veteran', 'prefix', '6085550100']);
            expect(keys).to.deep.include(['status+flight', '', '', 'Veteran', 'prefix', '6085550100']);
            expect(run.rows[0].value.flight).to.equal('-');
            expect(run.rows[0].value.status).to.equal('-');
        });
    });
});
