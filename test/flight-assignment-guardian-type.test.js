/**
 * A records:write user can store a flight document id as a veteran's guardian
 * id. POST /flights/:id/assignments then loads that id and saves it as a
 * guardian, so the flight document gains a nested flight field and is indexed
 * by active_by_flight. Roster and call-center exports read that row as a
 * person and return 500.
 *
 * These tests describe the fixed behavior. They fail until a paired id is
 * saved only when the loaded document type is Guardian, a later read of that
 * same id is held to the same rule, and active_by_flight does not emit any
 * other type.
 *
 * Left untested: GET /exports/tourlead reads flight_pairings, which emits
 * only Veteran and Guardian. GET /recent-activity?type=flight reads
 * admin_recent_flight_changes; that map throws on a flight document while
 * CouchDB indexes it, and this file does not assert that query.
 *
 * Run:
 *   npx mocha --experimental-modules --es-module-specifier-resolution=node --require ./scripts/mocha-restore-fetch.mjs test/flight-assignment-guardian-type.test.js
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesignDoc } from '../scripts/design/build.mjs';
import { addVeteransToFlight } from '../routes/flight-assignments.js';
import { exportCallCenterFollowUpCsv, exportFlightCsv } from '../routes/exports.js';
import { listFlights } from '../routes/flights.js';
import { updateVeteran } from '../routes/veterans.js';
import { requirePermission } from '../utils/auth.js';
import { permissionsForRoles } from '../utils/permissions.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const design = buildDesignDoc(join(repoRoot, 'couchdb', 'design', 'basic'));

const DEST_FLIGHT_ID = '422fc05d0401190a7a13ad7ffde62d3c';
const OTHER_FLIGHT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const OTHER_VETERAN_ID = 'b2c3d4e5f60718293a4b5c6d7e8f90a1';
const GUARDIAN_ID = 'c3d4e5f60718293a4b5c6d7e8f90a1b2';
const PLANTED_VET_ID = 'vet-planted';
const LATER_VET_ID = 'vet-later';
const FLIGHT_NAME = 'SSHF-May2026';
const OTHER_FLIGHT_NAME = 'SSHF-Jun2026';

const writer = { firstName: 'Ada', lastName: 'Writer' };
const manager = { firstName: 'Fran', lastName: 'Manager' };

const ROOT_COLLATOR = new Intl.Collator('und', { usage: 'sort', sensitivity: 'variant' });

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload
    };
}

function responseDouble() {
    return {
        statusCode: 200,
        body: undefined,
        headers: {},
        setHeader(name, value) {
            this.headers[name] = value;
            return this;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        }
    };
}

function flightDocument(id, name) {
    return {
        _id: id,
        _rev: '1-flight',
        type: 'Flight',
        name,
        flight_date: '2026-05-01',
        capacity: 40,
        completed: false,
        stops: { alpha: [], bravo: [] },
        metadata: {
            created_at: '2026-01-01T00:00:00Z',
            created_by: 'Fran Manager',
            updated_at: '2026-01-01T00:00:00Z',
            updated_by: 'Fran Manager'
        }
    };
}

function veteranFields(overrides = {}) {
    return {
        type: 'Veteran',
        name: { first: 'John', middle: 'Q', last: 'Smith', nickname: '' },
        birth_date: '1945-01-01',
        gender: 'M',
        address: {
            street: '123 Main St',
            city: 'Springfield',
            state: 'IL',
            zip: '62701',
            county: 'Sangamon',
            phone_day: '217-555-1234',
            phone_eve: '',
            phone_mbl: '',
            email: ''
        },
        service: { branch: 'Army', rank: 'Sergeant', dates: '1944-1945', activity: 'Infantry' },
        flight: {
            id: 'None',
            status: 'Active',
            group: '',
            bus: 'None',
            history: []
        },
        medical: { level: '2', food_restriction: 'None', review: '', form: false },
        guardian: { id: '', name: '', history: [] },
        app_date: '2024-06-01',
        vet_type: 'WWII',
        apparel: { date: '', delivery: '', notes: '' },
        call: {},
        homecoming: {},
        metadata: {
            created_at: '2024-06-01T00:00:00Z',
            created_by: 'Ada Writer',
            updated_at: '2024-06-01T00:00:00Z',
            updated_by: 'Ada Writer'
        },
        ...overrides
    };
}

function runMap(source, docs) {
    const rows = [];
    let current = null;
    const emit = (key, value) => {
        rows.push({
            id: current._id,
            key: JSON.parse(JSON.stringify(key)),
            value: value === null ? null : JSON.parse(JSON.stringify(value)),
            doc: current
        });
    };
    const mapFn = new Function('emit', `const map = ${source}; return map;`)(emit);
    for (const doc of docs) {
        current = doc;
        mapFn(doc);
    }
    return rows;
}

function activeWaitlistRows(docs) {
    return runMap(design.views.waitlist_veterans_active.map, docs)
        .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

function compareJson(left, right) {
    if (typeof left === 'string' && typeof right === 'string') {
        return ROOT_COLLATOR.compare(left, right);
    }
    if (Array.isArray(left) && Array.isArray(right)) {
        const shared = Math.min(left.length, right.length);
        for (let index = 0; index < shared; index += 1) {
            const compared = compareJson(left[index], right[index]);
            if (compared !== 0) {
                return compared;
            }
        }
        return left.length - right.length;
    }
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}

function rowsInExportRange(docs, flightName) {
    const startkey = [flightName, 'a'];
    const endkey = [flightName, 'Z'];
    return runMap(design.views.active_by_flight.map, docs)
        .filter((row) => compareJson(row.key, startkey) >= 0 && compareJson(row.key, endkey) <= 0)
        .sort((left, right) => compareJson(left.key, right.key));
}

function withRoleGate(run) {
    const keys = [
        'AUTHZ_ROLE_READ_GROUPS',
        'AUTHZ_ROLE_WRITE_GROUPS',
        'AUTHZ_ROLE_FULL_GROUPS',
        'AUTHZ_ROLE_MEDICAL_GROUPS',
        'AUTHZ_ROLE_REVIEW_GROUPS',
        'AUTHZ_DEV_OVERRIDE_ROLES',
        'K_SERVICE'
    ];
    const previous = {};
    for (const key of keys) {
        previous[key] = process.env[key];
    }
    process.env.AUTHZ_ROLE_READ_GROUPS = 'read-group@example.com';
    process.env.AUTHZ_ROLE_WRITE_GROUPS = 'write-group@example.com';
    process.env.AUTHZ_ROLE_FULL_GROUPS = 'full-group@example.com';
    process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'medical-group@example.com';
    process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'review-group@example.com';
    delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
    delete process.env.K_SERVICE;
    try {
        return run();
    } finally {
        for (const key of keys) {
            if (previous[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = previous[key];
            }
        }
    }
}

function assertWriterCannotEditFlights() {
    withRoleGate(() => {
        const permissions = permissionsForRoles(['WRITE']);
        const user = { ...writer, permissions };
        expect(permissions).to.include('records:write');
        expect(permissions).to.include('records:read');
        expect(permissions).to.include('exports:read');
        expect(permissions).to.not.include('flights:manage');

        let veteranAllowed = false;
        requirePermission('records:write')({ user }, responseDouble(), () => {
            veteranAllowed = true;
        });
        expect(veteranAllowed).to.equal(true);

        const flightRes = responseDouble();
        let flightAllowed = false;
        requirePermission('flights:manage')({ user }, flightRes, () => {
            flightAllowed = true;
        });
        expect(flightAllowed).to.equal(false);
        expect(flightRes.statusCode).to.equal(403);
        expect(flightRes.body.requiredPermission).to.equal('flights:manage');
    });
}

async function plantGuardian(guardianId) {
    const current = {
        _id: PLANTED_VET_ID,
        _rev: '1-vet',
        ...veteranFields({ app_date: '2024-06-01' })
    };
    let saved = null;
    global.fetch = async (_url, options = {}) => {
        if ((options.method || 'GET') === 'PUT') {
            saved = JSON.parse(options.body);
            return jsonResponse({ ok: true, id: PLANTED_VET_ID, rev: '2-vet' });
        }
        return jsonResponse(structuredClone(current));
    };
    const res = responseDouble();
    await updateVeteran({
        params: { id: PLANTED_VET_ID },
        body: veteranFields({
            app_date: '1900-01-01',
            guardian: { id: guardianId, name: 'Flight record', history: [] }
        }),
        user: writer,
        dbCookie: 'session-cookie'
    }, res);
    expect(res.statusCode, res.body?.error).to.equal(200);
    expect(saved.guardian.id).to.equal(guardianId);
    expect(saved.flight.id).to.equal('None');
    expect(saved.flight.status).to.equal('Active');
    expect(saved.app_date).to.equal('1900-01-01');
    saved._rev = '2-vet';
    return saved;
}

async function listFlightIds(flight) {
    global.fetch = async () => jsonResponse({
        rows: [{
            id: flight._id,
            key: [flight.flight_date, flight.name],
            value: null,
            doc: flight
        }]
    });
    const res = responseDouble();
    await listFlights({ user: writer, dbCookie: 'session-cookie' }, res);
    expect(res.statusCode).to.equal(200);
    return res.body.map((row) => row._id);
}

/**
 * CouchDB stand-in. View rows come from the deployed map. Each GET of a
 * document returns a fresh clone. pairedReads, when set, returns a different
 * document on each read of pairedId so a check cannot authorize one document
 * and save another.
 */
