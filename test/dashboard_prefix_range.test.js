/**
 * GET /dashboard must not materialize full person documents for every flight
 * whose name shares a prefix with an open flight.
 *
 * These tests fail while models/dashboard.js queries flight_pairings from
 * [flight name] through [flight name + U+FFF0] with include_docs and no limit.
 * They pass when each open flight is read with the exact key range and page
 * size from utils/exact_view.js readExactView: startkey [name], endkey
 * [name, {}], include_docs, and limit VIEW_PAGE_SIZE, paging until the flight
 * is exhausted.
 *
 * The stand-in runs the shipped flight_pairings and flights map functions,
 * then keeps rows the way Apache CouchDB 3.4.3 does (the product does not pin
 * a server version):
 * - couch_mrview.hrl #mrargs inclusive_end defaults to true and limit defaults
 *   to MAX_VIEW_LIMIT (16#10000000) when the query omits limit
 * - couch_mrview_http.erl parse_param JSON-decodes startkey/endkey, parse_pos_int
 *   accepts limit, and include_docs "true" sets include_docs
 * - couch_mrview_util.erl ekey_opts keeps an inclusive end key, apply_limit
 *   leaves a missing limit at query_limit (default MAX_VIEW_LIMIT), and
 *   maybe_load_doc attaches the full document when include_docs is set
 * - couch_ejson_compare.c less_json orders null, false, true, numbers,
 *   strings, arrays, then objects; compare_lists walks arrays; strings use
 *   ucol_open("") (root collator). Node Intl.Collator('und') is that collator.
 *
 * Not the same bug, so not asserted here:
 * - GET /flights/:id/detail, tour-lead export, and flight reports already call
 *   readExactView
 * - search end keys put U+FFF0 in the second array element ([flight, U+FFF0]),
 *   which does not select a later flight name
 * - scripts/maintenance loc- prefix scans are operator scripts, not this route
 */
import { readFileSync } from 'node:fs';
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { createFlight } from '../routes/flights.js';
import { getDashboard } from '../routes/dashboard.js';
import { clearDashboardCache } from '../models/dashboard.js';
import { VIEW_PAGE_SIZE } from '../utils/exact_view.js';
import { permissionsForRoles } from '../utils/permissions.js';

const MAX_VIEW_LIMIT = 0x10000000;
const APR = 'SSHF-Apr2026';
const OVERFLOW = 'SSHF-Apr2026-Overflow';
const MAY = 'SSHF-May2026';
const ALPHA = 'Alpha';
const ZULU = 'Zulu';
const SHORT = 'S';
const APR_COUNT = VIEW_PAGE_SIZE + 1;

const ROOT_COLLATOR = new Intl.Collator('und', { usage: 'sort', sensitivity: 'variant' });

const PAIRINGS_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/flight_pairings/map.js', import.meta.url),
    'utf8'
);
const FLIGHTS_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/flights/map.js', import.meta.url),
    'utf8'
);

function typeRank(value) {
    if (value === null) {
        return 1;
    }
    if (value === false) {
        return 2;
    }
    if (value === true) {
        return 3;
    }
    if (typeof value === 'number') {
        return 4;
    }
    if (typeof value === 'string') {
        return 5;
    }
    if (Array.isArray(value)) {
        return 6;
    }
    if (typeof value === 'object') {
        return 7;
    }
    throw new Error(`unsupported JSON value ${typeof value}`);
}

