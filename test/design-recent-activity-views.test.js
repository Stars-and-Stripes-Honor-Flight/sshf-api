/**
 * admin_recent_* map contract for issue #207.
 *
 * These tests fail until each of the five _design/basic maps adds
 * last: doc.name.last to the emitted value. Keys stay the same. Every
 * existing value field stays the same. No reduce.js is added. The
 * name.last guard, the empty-history guard, and the "by:" split stay
 * as they are. Fixtures are fictional.
 *
 * "by:" split, unchanged: lastIndexOf("by:"), and only when that index
 * is greater than 1. recby is the text after "by:" plus one character
 * (the space in "by: Name"). change is the text before "by:" minus the
 * character immediately in front of it. No "by:", or "by:" at the start,
 * leaves both recby and change empty. Only the last history entry is emitted.
 * Pairing reads guardian.history for a Veteran and veteran.history for
 * a Guardian.
 */
import { expect } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import { ACTIVITY_VIEWS } from './recent_activity_paging_contract.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const designRoot = join(repoRoot, 'couchdb', 'design', 'basic');
const VIEW_NAMES = Object.values(ACTIVITY_VIEWS);

function mapPath(viewName) {
    return join(designRoot, 'views', viewName, 'map.js');
}

function reducePath(viewName) {
    return join(designRoot, 'views', viewName, 'reduce.js');
}

