/**
 * _design/basic flight_seat_counts view contract for issue #242.
 *
 * These tests fail until couchdb/design/basic/views/flight_seat_counts/map.js
 * and reduce.js exist.
 *
 * Pinned contract:
 * - Key: [doc.flight.id, category], value: null, reduce: "_count".
 * - Categories:
 *   - "veterans": doc.type === "Veteran"
 *   - "crew": doc.type === "Guardian" with non-array object doc.crew and
 *     non-empty string doc.crew.crew_position
 *   - "guardians": all other doc.type === "Guardian"
 * - Skips unassigned docs (missing flight, missing/empty/"None"/non-string
 *   flight.id) and non-person docs.
 * - Includes nofly people and all statuses (Active, Flown, etc.), and emits
 *   multi-paired guardians once.
 */
import { expect } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { buildDesignDoc } from '../scripts/design/build.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const designRoot = join(repoRoot, 'couchdb', 'design', 'basic');
const VIEW_NAME = 'flight_seat_counts';

function mapPath(viewName = VIEW_NAME) {
    return join(designRoot, 'views', viewName, 'map.js');
}

function reducePath(viewName = VIEW_NAME) {
    return join(designRoot, 'views', viewName, 'reduce.js');
}

function runMap(docs) {
    const file = mapPath();
    expect(existsSync(file), `missing ${file}`).to.equal(true);
    const source = readFileSync(file, 'utf8');
    const rows = [];
    const thrown = [];
    let currentId = null;
    const context = createContext({
        emit(key, value) {
            rows.push({ id: currentId, key, value });
        }
    });
    const mapFn = runInContext(`(${source})`, context, { filename: 'map.js' });
    for (const doc of docs) {
        currentId = doc._id;
        try {
            mapFn(doc);
        } catch (error) {
            thrown.push({ id: doc._id, name: error.name, message: error.message });
        }
    }
    return { rows, thrown };
}

