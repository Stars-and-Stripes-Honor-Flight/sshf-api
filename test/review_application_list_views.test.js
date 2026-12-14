/**
 * Additive hf-app-review views for issue #208.
 *
 * new_apps stays the fixture from hf-app-review master. apps_by_status_type
 * and apps_by_status_last_name copy its guard, date normalization, and value
 * verbatim. These tests fail until those view files exist.
 *
 * Pinned contract:
 * - apps_by_status_type key is [status, type, appDate]. reduce.js is the
 *   built-in name _count (not a JavaScript function).
 * - apps_by_status_last_name key is [status, normalizedLast, appDate].
 *   normalizedLast matches normalizeLastName (apostrophes, periods, and all
 *   whitespace removed, then lowercase; hyphens stay). No reduce.js.
 * - Missing app_status is New. disposition null, '', and any value other than
 *   undefined or "Edited" is omitted. A missing date_time is omitted.
 *   date_time "not-a-date" throws RangeError and is not emitted.
 * - A missing Last-Name still emits, matching new_apps. The value name is the
 *   raw concatenation ("Rex undefined"). The last-name key is "".
 * - A zoneless date_time is compared across the three maps only. Date.parse
 *   of a zoneless timestamp uses the local timezone.
 *
 * test/design-doc-guard.test.js still requires the referenced hf-app-review
 * views to be exactly match_by_last_name, match_by_phone, and new_apps, and
 * it rejects any view file other than map.js. Implementation has to update
 * that guard when these views land. This phase leaves the guard unchanged.
 */
import { expect } from 'chai';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { normalizeLastName } from '../models/paged_response.js';
import { buildDesignDoc } from '../scripts/design/build.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const reviewRoot = join(repoRoot, 'couchdb', 'design', 'hf-app-review');
const fixturePath = join(repoRoot, 'test', 'fixtures', 'hf-app-review-new_apps.map.js');

const NEW_APPS = 'couchdb/design/hf-app-review/views/new_apps/map.js';
const NEW_APPS_REDUCE = 'couchdb/design/hf-app-review/views/new_apps/reduce.js';
const BY_TYPE_MAP = 'couchdb/design/hf-app-review/views/apps_by_status_type/map.js';
const BY_TYPE_REDUCE = 'couchdb/design/hf-app-review/views/apps_by_status_type/reduce.js';
const BY_LAST_MAP = 'couchdb/design/hf-app-review/views/apps_by_status_last_name/map.js';
const BY_LAST_REDUCE = 'couchdb/design/hf-app-review/views/apps_by_status_last_name/reduce.js';