function compareJson(left, right) {
    const leftRank = typeRank(left);
    const rightRank = typeRank(right);
    if (leftRank !== rightRank) {
        return leftRank < rightRank ? -1 : 1;
    }
    if (left === null || typeof left === 'boolean') {
        return 0;
    }
    if (typeof left === 'number') {
        if (left < right) {
            return -1;
        }
        if (left > right) {
            return 1;
        }
        return 0;
    }
    if (typeof left === 'string') {
        return ROOT_COLLATOR.compare(left, right);
    }
    if (Array.isArray(left)) {
        const shared = Math.min(left.length, right.length);
        for (let index = 0; index < shared; index += 1) {
            const compared = compareJson(left[index], right[index]);
            if (compared !== 0) {
                return compared;
            }
        }
        if (left.length === right.length) {
            return 0;
        }
        return left.length < right.length ? -1 : 1;
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    const shared = Math.min(leftKeys.length, rightKeys.length);
    for (let index = 0; index < shared; index += 1) {
        const comparedKey = compareJson(leftKeys[index], rightKeys[index]);
        if (comparedKey !== 0) {
            return comparedKey;
        }
        const comparedValue = compareJson(left[leftKeys[index]], right[rightKeys[index]]);
        if (comparedValue !== 0) {
            return comparedValue;
        }
    }
    if (leftKeys.length === rightKeys.length) {
        return 0;
    }
    return leftKeys.length < rightKeys.length ? -1 : 1;
}

function compareRow(left, right) {
    const compared = compareJson(left.key, right.key);
    if (compared !== 0) {
        return compared;
    }
    return compareJson(left.id, right.id);
}

function compareBound(row, key, docId) {
    const compared = compareJson(row.key, key);
    if (compared !== 0) {
        return compared;
    }
    return compareJson(row.id, docId);
}

function compileMap(source) {
    return new Function('emit', `return (${source});`);
}

function emitAll(source, doc) {
    const emitted = [];
    const map = compileMap(source)((key, value) => {
        emitted.push({ id: doc._id, key, value, doc });
    });
    map(doc);
    return emitted;
}

function veteran(id, flightName, birthDate) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Veteran',
        app_date: '2026-01-01',
        vet_type: 'WWII',
        birth_date: birthDate,
        gender: 'M',
        name: { first: 'Vera', middle: 'Q', last: id, nickname: '' },
        address: {
            street: '1 Main',
            city: 'Austin',
            county: 'Travis',
            state: 'TX',
            zip: '78701',
            phone_day: '',
            phone_eve: '',
            phone_mbl: '',
            email: ''
        },
        shirt: { size: 'M' },
        flight: {
            id: flightName,
            status: 'Active',
            status_note: '',
            confirmed_date: '',
            confirmed_by: '',
            training: '',
            training_notes: '',
            training_complete: false,
            paid: false,
            exempt: false,
            seat: '1A',
            nofly: false,
            group: 'A',
            waiver: '',
            booksOrdered: '',
            bus: 'Alpha1'
        },
        guardian: { id: '', name: '' },
        medical: {
            form: '',
            level: '1',
            alt_level: '',
            food_restriction: 'None',
            examRequired: '',
            review: `review-${id}`,
            usesCane: 0,
            usesWalker: 0,
            usesWheelchair: 0,
            usesScooter: 0,
            isWheelchairBound: 0,
            requiresOxygen: 0,
            limitations: ''
        },
        service: { branch: 'Army', rank: '', dates: '', activity: '' },
        call: {
            assigned_to: '',
            how_heard_about: '',
            fm_number: '',
            mail_sent: false,
            email_sent: false,
            notes: ''
        }
    };
}

function flightDoc(id, name, flightDate, completed) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Flight',
        name,
        flight_date: flightDate,
        capacity: APR_COUNT,
        completed
    };
}

function queryParams(url) {
    const query = String(url).split('?')[1] || '';
    return new URLSearchParams(query);
}

function viewPage(rows, params) {
    const startkey = params.has('startkey') ? JSON.parse(params.get('startkey')) : null;
    const endkey = params.has('endkey') ? JSON.parse(params.get('endkey')) : null;
    const inclusiveEnd = params.get('inclusive_end') !== 'false';
    const descending = params.get('descending') === 'true';
    const limit = params.has('limit') ? Number(params.get('limit')) : MAX_VIEW_LIMIT;
    const skip = Number(params.get('skip') || '0');
    const startDoc = params.has('startkey_docid') ? params.get('startkey_docid') : '';
    const endDoc = params.has('endkey_docid') ? params.get('endkey_docid') : '\uFFFF';
    const includeDocs = params.get('include_docs') === 'true';

    const matched = rows.filter((row) => {
        if (startkey !== null && compareBound(row, startkey, startDoc) < 0) {
            return false;
        }
        if (endkey !== null) {
            const compared = compareBound(row, endkey, endDoc);
            if (inclusiveEnd ? compared > 0 : compared >= 0) {
                return false;
            }
        }
        return true;
    });
    matched.sort(compareRow);
    if (descending) {
        matched.reverse();
    }
    return matched.slice(skip, skip + limit).map((row) => {
        const result = { id: row.id, key: row.key, value: row.value };
        if (includeDocs) {
            result.doc = row.doc;
        }
        return result;
    });
}

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
        text: async () => JSON.stringify(body)
    };
}

