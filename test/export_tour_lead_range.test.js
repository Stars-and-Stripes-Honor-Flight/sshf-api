/**
 * Tour-lead export must not load every flight's person documents for a short
 * flightName. The handler under test is routes/exports.js exportTourLeadCsv.
 * GET /flights/:id/detail shares the unbounded flight_pairings include_docs
 * read, so it is covered here too.
 *
 * The stand-in view applies the shipped flight_pairings map, then keeps rows
 * the way CouchDB 3.5.3 does: inclusive startkey/endkey (couch_mrview.hrl
 * inclusive_end default, couch_mrview_util:ekey_opts/1) and JSON order from
 * couch_ejson_compare. String order uses the root collator (ucol_open("")),
 * checked against libicu for the flight names in this file.
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import sinon from 'sinon';
import { exportFlightCsv, exportCallCenterFollowUpCsv, exportTourLeadCsv } from '../routes/exports.js';
import { getFlightDetail } from '../routes/flight-detail.js';
import { app } from '../index.js';
import { permissionsForRoles } from '../utils/permissions.js';

const MAX_PAGE = 500;
const APR = 'SSHF-Apr2026';
const OVERFLOW = 'SSHF-Apr2026-Overflow';
const MAY = 'SSHF-May2026';
const ALPHA = 'Alpha';
const ZULU = 'Zulu';
const APR_COUNT = MAX_PAGE + 1;

const ROOT_COLLATOR = new Intl.Collator('und', { usage: 'sort', sensitivity: 'variant' });

const PAIRINGS_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/flight_pairings/map.js', import.meta.url),
    'utf8'
);
const FLIGHTS_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/flights/map.js', import.meta.url),
    'utf8'
);
const ACTIVE_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/active_by_flight/map.js', import.meta.url),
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

function guardian(id, flightName, lastName) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Guardian',
        birth_date: `${id}-birth`,
        gender: 'F',
        name: { first: 'Gina', middle: '', last: lastName, nickname: '' },
        address: {
            street: '2 Main',
            city: 'Austin',
            county: 'Travis',
            state: 'TX',
            zip: '78701',
            phone_day: '',
            phone_eve: '',
            phone_mbl: '',
            email: ''
        },
        shirt: { size: 'L' },
        flight: {
            id: flightName,
            status: 'Active',
            bus: 'Alpha1',
            seat: '1B',
            group: '',
            training: 'Main',
            training_complete: false,
            nofly: false,
            confirmed_date: '',
            paid: false,
            exempt: false
        },
        medical: { experience: 'RN', level: 'A' },
        veteran: { pairings: [] },
        call: { fm_number: '', assigned_to: '' }
    };
}

function flightDoc(id, name) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Flight',
        name,
        flight_date: '2026-04-01',
        capacity: APR_COUNT
    };
}

const FLIGHTS = [
    flightDoc('flight-alpha', ALPHA),
    flightDoc('flight-apr', APR),
    flightDoc('flight-overflow', OVERFLOW),
    flightDoc('flight-may', MAY),
    flightDoc('flight-zulu', ZULU)
];

const PEOPLE = [
    veteran('alpha-vet', ALPHA, 'alpha-birth'),
    ...Array.from({ length: APR_COUNT }, (_unused, index) => veteran(`apr-${index}`, APR, `apr-birth-${index}`)),
    veteran('overflow-vet', OVERFLOW, 'overflow-birth'),
    veteran('may-vet', MAY, 'may-birth'),
    guardian('may-guardian', MAY, 'MayGuardian'),
    veteran('zulu-vet', ZULU, 'zulu-birth')
];

const DOCS = new Map([...FLIGHTS, ...PEOPLE].map((doc) => [doc._id, doc]));
const PAIRING_ROWS = PEOPLE.flatMap((doc) => emitAll(PAIRINGS_MAP, doc));
const FLIGHT_ROWS = FLIGHTS.flatMap((doc) => emitAll(FLIGHTS_MAP, doc));
const ACTIVE_ROWS = PEOPLE.flatMap((doc) => emitAll(ACTIVE_MAP, doc));

function queryParams(url) {
    const query = String(url).split('?')[1] || '';
    return new URLSearchParams(query);
}

function viewPage(rows, params) {
    const startkey = params.has('startkey') ? JSON.parse(params.get('startkey')) : null;
    const endkey = params.has('endkey') ? JSON.parse(params.get('endkey')) : null;
    const inclusiveEnd = params.get('inclusive_end') !== 'false';
    const descending = params.get('descending') === 'true';
    const limit = params.has('limit') ? Number(params.get('limit')) : Number.MAX_SAFE_INTEGER;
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

function viewResponse(rows) {
    return jsonResponse(200, { total_rows: rows.length, offset: 0, rows });
}

function installDatabase() {
    const calls = [];
    global.fetch = sinon.stub().callsFake(async (url, options = {}) => {
        const href = String(url);
        calls.push({ url: href, options });
        if (href.includes('/_design/basic/_view/flight_pairings')) {
            return viewResponse(viewPage(PAIRING_ROWS, queryParams(href)));
        }
        if (href.includes('/_design/basic/_view/flights')) {
            return viewResponse(viewPage(FLIGHT_ROWS, queryParams(href)));
        }
        if (href.includes('/_design/basic/_view/active_by_flight')) {
            return viewResponse(viewPage(ACTIVE_ROWS, queryParams(href)));
        }
        if (href.includes('/_find')) {
            const body = JSON.parse(options.body || '{}');
            const name = body.selector && body.selector.name;
            const matched = FLIGHTS.filter((doc) => name === undefined || doc.name === name);
            const limit = Number.isInteger(body.limit) ? body.limit : 25;
            return jsonResponse(200, { docs: matched.slice(0, limit) });
        }
        const path = href.split('?')[0];
        const id = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
        const doc = DOCS.get(id);
        if (!doc) {
            return jsonResponse(404, { error: 'not_found', reason: 'missing' });
        }
        return jsonResponse(200, doc);
    });
    return calls;
}

function pairingCalls(calls) {
    return calls.filter((call) => call.url.includes('/_design/basic/_view/flight_pairings'));
}

function loadedFlightNames(calls) {
    const names = new Set();
    for (const call of pairingCalls(calls)) {
        for (const row of viewPage(PAIRING_ROWS, queryParams(call.url))) {
            names.add(row.key[0]);
            if (row.doc) {
                names.add(row.doc.flight.id);
            }
        }
    }
    return names;
}

function assertPagedSingleFlight(calls, flightName) {
    const queries = pairingCalls(calls);
    expect(queries.length).to.be.at.least(1);
    for (const call of queries) {
        const params = queryParams(call.url);
        expect(params.get('include_docs')).to.equal('true');
        const limit = Number(params.get('limit'));
        expect(Number.isInteger(limit), 'flight_pairings limit').to.equal(true);
        expect(limit).to.be.at.least(1);
        expect(limit).to.be.at.most(MAX_PAGE);
        const names = new Set(viewPage(PAIRING_ROWS, params).map((row) => row.key[0]));
        expect([...names]).to.deep.equal([flightName]);
    }
}

function createRes() {
    const res = {
        statusCode: null,
        body: null,
        status: sinon.stub().callsFake((code) => {
            res.statusCode = code;
            return res;
        }),
        json: sinon.spy((payload) => {
            res.body = payload;
            return res;
        }),
        setHeader: sinon.spy(),
        send: sinon.spy()
    };
    return res;
}

function routeByKey(key) {
    for (const layer of app._router.stack) {
        if (!layer.route) {
            continue;
        }
        const methods = Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]);
        for (const method of methods) {
            const routeKey = `${method.toUpperCase()} ${layer.route.path}`;
            if (routeKey === key) {
                return layer.route;
            }
        }
    }
    return null;
}

describe('tour lead export key range', () => {
    beforeEach(() => {
        installDatabase();
    });

    afterEach(() => {
        sinon.restore();
    });

    it('orders the fixture flight names the way the root ICU collator does', () => {
        const pairs = [
            ['S', APR, -1],
            [APR, 'SZ', -1],
            [MAY, 'SZ', -1],
            [ALPHA, 'S', -1],
            [ZULU, 'SZ', 1],
            [APR, `${APR}Z`, -1],
            [OVERFLOW, `${APR}Z`, -1],
            [APR, OVERFLOW, -1],
            [MAY, `${APR}Z`, 1],
            [OVERFLOW, `${APR}\uFFF0`, -1],
            [MAY, `${APR}\uFFF0`, 1],
            [APR, `S\uFFF0`, -1]
        ];
        for (const [left, right, sign] of pairs) {
            expect(Math.sign(ROOT_COLLATOR.compare(left, right)), `${left} vs ${right}`).to.equal(sign);
        }
    });

    it('indexes every fixture person and selects SSHF flights for prefix S through SZ', () => {
        expect(PAIRING_ROWS.filter((row) => row.id === 'may-guardian')).to.have.length(1);
        expect(PAIRING_ROWS.filter((row) => row.key[0] === APR)).to.have.length(APR_COUNT);
        const params = new URLSearchParams();
        params.set('startkey', JSON.stringify(['S']));
        params.set('endkey', JSON.stringify(['SZ']));
        params.set('include_docs', 'true');
        const names = new Set(viewPage(PAIRING_ROWS, params).map((row) => row.doc.flight.id));
        expect([...names].sort()).to.deep.equal([APR, MAY, OVERFLOW].sort());
    });

    it('lets a READ caller through GET /exports/tourlead and stops a role without exports:read', () => {
        const route = routeByKey('GET /exports/tourlead');
        expect(route, 'GET /exports/tourlead is mounted').to.not.equal(null);
        const gate = route.stack[1].handle;
        expect(gate.requiredPermissions).to.deep.equal(['exports:read']);
        const previous = {
            AUTHZ_ROLE_READ_GROUPS: process.env.AUTHZ_ROLE_READ_GROUPS,
            AUTHZ_ROLE_WRITE_GROUPS: process.env.AUTHZ_ROLE_WRITE_GROUPS,
            AUTHZ_ROLE_FULL_GROUPS: process.env.AUTHZ_ROLE_FULL_GROUPS,
            AUTHZ_ROLE_MEDICAL_GROUPS: process.env.AUTHZ_ROLE_MEDICAL_GROUPS,
            AUTHZ_ROLE_REVIEW_GROUPS: process.env.AUTHZ_ROLE_REVIEW_GROUPS
        };
        process.env.AUTHZ_ROLE_READ_GROUPS = 'sshf_app_dev_read_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_WRITE_GROUPS = 'sshf_app_dev_write_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_FULL_GROUPS = 'sshf_app_dev_full_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_MEDICAL_GROUPS = 'sshf_app_dev_medical_access@starsandstripeshonorflight.org';
        process.env.AUTHZ_ROLE_REVIEW_GROUPS = 'sshf_app_dev_review_access@starsandstripeshonorflight.org';
        try {
            const read = { user: { permissions: permissionsForRoles(['READ']) } };
            let readNext = false;
            gate(read, createRes(), () => {
                readNext = true;
            });
            expect(read.user.permissions).to.include('exports:read');
            expect(read.user.permissions).to.not.include('flights:manage');
            expect(readNext).to.equal(true);

            const medical = { user: { permissions: permissionsForRoles(['MEDICAL']) } };
            const denied = createRes();
            let medicalNext = false;
            gate(medical, denied, () => {
                medicalNext = true;
            });
            expect(medicalNext).to.equal(false);
            expect(denied.statusCode).to.equal(403);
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

    it('rejects a shared prefix without loading other flights\' documents', async () => {
        const calls = installDatabase();
        const req = { query: { flightName: 'S' }, dbCookie: 'AuthSession=test-cookie' };
        const res = createRes();

        await exportTourLeadCsv(req, res);

        const loaded = [...loadedFlightNames(calls)].sort();
        expect(loaded, 'flight_pairings documents loaded for flightName S').to.deep.equal([]);
        expect([400, 404]).to.include(res.statusCode);
        expect(res.send.called).to.equal(false);
    });

    it('exports one existing flight, pages at a fixed limit, and leaves other flights unloaded', async () => {
        const calls = installDatabase();
        const req = { query: { flightName: `  ${APR}  ` }, dbCookie: 'AuthSession=test-cookie' };
        const res = createRes();

        await exportTourLeadCsv(req, res);

        expect(res.send.calledOnce).to.equal(true);
        const csv = res.send.firstCall.args[0];
        for (let index = 0; index < APR_COUNT; index += 1) {
            expect(csv).to.include(`apr-birth-${index}`);
        }
        expect(csv).to.not.include('overflow-birth');
        expect(csv).to.not.include('may-birth');
        expect(csv).to.not.include('MayGuardian');
        expect(csv).to.not.include('alpha-birth');
        expect(csv).to.not.include('zulu-birth');
        assertPagedSingleFlight(calls, APR);
    });

    it('does not load another flight from flight detail when its name sorts inside a suffixed end key', async () => {
        const calls = installDatabase();
        const req = { params: { id: 'flight-apr' }, dbCookie: 'AuthSession=test-cookie' };
        const res = createRes();

        await getFlightDetail(req, res);

        expect(res.json.calledOnce).to.equal(true);
        const body = JSON.stringify(res.json.firstCall.args[0]);
        expect(body).to.include('apr-birth-0');
        expect(body).to.include(`apr-birth-${APR_COUNT - 1}`);
        expect(body).to.not.include('overflow-birth');
        expect(body).to.not.include('may-birth');
        assertPagedSingleFlight(calls, APR);
    });

    it('does not select other flights from the flight or call-center exports for a shared prefix', async () => {
        const flightCalls = installDatabase();
        const flightReq = { query: { flightName: 'S' }, dbCookie: 'AuthSession=test-cookie' };
        const flightRes = createRes();
        await exportFlightCsv(flightReq, flightRes);
        const flightNames = new Set();
        for (const call of flightCalls) {
            if (!call.url.includes('/active_by_flight')) {
                continue;
            }
            for (const row of viewPage(ACTIVE_ROWS, queryParams(call.url))) {
                flightNames.add(row.key[0]);
            }
        }
        expect([...flightNames]).to.deep.equal([]);

        const callCalls = installDatabase();
        const callReq = { query: { flightName: 'S' }, dbCookie: 'AuthSession=test-cookie' };
        const callRes = createRes();
        await exportCallCenterFollowUpCsv(callReq, callRes);
        const callNames = new Set();
        for (const call of callCalls) {
            if (!call.url.includes('/active_by_flight')) {
                continue;
            }
            for (const row of viewPage(ACTIVE_ROWS, queryParams(call.url))) {
                callNames.add(row.key[0]);
            }
        }
        expect([...callNames]).to.deep.equal([]);
    });
});