function couchappTrim(text) {
    return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function readRepo(relativePath) {
    return readFileSync(join(repoRoot, relativePath), 'utf8');
}

function requireSource(relativePath) {
    const file = join(repoRoot, relativePath);
    expect(existsSync(file), `missing ${relativePath}`).to.equal(true);
    return readRepo(relativePath);
}

function guardBlock(source) {
    const normalized = source.replace(/\r\n/g, '\n');
    const start = normalized.indexOf('if ((doc.type)');
    const marker = '.toISOString();';
    const end = normalized.indexOf(marker);
    expect(start, 'date guard').to.be.at.least(0);
    expect(end, 'toISOString').to.be.above(start);
    return normalized.slice(start, end + marker.length);
}

function valueLiteral(source) {
    const normalized = source.replace(/\r\n/g, '\n');
    const start = normalized.indexOf('"type": doc.type');
    const marker = '"ipaddr": doc.ip_address';
    const end = normalized.indexOf(marker);
    expect(start, 'value type field').to.be.at.least(0);
    expect(end, 'value ipaddr field').to.be.above(start);
    return normalized.slice(start, end + marker.length);
}

function runMap(source, docs) {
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

function application(id, overrides = {}) {
    return {
        _id: id,
        type: 'VeteranApp',
        date_time: '2024-06-01T15:04:05.000Z',
        'First-Name': 'Rex',
        'Last-Name': 'Sampleton',
        City: 'Faketown',
        State: 'WI',
        from_email: 'rex.sampleton@example.com',
        ip_address: '203.0.113.10',
        ...overrides
    };
}

function sharedDocs() {
    return [
        application('emit-vet-new', {
            app_status: 'New',
            'Guardian-Preference': 'Guide Sample',
            'Veteran-Preference': 'Other Sample'
        }),
        application('emit-vet-edited', {
            disposition: 'Edited',
            app_status: 'Hold',
            date_time: '2020-01-02 03:04:05Z'
        }),
        application('emit-guardian', {
            type: 'GuardianApp',
            app_status: 'Accepted',
            'First-Name': 'Guin',
            'Last-Name': "O'Sample. Ton",
            'Veteran-Preference': 'Vet Sample',
            from_email: 'guin.sample@example.com',
            ip_address: '203.0.113.11'
        }),
        application('emit-missing-status', {
            type: 'GuardianApp'
        }),
        application('emit-missing-last', {
            'Last-Name': undefined
        }),
        application('emit-punct-last', {
            'Last-Name': " . '"
        }),
        application('emit-hyphen-last', {
            'Last-Name': 'O-Sample',
            app_status: 'Rejected'
        }),
        application('emit-tab-last', {
            'Last-Name': 'Tab\tSample',
            app_status: 'Trash'
        }),
        application('emit-local-date', {
            date_time: '2024-03-05 14:22:01'
        }),
        application('skip-missing-date', {
            date_time: undefined
        }),
        application('skip-bad-date', {
            date_time: 'not-a-date'
        }),
        application('skip-disposition', {
            disposition: 'Archived'
        }),
        application('skip-null-disposition', {
            disposition: null
        }),
        application('skip-empty-disposition', {
            disposition: ''
        }),
        application('skip-wrong-type', {
            type: 'Veteran'
        }),
        application('skip-no-type', {
            type: undefined
        })
    ];
}

const EMITTED_IDS = [
    'emit-guardian',
    'emit-hyphen-last',
    'emit-local-date',
    'emit-missing-last',
    'emit-missing-status',
    'emit-punct-last',
    'emit-tab-last',
    'emit-vet-edited',
    'emit-vet-new'
];

function loadMaps() {
    return {
        newApps: requireSource(NEW_APPS),
        byType: requireSource(BY_TYPE_MAP),
        byLast: requireSource(BY_LAST_MAP)
    };
}

describe('hf-app-review list views', () => {
    it('leaves new_apps unchanged and without a reduce', () => {
        const actual = couchappTrim(readRepo(NEW_APPS));
        const expected = couchappTrim(readFileSync(fixturePath, 'utf8'));

        expect(actual).to.equal(expected);
        expect(existsSync(join(repoRoot, NEW_APPS_REDUCE))).to.equal(false);

        const built = buildDesignDoc(reviewRoot, { design: 'hf-app-review' });
        expect(built._id).to.equal('_design/hf-app-review');
        expect(built.views.new_apps.reduce).to.equal(undefined);
        expect(couchappTrim(built.views.new_apps.map)).to.equal(expected);
    });

    it('stores apps_by_status_type with a _count reduce', () => {
        const reduce = requireSource(BY_TYPE_REDUCE);
        expect(couchappTrim(reduce)).to.equal('_count');

        const built = buildDesignDoc(reviewRoot, { design: 'hf-app-review' });
        expect(built.views.apps_by_status_type.reduce).to.equal('_count');
        expect(Object.keys(built.views.apps_by_status_type).sort()).to.deep.equal(['map', 'reduce']);
    });

    it('stores apps_by_status_last_name as a map with no reduce', () => {
        requireSource(BY_LAST_MAP);
        expect(existsSync(join(repoRoot, BY_LAST_REDUCE)), `${BY_LAST_REDUCE} must not exist`).to.equal(false);

        const built = buildDesignDoc(reviewRoot, { design: 'hf-app-review' });
        expect(Object.keys(built.views.apps_by_status_last_name)).to.deep.equal(['map']);
        expect(built.views.apps_by_status_last_name.reduce).to.equal(undefined);
    });

    it('copies the new_apps guard and value literal into both new maps', () => {
        const maps = loadMaps();

        expect(guardBlock(maps.byType)).to.equal(guardBlock(maps.newApps));
        expect(guardBlock(maps.byLast)).to.equal(guardBlock(maps.newApps));
        expect(valueLiteral(maps.byType)).to.equal(valueLiteral(maps.newApps));
        expect(valueLiteral(maps.byLast)).to.equal(valueLiteral(maps.newApps));
    });

    it('emits the same documents and values as new_apps', () => {
        const maps = loadMaps();
        const docs = sharedDocs();
        const current = runMap(maps.newApps, docs);
        const byType = runMap(maps.byType, docs);
        const byLast = runMap(maps.byLast, docs);

        expect(sortedIds(current.rows)).to.deep.equal(EMITTED_IDS);
        expect(sortedIds(byType.rows)).to.deep.equal(EMITTED_IDS);
        expect(sortedIds(byLast.rows)).to.deep.equal(EMITTED_IDS);
        expect(current.thrown).to.deep.equal([{ id: 'skip-bad-date', name: 'RangeError' }]);
        expect(byType.thrown).to.deep.equal(current.thrown);
        expect(byLast.thrown).to.deep.equal(current.thrown);

        const currentById = byId(current.rows);
        expect(currentById['emit-vet-new'].value).to.deep.equal({
            type: 'VeteranApp',
            appdate: '2024-06-01T15:04:05.000Z',
            app_status: 'New',
            name: 'Rex Sampleton',
            city: 'Faketown WI',
            pairing: 'Guide Sample',
            email: 'rex.sampleton@example.com',
            ipaddr: '203.0.113.10'
        });
        expect(currentById['emit-vet-edited'].value.appdate).to.equal('2020-01-02T03:04:05.000Z');
        expect(currentById['emit-vet-edited'].value.app_status).to.equal('Hold');
        expect(currentById['emit-guardian'].value).to.include({
            type: 'GuardianApp',
            app_status: 'Accepted',
            name: "Guin O'Sample. Ton",
            pairing: 'Vet Sample'
        });
        expect(currentById['emit-missing-status'].value.app_status).to.equal('New');
        expect(currentById['emit-missing-last'].value.name).to.equal('Rex undefined');
        expect(currentById['emit-punct-last'].value.name).to.equal("Rex  . '");
        expect(currentById['emit-local-date'].value.appdate).to.match(/T/);

        for (const id of EMITTED_IDS) {
            expect(byId(byType.rows)[id].value, id).to.deep.equal(currentById[id].value);
            expect(byId(byLast.rows)[id].value, id).to.deep.equal(currentById[id].value);
        }
    });

    it('keys apps_by_status_type by status, type, and the new_apps app date', () => {
        const maps = loadMaps();
        const docs = sharedDocs();
        const current = byId(runMap(maps.newApps, docs).rows);
        const byType = byId(runMap(maps.byType, docs).rows);

        for (const id of EMITTED_IDS) {
            expect(byType[id].key, id).to.deep.equal([
                current[id].key[0],
                current[id].value.type,
                current[id].key[1]
            ]);
        }
    });

    it('keys apps_by_status_last_name by status, normalized last name, and the new_apps app date', () => {
        const maps = loadMaps();
        const docs = sharedDocs();
        const docById = Object.fromEntries(docs.map((doc) => [doc._id, doc]));
        const current = byId(runMap(maps.newApps, docs).rows);
        const byLast = byId(runMap(maps.byLast, docs).rows);

        expect(byLast['emit-hyphen-last'].key[1]).to.equal('o-sample');
        expect(byLast['emit-guardian'].key[1]).to.equal('osampleton');
        expect(byLast['emit-tab-last'].key[1]).to.equal('tabsample');
        expect(byLast['emit-punct-last'].key[1]).to.equal('');
        expect(byLast['emit-missing-last'].key[1]).to.equal('');

        for (const id of EMITTED_IDS) {
            expect(byLast[id].key, id).to.deep.equal([
                current[id].key[0],
                normalizeLastName(docById[id]['Last-Name']),
                current[id].key[1]
            ]);
        }
    });
});