function routeByKey(key) {
    for (const layer of app._router.stack) {
        if (!layer.route) {
            continue;
        }
        const methods = Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]);
        for (const method of methods) {
            if (`${method.toUpperCase()} ${layer.route.path}` === key) {
                return layer.route;
            }
        }
    }
    return null;
}

function createRes() {
    return {
        statusCode: null,
        body: null,
        status: sinon.stub().callsFake(function status(code) {
            this.statusCode = code;
            return this;
        }),
        json: sinon.spy(function json(payload) {
            this.body = payload;
            return this;
        })
    };
}

describe('dashboard flight pairings prefix range', () => {
    const docs = new Map();
    const originalEnv = {};

    function seedRoster() {
        docs.clear();
        const flights = [
            flightDoc('flight-alpha', ALPHA, '2026-02-01', true),
            flightDoc('flight-apr', APR, '2026-04-01', false),
            flightDoc('flight-overflow', OVERFLOW, '2026-04-20', true),
            flightDoc('flight-may', MAY, '2026-05-01', false),
            flightDoc('flight-zulu', ZULU, '2026-12-01', true)
        ];
        const people = [
            veteran('alpha-vet', ALPHA, 'alpha-birth'),
            ...Array.from({ length: APR_COUNT }, (_unused, index) => (
                veteran(`apr-${index}`, APR, `apr-birth-${index}`)
            )),
            veteran('overflow-vet', OVERFLOW, 'overflow-birth'),
            veteran('may-vet', MAY, 'may-birth'),
            veteran('zulu-vet', ZULU, 'zulu-birth')
        ];
        for (const doc of [...flights, ...people]) {
            docs.set(doc._id, doc);
        }
    }

    function rowsFor(viewName) {
        const source = viewName === 'flight_pairings' ? PAIRINGS_MAP : FLIGHTS_MAP;
        const emitted = [];
        for (const doc of docs.values()) {
            emitted.push(...emitAll(source, doc));
        }
        return emitted;
    }

    beforeEach(() => {
        clearDashboardCache();
        seedRoster();
        originalEnv.DB_URL = process.env.DB_URL;
        originalEnv.DB_NAME = process.env.DB_NAME;
        originalEnv.DB_USER = process.env.DB_USER;
        originalEnv.DB_PASS = process.env.DB_PASS;
        process.env.DB_URL = 'http://couch.test';
        process.env.DB_NAME = 'sshf';
        process.env.DB_USER = 'tester';
        process.env.DB_PASS = 'tester-pass';
    });

    afterEach(() => {
        clearDashboardCache();
        sinon.restore();
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    function installDatabase() {
        const calls = [];
        global.fetch = sinon.stub().callsFake(async (url, options = {}) => {
            const href = String(url);
            const method = options.method || 'GET';
            if (method === 'POST') {
                const parsed = JSON.parse(options.body);
                const id = 'flight-short';
                const stored = { ...parsed, _id: id, _rev: '1-created' };
                docs.set(id, stored);
                const body = { ok: true, id, rev: '1-created' };
                calls.push({ url: href, method, options, body });
                return jsonResponse(201, body);
            }
            let body;
            if (href.includes('/_design/basic/_view/flight_pairings')) {
                const rows = viewPage(rowsFor('flight_pairings'), queryParams(href));
                body = { total_rows: rows.length, offset: 0, rows };
            } else if (href.includes('/_design/basic/_view/flights')) {
                const rows = viewPage(rowsFor('flights'), queryParams(href));
                body = { total_rows: rows.length, offset: 0, rows };
            } else if (href.includes('/_design/basic/_view/waitlist_veterans')) {
                body = { total_rows: 0, offset: 0, rows: [] };
            } else {
                body = { error: 'not_found', reason: 'missing' };
                calls.push({ url: href, method, options, body });
                return jsonResponse(404, body);
            }
            calls.push({ url: href, method, options, body });
            return jsonResponse(200, body);
        });
        return calls;
    }

    function pairingCalls(calls) {
        return calls.filter((call) => call.method === 'GET' && call.url.includes('/_view/flight_pairings'));
    }

    it('orders prefix flight names the way the root collator does', () => {
        const pairs = [
            [SHORT, APR, -1],
            [APR, `${SHORT}\uFFF0`, -1],
            [OVERFLOW, `${APR}\uFFF0`, -1],
            [MAY, `${APR}\uFFF0`, 1],
            [ZULU, `${SHORT}\uFFF0`, 1],
            [ALPHA, SHORT, -1]
        ];
        for (const [left, right, sign] of pairs) {
            expect(Math.sign(ROOT_COLLATOR.compare(left, right)), `${left} vs ${right}`).to.equal(sign);
        }
        const params = new URLSearchParams();
        params.set('startkey', JSON.stringify([SHORT]));
        params.set('endkey', JSON.stringify([`${SHORT}\uFFF0`]));
        params.set('include_docs', 'true');
        const names = new Set(viewPage(rowsFor('flight_pairings'), params).map((row) => row.doc.flight.id));
        expect([...names].sort()).to.deep.equal([APR, MAY, OVERFLOW].sort());
    });

    it('lets records:read open the dashboard and stops a role without it before any fetch', () => {
        const route = routeByKey('GET /dashboard');
        expect(route, 'GET /dashboard is mounted').to.not.equal(null);
        expect(route.stack.map((layer) => layer.handle.name)).to.deep.equal([
            'authenticate',
            'requirePermission',
            'session',
            'getDashboard'
        ]);
        const gate = route.stack[1].handle;
        expect(gate.requiredPermissions).to.deep.equal(['records:read']);
        const previous = {
            K_SERVICE: process.env.K_SERVICE,
            AUTHZ_DEV_OVERRIDE_ROLES: process.env.AUTHZ_DEV_OVERRIDE_ROLES,
            AUTHZ_ROLE_READ_GROUPS: process.env.AUTHZ_ROLE_READ_GROUPS,
            AUTHZ_ROLE_WRITE_GROUPS: process.env.AUTHZ_ROLE_WRITE_GROUPS,
            AUTHZ_ROLE_FULL_GROUPS: process.env.AUTHZ_ROLE_FULL_GROUPS,
            AUTHZ_ROLE_MEDICAL_GROUPS: process.env.AUTHZ_ROLE_MEDICAL_GROUPS,
            AUTHZ_ROLE_REVIEW_GROUPS: process.env.AUTHZ_ROLE_REVIEW_GROUPS
        };
        delete process.env.K_SERVICE;
        delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
        process.env.AUTHZ_ROLE_READ_GROUPS = 'sshf_app_dev_read_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_WRITE_GROUPS = 'sshf_app_dev_write_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_FULL_GROUPS = 'sshf_app_dev_full_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'sshf_app_dev_medical_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'sshf_app_dev_review_access@starsandstripeshonorflight.org';
        try {
            const readUser = { user: { permissions: permissionsForRoles(['READ']) } };
            let readNext = false;
            gate(readUser, createRes(), () => {
                readNext = true;
            });
            expect(readUser.user.permissions).to.include('records:read');
            expect(readUser.user.permissions).to.not.include('flights:manage');
            expect(readNext).to.equal(true);

            global.fetch = sinon.stub();
            const medical = { user: { permissions: permissionsForRoles(['MEDICAL']) } };
            const denied = createRes();
            let medicalNext = false;
            gate(medical, denied, () => {
                medicalNext = true;
            });
            expect(medicalNext).to.equal(false);
            expect(denied.statusCode).to.equal(403);
            expect(global.fetch.called).to.equal(false);
        } finally {
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
        }
    });

    it('does not load full documents from later flights when an open flight name is a prefix', async () => {
        const calls = installDatabase();
        const created = createRes();
        await createFlight({
            body: {
                name: SHORT,
                flight_date: '2026-01-15',
                capacity: 20
            },
            user: { firstName: 'Flight', lastName: 'Manager' },
            dbCookie: 'AuthSession=test-cookie'
        }, created);
        expect(created.statusCode).to.equal(201);
        expect(created.body.name).to.equal(SHORT);
        expect(created.body.completed).to.equal(false);
        expect(docs.get('flight-short').name).to.equal(SHORT);

        clearDashboardCache();
        const callsBeforeDashboard = calls.length;
        const res = createRes();
        await getDashboard({
            user: { permissions: permissionsForRoles(['READ']), email: 'reader@example.com' },
            dbCookie: 'AuthSession=test-cookie',
            dashboardNow: () => Date.parse('2026-12-04T15:18:00.000Z')
        }, res);

        expect(res.status.called).to.equal(false);
        expect(res.json.calledOnce).to.equal(true);
        const dashboardCalls = calls.slice(callsBeforeDashboard);
        expect(dashboardCalls.every((call) => call.method === 'GET')).to.equal(true);

        const loaded = [];
        for (const call of pairingCalls(dashboardCalls)) {
            const params = queryParams(call.url);
            const startkey = JSON.parse(params.get('startkey'));
            const flightName = startkey[0];
            expect(flightName, 'pairings startkey flight name').to.be.a('string');
            const page = call.body.rows;
            for (const row of page) {
                expect(row.doc, 'include_docs document').to.be.an('object');
                expect(row.doc.birth_date, 'full person document').to.be.a('string');
                expect(row.doc.medical.review, 'full person document').to.be.a('string');
                loaded.push({
                    requestedFlight: flightName,
                    flightId: row.doc.flight.id,
                    birthDate: row.doc.birth_date
                });
            }
        }

        const foreign = [...new Set(loaded
            .filter((row) => row.flightId !== row.requestedFlight)
            .map((row) => `${row.requestedFlight}->${row.flightId}`))].sort();
        expect(foreign, 'full documents loaded for a different flight').to.deep.equal([]);
        for (const call of pairingCalls(dashboardCalls)) {
            const flightName = JSON.parse(queryParams(call.url).get('startkey'))[0];
            expect(call.body.rows.length, `parsed page size for ${flightName}`).to.be.at.most(VIEW_PAGE_SIZE);
        }
        expect(loaded.some((row) => row.birthDate === 'overflow-birth')).to.equal(false);
        expect(loaded.some((row) => row.birthDate === 'alpha-birth')).to.equal(false);
        expect(loaded.some((row) => row.birthDate === 'zulu-birth')).to.equal(false);

        const body = res.json.firstCall.args[0];
        const byName = Object.fromEntries(body.flights.map((flight) => [flight.name, flight]));
        expect(Object.keys(byName).sort()).to.deep.equal([APR, MAY, SHORT].sort());
        expect(byName[SHORT].veterans.assigned).to.equal(0);
        expect(byName[APR].veterans.assigned).to.equal(APR_COUNT);
        expect(byName[MAY].veterans.assigned).to.equal(1);
        expect(loaded.filter((row) => row.birthDate.startsWith('apr-birth-'))).to.have.length(APR_COUNT);

        const aprCalls = pairingCalls(dashboardCalls).filter((call) => {
            const startkey = JSON.parse(queryParams(call.url).get('startkey'));
            return startkey[0] === APR;
        });
        expect(aprCalls, 'paged reads for the April flight').to.have.length.at.least(2);
        for (const call of pairingCalls(dashboardCalls)) {
            const params = queryParams(call.url);
            const flightName = JSON.parse(params.get('startkey'))[0];
            expect(JSON.parse(params.get('endkey')), `endkey for ${flightName}`).to.deep.equal([flightName, {}]);
            expect(params.get('include_docs')).to.equal('true');
            expect(params.get('limit'), `limit for ${flightName}`).to.equal(String(VIEW_PAGE_SIZE));
        }
    });
});