function readMap(viewName) {
    const file = mapPath(viewName);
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

function rowsFor(rows, id) {
    return rows.filter((entry) => entry.id === id);
}

function basePerson(id, overrides = {}) {
    return {
        _id: id,
        type: 'Veteran',
        name: { first: 'Rae', last: 'Sampleton' },
        address: { city: 'Faketown', state: 'WI' },
        app_date: '2024-03-15',
        metadata: {
            created_at: '2024-03-15T12:00:00Z',
            created_by: 'Quinn Editor',
            updated_at: '2026-06-01T15:04:05Z',
            updated_by: 'Pat Clerk'
        },
        ...overrides
    };
}

function valueFrom(doc, recdate, recby, change) {
    return {
        type: doc.type,
        name: `${doc.name.first} ${doc.name.last}`,
        city: `${doc.address.city}, ${doc.address.state}`,
        appdate: doc.app_date,
        recdate,
        recby,
        change,
        last: doc.name.last
    };
}

function splitBy(change) {
    const byLoc = String(change).lastIndexOf('by:');
    if (byLoc > 1) {
        return {
            recby: change.substr(byLoc + 4),
            change: change.substring(0, byLoc - 1)
        };
    }
    return { recby: '', change: '' };
}

function expectOne(rows, thrown, doc, key, recby, change) {
    expect(thrown, doc._id).to.deep.equal([]);
    const found = rowsFor(rows, doc._id);
    expect(found, doc._id).to.have.lengthOf(1);
    expect(found[0].key).to.equal(key);
    expect(found[0].value).to.deep.equal(valueFrom(doc, key, recby, change));
}

function expectNone(rows, thrown, id) {
    expect(thrown.find((entry) => entry.id === id), id).to.equal(undefined);
    expect(rowsFor(rows, id), id).to.deep.equal([]);
}

describe('admin_recent activity views', () => {
    it('does not add a reduce for the five recent-activity views', () => {
        const doc = buildDesignDoc(designRoot);
        for (const name of VIEW_NAMES) {
            expect(existsSync(reducePath(name)), name).to.equal(false);
            expect(Object.keys(doc.views[name]), name).to.deep.equal(['map']);
        }
    });

    describe('admin_recent_changes', () => {
        it('emits the updated_at key and the same value plus raw last', () => {
            const sample = basePerson('sample');
            const obrien = basePerson('obrien', {
                name: { first: 'Lou', last: "O'Brien" },
                address: { city: 'Faketown', state: 'WI' },
                metadata: {
                    created_at: '2024-01-01T00:00:00Z',
                    created_by: 'Quinn Editor',
                    updated_at: '2026-07-04T01:02:03Z',
                    updated_by: 'Quinn Editor'
                }
            });
            const saint = basePerson('saint', {
                name: { first: 'Lou', last: 'St. John' },
                metadata: {
                    created_at: '2024-01-01T00:00:00Z',
                    created_by: 'Quinn Editor',
                    updated_at: '2026-08-01T00:00:00Z',
                    updated_by: 'Ada North'
                }
            });
            const docs = [
                sample,
                obrien,
                saint,
                basePerson('no-last', { name: { first: 'Lou' } }),
                basePerson('empty-last', { name: { first: 'Lou', last: '' } }),
                { _id: 'no-name', type: 'Guardian' }
            ];
            const { rows, thrown } = emitRows(readMap(ACTIVITY_VIEWS.modified), docs);

            expectOne(rows, thrown, sample, '2026-06-01T15:04:05Z', 'Pat Clerk', '');
            expectOne(rows, thrown, obrien, '2026-07-04T01:02:03Z', 'Quinn Editor', '');
            expect(rowsFor(rows, 'obrien')[0].value.last).to.equal("O'Brien");
            expect(rowsFor(rows, 'obrien')[0].value.name).to.equal("Lou O'Brien");
            expectOne(rows, thrown, saint, '2026-08-01T00:00:00Z', 'Ada North', '');
            expect(rowsFor(rows, 'saint')[0].value.last).to.equal('St. John');
            expectNone(rows, thrown, 'no-last');
            expectNone(rows, thrown, 'empty-last');
            expectNone(rows, thrown, 'no-name');
            expect(rows).to.have.lengthOf(3);
        });
    });

    describe('admin_recent_additions', () => {
        it('emits the created_at key and the same value plus raw last', () => {
            const sample = basePerson('sample', { type: 'Guardian' });
            const docs = [
                sample,
                basePerson('no-last', { name: { first: 'Rae' } }),
                { _id: 'no-name', type: 'Veteran', metadata: { created_at: '2024-03-15T12:00:00Z' } }
            ];
            const { rows, thrown } = emitRows(readMap(ACTIVITY_VIEWS.added), docs);

            expectOne(rows, thrown, sample, '2024-03-15T12:00:00Z', 'Quinn Editor', '');
            expect(rowsFor(rows, 'sample')[0].value.type).to.equal('Guardian');
            expect(rowsFor(rows, 'sample')[0].value.recdate).to.equal('2024-03-15T12:00:00Z');
            expectNone(rows, thrown, 'no-last');
            expectNone(rows, thrown, 'no-name');
            expect(rows).to.have.lengthOf(1);
        });
    });

    describe('admin_recent_call_changes', () => {
        it('emits the last call history id, the by: split, and raw last', () => {
            const attributed = 'changed assigned caller from: none to: desk by: Quinn Editor';
            const older = 'older note by: Pat Clerk';
            const sample = basePerson('sample', {
                call: {
                    history: [
                        { id: '2026-01-01T00:00:00Z', change: older },
                        { id: '2026-06-02T08:09:10Z', change: attributed }
                    ]
                }
            });
            const plain = basePerson('plain', {
                call: {
                    history: [
                        { id: '2026-02-02T02:02:02Z', change: 'note without attribution' }
                    ]
                }
            });
            const leading = basePerson('leading', {
                name: { first: 'Bea', last: 'Stone' },
                call: {
                    history: [
                        { id: '2026-03-03T03:03:03Z', change: 'by: Quinn Editor' }
                    ]
                }
            });
            const docs = [
                sample,
                plain,
                leading,
                basePerson('empty-history', { call: { history: [] } }),
                basePerson('no-call', {})
            ];
            const { rows, thrown } = emitRows(readMap(ACTIVITY_VIEWS.call), docs);
            const split = splitBy(attributed);

            expect(split).to.deep.equal({
                recby: 'Quinn Editor',
                change: 'changed assigned caller from: none to: desk'
            });
            expectOne(rows, thrown, sample, '2026-06-02T08:09:10Z', split.recby, split.change);
            expect(rowsFor(rows, 'sample')[0].value).to.deep.equal({
                type: 'Veteran',
                name: 'Rae Sampleton',
                city: 'Faketown, WI',
                appdate: '2024-03-15',
                recdate: '2026-06-02T08:09:10Z',
                recby: 'Quinn Editor',
                change: 'changed assigned caller from: none to: desk',
                last: 'Sampleton'
            });
            expectOne(rows, thrown, plain, '2026-02-02T02:02:02Z', '', '');
            expectOne(rows, thrown, leading, '2026-03-03T03:03:03Z', '', '');
            expect(rowsFor(rows, 'leading')[0].value.last).to.equal('Stone');
            expectNone(rows, thrown, 'empty-history');
            expectNone(rows, thrown, 'no-call');
        });
    });

    describe('admin_recent_flight_changes', () => {
        it('emits the last flight history id, the by: split, and raw last', () => {
            const attributed = 'changed bus from: Alpha1 to: Bravo1 by: Quinn Editor';
            const sample = basePerson('sample', {
                flight: {
                    history: [
                        { id: '2025-01-01T00:00:00Z', change: 'earlier by: Pat Clerk' },
                        { id: '2026-09-09T09:09:09Z', change: attributed }
                    ]
                }
            });
            const multiple = basePerson('multiple', {
                name: { first: 'Nia', last: 'Booker' },
                flight: {
                    history: [
                        { id: '2026-04-04T04:04:04Z', change: 'set by: Pat Clerk by: Quinn Editor' }
                    ]
                }
            });
            const docs = [
                sample,
                multiple,
                basePerson('no-flight', { flight: { history: [] } })
            ];
            const { rows, thrown } = emitRows(readMap(ACTIVITY_VIEWS.flight), docs);
            const split = splitBy(attributed);
            const lastBy = splitBy('set by: Pat Clerk by: Quinn Editor');

            expect(split).to.deep.equal({
                recby: 'Quinn Editor',
                change: 'changed bus from: Alpha1 to: Bravo1'
            });
            expect(lastBy).to.deep.equal({
                recby: 'Quinn Editor',
                change: 'set by: Pat Clerk'
            });
            expectOne(rows, thrown, sample, '2026-09-09T09:09:09Z', split.recby, split.change);
            expectOne(rows, thrown, multiple, '2026-04-04T04:04:04Z', lastBy.recby, lastBy.change);
            expect(rowsFor(rows, 'multiple')[0].value.last).to.equal('Booker');
            expectNone(rows, thrown, 'no-flight');
        });
    });

    describe('admin_recent_pairing_changes', () => {
        it('emits the last pairing history id for the paired side, plus raw last', () => {
            const veteranChange = 'paired to: guardian by: Quinn Editor';
            const guardianChange = 'paired to: veteran by: Pat Clerk';
            const veteran = basePerson('veteran', {
                type: 'Veteran',
                guardian: {
                    history: [
                        { id: '2026-05-05T05:05:05Z', change: 'older by: Ada North' },
                        { id: '2026-10-10T10:10:10Z', change: veteranChange }
                    ]
                },
                veteran: {
                    history: [
                        { id: '2020-01-01T00:00:00Z', change: 'wrong side by: Quinn Editor' }
                    ]
                }
            });
            const guardian = basePerson('guardian', {
                type: 'Guardian',
                name: { first: 'Lou', last: "O'Brien" },
                veteran: {
                    history: [
                        { id: '2026-11-11T11:11:11Z', change: guardianChange }
                    ]
                }
            });
            const docs = [
                veteran,
                guardian,
                basePerson('veteran-empty', {
                    type: 'Veteran',
                    guardian: { history: [] }
                }),
                basePerson('other-type', {
                    type: 'Flight',
                    guardian: {
                        history: [
                            { id: '2026-01-01T00:00:00Z', change: 'paired to: nobody by: Quinn Editor' }
                        ]
                    }
                })
            ];
            const { rows, thrown } = emitRows(readMap(ACTIVITY_VIEWS.pairing), docs);
            const veteranSplit = splitBy(veteranChange);
            const guardianSplit = splitBy(guardianChange);

            expect(veteranSplit).to.deep.equal({
                recby: 'Quinn Editor',
                change: 'paired to: guardian'
            });
            expect(guardianSplit).to.deep.equal({
                recby: 'Pat Clerk',
                change: 'paired to: veteran'
            });
            expectOne(
                rows,
                thrown,
                veteran,
                '2026-10-10T10:10:10Z',
                veteranSplit.recby,
                veteranSplit.change
            );
            expectOne(
                rows,
                thrown,
                guardian,
                '2026-11-11T11:11:11Z',
                guardianSplit.recby,
                guardianSplit.change
            );
            expect(rowsFor(rows, 'guardian')[0].value.last).to.equal("O'Brien");
            expect(rowsFor(rows, 'guardian')[0].value.name).to.equal("Lou O'Brien");
            expectNone(rows, thrown, 'veteran-empty');
            expectNone(rows, thrown, 'other-type');
        });
    });
});
