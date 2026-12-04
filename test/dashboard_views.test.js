/**
 * View contract for waitlist_counts (home page dashboard).
 *
 * The map emits [bucket, status] once per waitlisted veteran.
 * bucket is the stored vet_type, except a missing, null, or blank
 * vet_type, which uses the #179 rule `doc.vet_type || "WWII"`.
 * Membership matches waitlist_veterans. reduce.js is the built-in _count.
 *
 * couchdb/design/basic/views/waitlist_counts/ is not implemented yet.
 */
import { expect } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const viewDir = join(repoRoot, 'couchdb/design/basic/views/waitlist_counts');

function readViewFile(name) {
    const file = join(viewDir, name);
    if (!existsSync(file)) {
        throw new Error(`couchdb/design/basic/views/waitlist_counts/${name} is not implemented`);
    }
    return readFileSync(file, 'utf8');
}

function runMap(docs) {
    const mapSource = readViewFile('map.js');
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

function veteran(id, options = {}) {
    const doc = {
        _id: id,
        type: options.type || 'Veteran',
        flight: {
            id: Object.prototype.hasOwnProperty.call(options, 'flightId') ? options.flightId : 'None',
            status: options.status || 'Active'
        }
    };
    if (Object.prototype.hasOwnProperty.call(options, 'vetType')) {
        if (options.vetType !== undefined) {
            doc.vet_type = options.vetType;
        }
    } else {
        doc.vet_type = 'WWII';
    }
    return doc;
}

describe('waitlist_counts view', () => {
    it('emits each stored vet_type as its own bucket and maps missing or blank vet_type to WWII', () => {
        const docs = [
            veteran('stored-wwii', { vetType: 'WWII' }),
            veteran('stored-korea', { vetType: 'Korea' }),
            veteran('stored-vietnam', { vetType: 'Vietnam' }),
            veteran('type-missing', { vetType: undefined }),
            veteran('type-null', { vetType: null }),
            veteran('type-blank', { vetType: '' })
        ];
        const rows = runMap(docs);
        expect(rows.map((row) => row.id)).to.deep.equal(docs.map((doc) => doc._id));
        expect(rows.map((row) => row.key)).to.deep.equal([
            ['WWII', 'Active'],
            ['Korea', 'Active'],
            ['Vietnam', 'Active'],
            ['WWII', 'Active'],
            ['WWII', 'Active'],
            ['WWII', 'Active']
        ]);
        for (const row of rows) {
            expect(row.value).to.equal(null);
        }
    });

    it('emits Cold War, Gulf War, Afghanistan, Iraq, and Other as themselves', () => {
        const types = ['Cold War', 'Gulf War', 'Afghanistan', 'Iraq', 'Other'];
        const rows = runMap(types.map((vetType, index) => veteran(`tier-${index}`, { vetType })));
        expect(rows.map((row) => row.key[0])).to.deep.equal(types);
        expect(rows.map((row) => row.key[0])).to.not.include('WWII');
    });

    it('emits an unrecognized vet_type as that stored value', () => {
        const rows = runMap([veteran('modern', { vetType: 'Modern' })]);
        expect(rows).to.have.length(1);
        expect(rows[0].key).to.deep.equal(['Modern', 'Active']);
    });

    it('emits Active and every Future waitlist status once', () => {
        const statuses = ['Active', 'Future-Fall', 'Future-Spring', 'Future-PostRestriction'];
        const rows = runMap(statuses.map((status) => veteran(`status-${status}`, { status, vetType: 'Korea' })));
        expect(rows).to.have.length(statuses.length);
        expect(rows.map((row) => row.key)).to.deep.equal(statuses.map((status) => ['Korea', status]));
    });

    it('does not emit Flown, Removed, Deceased, assigned veterans, or guardians', () => {
        const docs = [
            veteran('flown', { status: 'Flown' }),
            veteran('removed', { status: 'Removed' }),
            veteran('deceased', { status: 'Deceased' }),
            veteran('assigned', { flightId: 'SSHF-Test-2026' }),
            veteran('future-assigned', { status: 'Future-Fall', flightId: 'SSHF-Test-2026' }),
            veteran('empty-flight', { flightId: '' }),
            veteran('lower-none', { flightId: 'none' }),
            veteran('guardian', { type: 'Guardian' }),
            veteran('paired-guardian', { type: 'Guardian', vetType: 'Korea' })
        ];
        expect(runMap(docs)).to.deep.equal([]);
    });

    it('reduce.js is the built-in _count', () => {
        expect(readViewFile('reduce.js').trim()).to.equal('_count');
    });
});