describe('flight_seat_counts view', () => {
    it('stores non-empty map.js and _count reduce.js', () => {
        expect(existsSync(mapPath()), `missing ${mapPath()}`).to.equal(true);
        expect(readFileSync(mapPath(), 'utf8').trim()).to.not.equal('');
        expect(existsSync(reducePath()), `missing ${reducePath()}`).to.equal(true);
        expect(readFileSync(reducePath(), 'utf8').trim()).to.equal('_count');
    });

    it('is included in buildDesignDoc(_design/basic) with _count reduce', () => {
        const doc = buildDesignDoc(designRoot);
        expect(doc.views).to.have.property(VIEW_NAME);
        expect(doc.views[VIEW_NAME].map).to.be.a('string').and.not.empty;
        expect(doc.views[VIEW_NAME].reduce).to.equal('_count');
    });

    it('emits [flightId, "veterans"] with null for active, flown, and nofly veterans', () => {
        const docs = [
            {
                _id: 'vet-active',
                type: 'Veteran',
                flight: { id: 'SSHF-Apr2026', status: 'Active', nofly: false }
            },
            {
                _id: 'vet-flown',
                type: 'Veteran',
                flight: { id: 'SSHF-Nov2011', status: 'Flown', nofly: false }
            },
            {
                _id: 'vet-nofly',
                type: 'Veteran',
                flight: { id: 'SSHF-Apr2026', status: 'Active', nofly: true }
            }
        ];

        const { rows, thrown } = runMap(docs);
        expect(thrown).to.deep.equal([]);
        expect(rows).to.deep.equal([
            { id: 'vet-active', key: ['SSHF-Apr2026', 'veterans'], value: null },
            { id: 'vet-flown', key: ['SSHF-Nov2011', 'veterans'], value: null },
            { id: 'vet-nofly', key: ['SSHF-Apr2026', 'veterans'], value: null }
        ]);
    });

    it('emits [flightId, "guardians"] for guardians without a non-empty string crew_position', () => {
        const docs = [
            {
                _id: 'grd-no-crew',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' }
            },
            {
                _id: 'grd-null-crew',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Flown', nofly: true },
                crew: null
            },
            {
                _id: 'grd-empty-crew',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: {}
            },
            {
                _id: 'grd-array-crew',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: ['Medical Team']
            },
            {
                _id: 'grd-empty-pos',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: { crew_position: '', comms_username: 'g1' }
            },
            {
                _id: 'grd-null-pos',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: { crew_position: null }
            },
            {
                _id: 'grd-num-pos',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: { crew_position: 123 }
            },
            {
                _id: 'grd-bool-pos',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                crew: { crew_position: false }
            }
        ];

        const { rows, thrown } = runMap(docs);
        expect(thrown).to.deep.equal([]);
        expect(rows).to.deep.equal(docs.map((doc) => ({
            id: doc._id,
            key: ['SSHF-Apr2026', 'guardians'],
            value: null
        })));
    });

    it('emits [flightId, "crew"] for guardians with a non-empty string crew_position, including nofly', () => {
        const docs = [
            {
                _id: 'crew-med',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active', nofly: false },
                crew: { crew_position: 'Medical Team', comms_username: 'med1' }
            },
            {
                _id: 'crew-bus',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Flown', nofly: true },
                crew: { crew_position: 'Bus Captain', comms_username: 'bus1' }
            },
            {
                _id: 'crew-tour',
                type: 'Guardian',
                flight: { id: 'SSHF-Nov2011', status: 'Flown' },
                crew: { crew_position: 'Tour Lead', comms_username: 'tl1' }
            }
        ];

        const { rows, thrown } = runMap(docs);
        expect(thrown).to.deep.equal([]);
        expect(rows).to.deep.equal([
            { id: 'crew-med', key: ['SSHF-Apr2026', 'crew'], value: null },
            { id: 'crew-bus', key: ['SSHF-Apr2026', 'crew'], value: null },
            { id: 'crew-tour', key: ['SSHF-Nov2011', 'crew'], value: null }
        ]);
    });

    it('emits each multi-paired guardian exactly once', () => {
        const docs = [
            {
                _id: 'grd-multi',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                veteran: {
                    pairings: [
                        { id: 'vet-1', name: 'Vet One' },
                        { id: 'vet-2', name: 'Vet Two' }
                    ]
                },
                crew: { crew_position: '', comms_username: '' }
            },
            {
                _id: 'crew-multi',
                type: 'Guardian',
                flight: { id: 'SSHF-Apr2026', status: 'Active' },
                veteran: {
                    pairings: [
                        { id: 'vet-3', name: 'Vet Three' },
                        { id: 'vet-4', name: 'Vet Four' }
                    ]
                },
                crew: { crew_position: 'Bus Captain', comms_username: 'bc1' }
            }
        ];

        const { rows, thrown } = runMap(docs);
        expect(thrown).to.deep.equal([]);
        expect(rows).to.deep.equal([
            { id: 'grd-multi', key: ['SSHF-Apr2026', 'guardians'], value: null },
            { id: 'crew-multi', key: ['SSHF-Apr2026', 'crew'], value: null }
        ]);
    });

    it('skips unassigned docs and non-person docs', () => {
        const docs = [
            { _id: 'no-flight', type: 'Veteran' },
            { _id: 'null-flight', type: 'Guardian', flight: null },
            { _id: 'missing-id', type: 'Veteran', flight: { status: 'Active' } },
            { _id: 'empty-id', type: 'Veteran', flight: { id: '' } },
            { _id: 'none-id', type: 'Guardian', flight: { id: 'None' } },
            { _id: 'nonstring-id', type: 'Veteran', flight: { id: 123 } },
            { _id: 'flight-doc', type: 'Flight', name: 'SSHF-Apr2026', flight: { id: 'SSHF-Apr2026' } },
            { _id: 'vet-app', type: 'VeteranApp', flight: { id: 'SSHF-Apr2026' } },
            { _id: 'grd-app', type: 'GuardianApp', flight: { id: 'SSHF-Apr2026' } },
            { _id: 'volunteer-doc', type: 'Volunteer', flight: { id: 'SSHF-Apr2026' } },
            { _id: 'missing-type', flight: { id: 'SSHF-Apr2026' } }
        ];

        const { rows, thrown } = runMap(docs);
        expect(thrown).to.deep.equal([]);
        expect(rows).to.deep.equal([]);
    });

    it('leaves existing flights, active_by_flight, and flight_pairings views without reduce.js', () => {
        for (const viewName of ['flights', 'active_by_flight', 'flight_pairings']) {
            expect(existsSync(mapPath(viewName)), `${viewName} map.js`).to.equal(true);
            expect(existsSync(reducePath(viewName)), `${viewName} reduce.js`).to.equal(false);
        }
    });
});