async function assignFromWaitlist({
    destination,
    planted,
    paired,
    pairedReads,
    laterVeteran,
    veteranCount = 1
}) {
    const docs = [planted];
    if (laterVeteran) {
        docs.push(laterVeteran);
    }
    const ordered = activeWaitlistRows(docs);
    const puts = [];
    const pairedGets = [];

    global.fetch = async (url, options = {}) => {
        const href = String(url);
        const methodName = options.method || 'GET';
        if (methodName === 'PUT') {
            const doc = JSON.parse(options.body);
            puts.push({ url: href, doc });
            if (pairedReads && href.includes(paired._id)) {
                return jsonResponse({ error: 'conflict', reason: 'Document update conflict.' }, 409);
            }
            return jsonResponse({ ok: true, id: doc._id, rev: '2-saved' });
        }
        if (href.includes('waitlist_veterans_active')) {
            const limitMatch = href.match(/[?&]limit=(\d+)/);
            const limit = limitMatch ? Number(limitMatch[1]) : ordered.length;
            return jsonResponse({ rows: ordered.slice(0, limit) });
        }
        if (href.includes('waitlist_veteran_groups')) {
            return jsonResponse({ rows: [] });
        }
        if (href.includes(destination._id) && destination._id !== paired._id) {
            return jsonResponse(structuredClone(destination));
        }
        if (href.includes(paired._id)) {
            const read = pairedReads
                ? pairedReads[Math.min(pairedGets.length, pairedReads.length - 1)]
                : paired;
            pairedGets.push(structuredClone(read));
            return jsonResponse(structuredClone(read));
        }
        throw new Error(`Unexpected database request ${methodName} ${href}`);
    };

    const res = responseDouble();
    await addVeteransToFlight({
        params: { id: destination._id },
        body: { veteranCount },
        user: manager,
        dbCookie: 'session-cookie'
    }, res);
    return { status: res.statusCode, body: res.body, puts, ordered, pairedGets };
}

function flightPuts(puts) {
    return puts.filter((entry) => entry.doc.type === 'Flight').map((entry) => entry.doc);
}

function skippedIds(body) {
    expect(body.skipped, 'skipped pairings').to.be.an('array');
    return body.skipped.map((item) => item.id);
}

describe('flight assignment guardian document type', () => {
    const nativeFetch = global.fetch;

    afterEach(() => {
        global.fetch = nativeFetch;
    });

    it('does not save the destination flight when a writer plants that flight id on the first waitlisted veteran', async () => {
        assertWriterCannotEditFlights();
        const destination = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        expect(destination._id).to.have.length(32);

        const listedIds = await listFlightIds(destination);
        expect(listedIds).to.include(DEST_FLIGHT_ID);

        const planted = await plantGuardian(DEST_FLIGHT_ID);
        const later = {
            _id: LATER_VET_ID,
            _rev: '1-later',
            ...veteranFields({
                name: { first: 'Later', middle: '', last: 'Veteran', nickname: '' },
                app_date: '2024-06-01'
            })
        };
        const result = await assignFromWaitlist({
            destination,
            planted,
            paired: destination,
            laterVeteran: later,
            veteranCount: 1
        });

        expect(result.ordered[0].id).to.equal(PLANTED_VET_ID);
        expect(result.status).to.equal(200);
        expect(result.body.saved.veterans).to.include(PLANTED_VET_ID);
        expect(result.body.saved.veterans).to.not.include(LATER_VET_ID);
        expect(result.body.saved.guardians).to.not.include(DEST_FLIGHT_ID);
        expect(result.body.failed).to.deep.equal([]);
        expect(result.body.errors).to.deep.equal([]);
        expect(skippedIds(result.body)).to.include(DEST_FLIGHT_ID);
        const skipped = result.body.skipped.find((item) => item.id === DEST_FLIGHT_ID);
        expect(skipped.type).to.equal('guardian');
        expect(flightPuts(result.puts)).to.deep.equal([]);
        expect(result.puts.some((entry) => entry.url.includes(DEST_FLIGHT_ID))).to.equal(false);
    });

    it('does not save a different flight document named by the guardian id', async () => {
        const destination = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        const other = flightDocument(OTHER_FLIGHT_ID, OTHER_FLIGHT_NAME);
        const planted = await plantGuardian(OTHER_FLIGHT_ID);
        const result = await assignFromWaitlist({
            destination,
            planted,
            paired: other
        });

        expect(result.status).to.equal(200);
        expect(result.body.saved.veterans).to.include(PLANTED_VET_ID);
        expect(result.body.saved.guardians).to.not.include(OTHER_FLIGHT_ID);
        expect(skippedIds(result.body)).to.include(OTHER_FLIGHT_ID);
        expect(flightPuts(result.puts)).to.deep.equal([]);
        expect(result.puts.some((entry) => entry.doc._id === OTHER_FLIGHT_ID)).to.equal(false);
        const veteranSave = result.puts.find((entry) => entry.doc._id === PLANTED_VET_ID);
        expect(veteranSave.doc.flight.id).to.equal(FLIGHT_NAME);
    });

    it('does not save a veteran document named by the guardian id', async () => {
        const destination = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        const otherVeteran = {
            _id: OTHER_VETERAN_ID,
            _rev: '1-other',
            ...veteranFields({
                name: { first: 'Other', middle: '', last: 'Person', nickname: '' },
                flight: { id: 'SSHF-Apr2026', status: 'Active', group: '', bus: 'None', history: [] }
            })
        };
        const planted = await plantGuardian(OTHER_VETERAN_ID);
        const result = await assignFromWaitlist({
            destination,
            planted,
            paired: otherVeteran
        });

        expect(result.status).to.equal(200);
        expect(result.body.saved.guardians).to.not.include(OTHER_VETERAN_ID);
        expect(skippedIds(result.body)).to.include(OTHER_VETERAN_ID);
        expect(result.puts.some((entry) => entry.doc._id === OTHER_VETERAN_ID)).to.equal(false);
    });

    it('does not save a flight document returned by a later read of the paired id', async () => {
        const destination = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        const guardian = {
            _id: GUARDIAN_ID,
            _rev: '1-guardian',
            type: 'Guardian',
            name: { first: 'Gina', last: 'Guide' },
            flight: { id: 'None', history: [] },
            metadata: {}
        };
        const replaced = {
            ...flightDocument(GUARDIAN_ID, OTHER_FLIGHT_NAME),
            _rev: '2-replaced'
        };
        const planted = await plantGuardian(GUARDIAN_ID);
        const result = await assignFromWaitlist({
            destination,
            planted,
            paired: guardian,
            pairedReads: [guardian, replaced, replaced]
        });

        expect(result.pairedGets.length).to.be.at.least(1);
        expect(result.pairedGets[0].type).to.equal('Guardian');
        expect(result.puts.every((entry) => entry.doc.type === 'Veteran' || entry.doc.type === 'Guardian')).to.equal(true);
        expect(result.puts.some((entry) => entry.doc._rev === '2-replaced' || entry.doc.type === 'Flight')).to.equal(false);
        expect(result.body.saved.guardians || []).to.not.include(GUARDIAN_ID);
        const reported = []
            .concat(result.body.skipped || [])
            .concat(result.body.failed || []);
        expect(reported.map((item) => item.id)).to.include(GUARDIAN_ID);
    });

    it('still saves a paired document whose type is Guardian', async () => {
        const destination = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        const guardian = {
            _id: GUARDIAN_ID,
            _rev: '1-guardian',
            type: 'Guardian',
            name: { first: 'Gina', last: 'Guide' },
            flight: { id: 'None', history: [] },
            metadata: {}
        };
        const planted = await plantGuardian(GUARDIAN_ID);
        const result = await assignFromWaitlist({
            destination,
            planted,
            paired: guardian
        });

        expect(result.status).to.equal(200);
        expect(result.body.saved.guardians).to.include(GUARDIAN_ID);
        const savedGuardian = result.puts.find((entry) => entry.doc._id === GUARDIAN_ID);
        expect(savedGuardian.doc.type).to.equal('Guardian');
        expect(savedGuardian.doc.flight.id).to.equal(FLIGHT_NAME);
    });

    function corruptedFlightRows() {
        const corrupted = flightDocument(DEST_FLIGHT_ID, FLIGHT_NAME);
        corrupted.flight = {
            id: FLIGHT_NAME,
            history: [{
                id: '2026-05-02T00:00:00Z',
                change: 'changed flight from: None to: SSHF-May2026 by: Fran Manager'
            }]
        };
        corrupted.metadata.updated_by = 'Fran Manager';
        const contact = {
            name: '',
            relation: '',
            address: { phone: '', phone_eve: '', phone_mbl: '', email: '' }
        };
        const veteran = {
            _id: PLANTED_VET_ID,
            _rev: '3-vet',
            ...veteranFields({
                flight: {
                    id: FLIGHT_NAME,
                    status: 'Active',
                    group: '',
                    bus: 'Alpha1',
                    history: [],
                    seat: '',
                    confirmed_date: '',
                    confirmed_by: ''
                },
                shirt: { size: 'M' },
                emerg_contact: contact,
                alt_contact: contact
            })
        };
        const guardian = {
            _id: GUARDIAN_ID,
            _rev: '2-guardian',
            type: 'Guardian',
            name: { first: 'Gina', middle: '', last: 'Guide', nickname: '' },
            address: veteran.address,
            birth_date: '1950-01-01',
            gender: 'F',
            flight: {
                id: FLIGHT_NAME,
                status: 'Active',
                paid: false,
                bus: 'Alpha1',
                training: '',
                seat: '',
                confirmed_date: '',
                confirmed_by: '',
                waiver: ''
            },
            medical: { form: false, experience: '', level: '', food_restriction: 'None' },
            apparel: { date: '', delivery: '', notes: '' },
            call: {},
            homecoming: {},
            shirt: { size: 'M' },
            veteran: { pairings: [] },
            service: { activity: '', branch: '', rank: '', dates: '' },
            emerg_contact: contact,
            alt_contact: contact,
            app_date: '2020-01-01',
            metadata: veteran.metadata
        };
        const rows = rowsInExportRange([corrupted, veteran, guardian], FLIGHT_NAME);
        global.fetch = async (url) => {
            const href = String(url);
            if (href.includes('/_design/basic/_view/flights?')) {
                return jsonResponse({
                    rows: [{ id: DEST_FLIGHT_ID, key: ['2026-06-01', FLIGHT_NAME], value: null }]
                });
            }
            expect(href).to.include('/_design/basic/_view/active_by_flight?');
            expect(href).to.include(encodeURIComponent(FLIGHT_NAME));
            return jsonResponse({ rows });
        };
        return rows;
    }

    it('keeps a flight document out of the roster export', async () => {
        const rows = corruptedFlightRows();
        const roster = responseDouble();
        await exportFlightCsv({
            query: { flightName: FLIGHT_NAME, filter: 'All' },
            user: writer,
            dbCookie: 'session-cookie'
        }, roster);
        expect(roster.statusCode).to.equal(200);
        expect(roster.body).to.be.a('string');
        expect(roster.body).to.include('John');
        expect(rows.map((row) => row.doc.type)).to.not.include('Flight');
    });

    it('keeps a flight document out of the call-center export', async () => {
        const rows = corruptedFlightRows();
        const callCenter = responseDouble();
        await exportCallCenterFollowUpCsv({
            query: { flightName: FLIGHT_NAME },
            user: writer,
            dbCookie: 'session-cookie'
        }, callCenter);
        expect(callCenter.statusCode).to.equal(200);
        expect(callCenter.body).to.be.a('string');
        expect(callCenter.body).to.include('John');
        expect(rows.map((row) => row.doc.type)).to.not.include('Flight');
    });
});
