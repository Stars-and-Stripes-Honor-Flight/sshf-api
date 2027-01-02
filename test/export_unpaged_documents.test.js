/**
 * Flight roster and call-center CSV exports must not load every matching
 * person document in one response.
 *
 * These tests fail while GET /exports/flight and GET /exports/callcenterfollowup
 * pass the caller's flightName to active_by_flight with include_docs and no
 * limit (routes/exports.js viewCsvExport). flight.id "None" is the stored id
 * for people who are not on a flight (models/flight.js UNASSIGNED_FLIGHT_NAME).
 * Flight.validate rejects a flight named None, so that id is not an existing
 * flight. A fix passes these tests by rejecting a flightName that is not the
 * exact name of an existing flight, including None, before any person document
 * is read, and by reading an existing flight in pages of at most
 * VIEW_PAGE_SIZE documents. Looking the name up and then querying with a wider
 * key, or querying person documents and then rejecting, still fails.
 *
 * The CouchDB stand-in runs the shipped active_by_flight and flights map
 * functions, then keeps rows the way Apache CouchDB 3.5.3 does. The product
 * does not pin a server version. An omitted limit stays the #mrargs default
 * (couch_mrview.hrl limit = ?MAX_VIEW_LIMIT, 2^59-1) and apply_limit keeps
 * that when query_server_config query_limit is "infinity", so every matching
 * row is returned. include_docs loads the full document. inclusive_end
 * defaults to true. A missing startkey_docid is empty and a missing
 * endkey_docid is byte 255. String order uses the ICU root collator.
 *
 * The handler's response.json() is Node 22.23.5's fetch implementation, which
 * reads the entire body before parsing it.
 *
 * GET /exports/tourlead already rejects an unknown flight and pages. It is not
 * part of this bug. Other unpaged reads (dashboard waitlist, flight
 * assignment) are different routes and are not covered here.
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { expect } from 'chai';
import { app } from '../index.js';
import { exportFlightCsv, exportCallCenterFollowUpCsv } from '../routes/exports.js';
import { requirePermission } from '../utils/auth.js';
import { permissionsForRoles } from '../utils/permissions.js';
import {
    baseLimiterOptions,
    readRateLimitConfig,
    userRateLimitKey
} from '../utils/rate_limit.js';
import { UNASSIGNED_FLIGHT_NAME } from '../models/flight.js';
import { VIEW_PAGE_SIZE } from '../utils/exact_view.js';

const APR = 'SSHF-Apr2026';
const OVERFLOW = 'SSHF-Apr2026-Overflow';
const RETIRED = 'Retired-Name';
const PAGE = VIEW_PAGE_SIZE;
const UNASSIGNED_VETERANS = PAGE + 1;
const FLIGHT_VETERANS = PAGE + 1;
const ROLE_ENV = {
    AUTHZ_ROLE_READ_GROUPS: 'sshf_app_dev_read_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_WRITE_GROUPS: 'sshf_app_dev_write_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_FULL_GROUPS: 'sshf_app_dev_full_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_MEDICAL_GROUPS: 'sshf_app_dev_medical_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_REVIEW_GROUPS: 'sshf_app_dev_review_access@starsandstripeshonorflight.org'
};

const ROOT_COLLATOR = new Intl.Collator('und', { usage: 'sort', sensitivity: 'variant' });
const ACTIVE_MAP = readFileSync(
    new URL('../couchdb/design/basic/views/active_by_flight/map.js', import.meta.url),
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

function address() {
    return {
        street: '1 Main',
        city: 'Austin',
        county: 'Travis',
        state: 'TX',
        zip: '78701',
        phone: '512-555-0100',
        phone_day: '512-555-0101',
        phone_eve: '512-555-0102',
        phone_mbl: '512-555-0103',
        email: 'person@example.com'
    };
}

function veteran(id, flightId) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Veteran',
        app_date: '2026-01-01',
        vet_type: 'WWII',
        birth_date: `${id}-birth`,
        gender: 'M',
        name: { first: 'Vera', middle: 'Q', last: id, nickname: '' },
        address: address(),
        shirt: { size: 'M' },
        flight: {
            id: flightId,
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
            limitations: `${id}-limits`,
            usesCane: 0,
            usesWalker: 0,
            usesWheelchair: 0,
            usesScooter: 0,
            isWheelchairBound: 0,
            requiresOxygen: 0
        },
        service: { branch: 'Army', rank: '', dates: '', activity: '' },
        call: {
            assigned_to: '',
            how_heard_about: '',
            fm_number: '',
            mail_sent: false,
            email_sent: false,
            notes: ''
        },
        emerg_contact: { name: '', relation: '', address: address() },
        apparel: { date: '', delivery: '', notes: '', item: '', jacket_size: '', shirt_size: '', by: '' },
        metadata: { created_at: '', created_by: '', updated_at: '', updated_by: '' }
    };
}

function guardian(id, flightId) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Guardian',
        app_date: '2026-01-02',
        birth_date: `${id}-birth`,
        gender: 'F',
        name: { first: 'Gina', middle: '', last: id, nickname: '' },
        address: address(),
        shirt: { size: 'L' },
        flight: {
            id: flightId,
            status: 'Active',
            status_note: '',
            confirmed_date: '',
            confirmed_by: '',
            training: 'Main',
            training_notes: '',
            training_complete: false,
            paid: false,
            exempt: false,
            seat: '1B',
            nofly: false,
            group: '',
            waiver: '',
            booksOrdered: '',
            bus: 'Alpha1'
        },
        medical: { experience: 'RN', level: 'A', form: '', food_restriction: 'None' },
        veteran: { pairings: [] },
        service: { branch: '', rank: '', dates: '', activity: '' },
        call: { fm_number: '', assigned_to: '', notes: '' },
        emerg_contact: { name: '', relation: '', address: address() },
        apparel: { date: '', delivery: '', notes: '', item: '', jacket_size: '', shirt_size: '', by: '' },
        metadata: { created_at: '', created_by: '', updated_at: '', updated_by: '' }
    };
}

function flightDoc(id, name, flightDate) {
    return {
        _id: id,
        _rev: '1-test',
        type: 'Flight',
        name,
        flight_date: flightDate,
        capacity: FLIGHT_VETERANS
    };
}

const FLIGHTS = [
    flightDoc('flight-apr', APR, '2026-04-01'),
    flightDoc('flight-overflow', OVERFLOW, '2026-04-02')
];

const PEOPLE = [
    ...Array.from({ length: UNASSIGNED_VETERANS }, (_unused, index) => (
        veteran(`none-v-${index}`, UNASSIGNED_FLIGHT_NAME)
    )),
    guardian('none-g-0', UNASSIGNED_FLIGHT_NAME),
    guardian('none-g-1', UNASSIGNED_FLIGHT_NAME),
    ...Array.from({ length: FLIGHT_VETERANS }, (_unused, index) => (
        veteran(`apr-v-${index}`, APR)
    )),
    guardian('apr-g-0', APR),
    veteran('overflow-v-0', OVERFLOW),
    veteran('retired-v-0', RETIRED),
    veteran('retired-v-1', RETIRED),
    veteran('retired-v-2', RETIRED)
];

const ACTIVE_ROWS = PEOPLE.flatMap((doc) => emitAll(ACTIVE_MAP, doc))
    .sort(compareRow);
const FLIGHT_ROWS = FLIGHTS.flatMap((doc) => emitAll(FLIGHTS_MAP, doc))
    .sort(compareRow);

function queryParams(url) {
    const query = String(url).split('?')[1] || '';
    return new URLSearchParams(query);
}

/**
 * View page selection from Apache CouchDB 3.5.3 map_fold / key options.
 * A missing limit returns every matched row because the default cap is
 * larger than this fixture.
 */
function viewPage(rows, params) {
    const startkey = params.has('startkey') ? JSON.parse(params.get('startkey')) : null;
    const endkey = params.has('endkey') ? JSON.parse(params.get('endkey')) : null;
    const inclusiveEnd = params.get('inclusive_end') !== 'false';
    const descending = params.get('descending') === 'true';
    const limit = params.has('limit') ? Number(params.get('limit')) : Infinity;
    const skip = params.has('skip') ? Number(params.get('skip')) : 0;
    const startDoc = params.has('startkey_docid') ? params.get('startkey_docid') : '';
    const endDoc = params.has('endkey_docid') ? params.get('endkey_docid') : '\u00ff';
    const includeDocs = params.get('include_docs') === 'true';

    if (params.has('limit') && (!Number.isInteger(limit) || limit < 0)) {
        return { error: true };
    }
    if (params.has('skip') && (!Number.isInteger(skip) || skip < 0)) {
        return { error: true };
    }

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
    const page = matched.slice(skip, skip + limit).map((row) => {
        const result = { id: row.id, key: row.key, value: row.value };
        if (includeDocs) {
            result.doc = row.doc;
        }
        return result;
    });
    return { error: false, rows: page, total: rows.length, offset: Math.min(skip, matched.length) };
}

function installDatabase(calls) {
    global.fetch = async (url) => {
        const href = String(url);
        const params = queryParams(href);
        let status = 200;
        let body;
        if (href.includes('/_design/basic/_view/active_by_flight')) {
            const page = viewPage(ACTIVE_ROWS, params);
            if (page.error) {
                status = 400;
                body = { error: 'query_parse_error', reason: 'invalid limit or skip' };
            } else {
                body = { total_rows: page.total, offset: page.offset, rows: page.rows };
            }
        } else if (href.includes('/_design/basic/_view/flights')) {
            const page = viewPage(FLIGHT_ROWS, params);
            if (page.error) {
                status = 400;
                body = { error: 'query_parse_error', reason: 'invalid limit or skip' };
            } else {
                body = { total_rows: page.total, offset: page.offset, rows: page.rows };
            }
        } else {
            status = 404;
            body = { error: 'not_found', reason: 'missing' };
        }
        const text = JSON.stringify(body);
        const personDocs = Array.isArray(body.rows)
            ? body.rows.filter((row) => row.doc && (row.doc.type === 'Veteran' || row.doc.type === 'Guardian'))
            : [];
        calls.push({
            url: href,
            status,
            personDocs: personDocs.length,
            personIds: personDocs.map((row) => row.id),
            flightIds: personDocs.map((row) => row.doc.flight.id)
        });
        return new Response(text, {
            status,
            headers: { 'content-type': 'application/json' }
        });
    };
}

function maxPersonDocs(calls) {
    return calls.reduce((max, call) => Math.max(max, call.personDocs), 0);
}

function loadedFlightIds(calls) {
    return [...new Set(calls.flatMap((call) => call.flightIds))];
}

function routeByKey(key) {
    for (const layer of app._router.stack) {
        if (!layer.route) {
            continue;
        }
        const methods = Object.keys(layer.route.methods);
        for (const method of methods) {
            const routeKey = `${method.toUpperCase()} ${layer.route.path}`;
            if (routeKey === key) {
                return layer.route;
            }
        }
    }
    return null;
}

function listen(server) {
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve) => {
        server.close(resolve);
    });
}

async function request(port, path, headers = {}) {
    const response = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path, headers }, resolve);
        req.on('error', reject);
    });
    const chunks = [];
    for await (const chunk of response) {
        chunks.push(chunk);
    }
    return {
        status: response.statusCode,
        text: Buffer.concat(chunks).toString('utf8')
    };
}

describe('unpaged roster and call-center exports', () => {
    const calls = [];
    let server;
    let port;
    const previousEnv = {};

    before(() => {
        for (const [key, value] of Object.entries(ROLE_ENV)) {
            previousEnv[key] = process.env[key];
            process.env[key] = value;
        }
        const exportApp = express();
        exportApp.use((req, _res, next) => {
            const role = req.headers['x-test-role'] === 'medical' ? 'MEDICAL' : 'READ';
            req.user = { permissions: permissionsForRoles([role]) };
            req.dbCookie = 'AuthSession=test-cookie';
            next();
        });
        const rlConfig = readRateLimitConfig();
        if (!rlConfig.disabled) {
            exportApp.use(
                rateLimit({
                    ...baseLimiterOptions(rlConfig, 'user'),
                    windowMs: rlConfig.user.windowMs,
                    limit: rlConfig.user.max,
                    keyGenerator: (req) => userRateLimitKey(req)
                })
            );
        }
        const gate = requirePermission('exports:read');
        exportApp.get('/exports/flight', gate, (req, res, next) => {
            Promise.resolve(exportFlightCsv(req, res)).catch(next);
        });
        exportApp.get('/exports/callcenterfollowup', gate, (req, res, next) => {
            Promise.resolve(exportCallCenterFollowUpCsv(req, res)).catch(next);
        });
        server = http.createServer(exportApp);
        return listen(server).then((assigned) => {
            port = assigned;
        });
    });

    after(() => {
        for (const [key, value] of Object.entries(previousEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
        return close(server);
    });

    beforeEach(() => {
        calls.length = 0;
        installDatabase(calls);
    });

    function outcome(response) {
        return {
            status: response.status,
            maxPersonDocs: maxPersonDocs(calls),
            flightIds: loadedFlightIds(calls).sort(),
            text: response.text
        };
    }

    it('indexes unassigned people under flight id None and keeps an existing flight separate', () => {
        const noneIds = ACTIVE_ROWS
            .filter((row) => row.key[0] === UNASSIGNED_FLIGHT_NAME && row.key[1] === 'Veteran')
            .map((row) => row.id);
        expect(noneIds).to.have.length(UNASSIGNED_VETERANS);
        expect(ACTIVE_ROWS.filter((row) => row.key[0] === APR && row.key[1] === 'Veteran'))
            .to.have.length(FLIGHT_VETERANS);
        expect(FLIGHT_ROWS.map((row) => row.key[1]).sort()).to.deep.equal([APR, OVERFLOW].sort());
        expect(FLIGHT_ROWS.map((row) => row.key[1])).to.not.include(UNASSIGNED_FLIGHT_NAME);
        expect(ROOT_COLLATOR.compare('Veteran', 'a')).to.equal(1);
        expect(ROOT_COLLATOR.compare('Veteran', 'Z')).to.equal(-1);
        expect(ROOT_COLLATOR.compare('Guardian', 'a')).to.equal(1);
        expect(ROOT_COLLATOR.compare('Guardian', 'Z')).to.equal(-1);
    });

    it('mounts both exports behind authenticate, exports:read, and dbSession', () => {
        for (const key of ['GET /exports/flight', 'GET /exports/callcenterfollowup']) {
            const route = routeByKey(key);
            expect(route, key).to.not.equal(null);
            expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['exports:read']);
            expect(route.stack).to.have.length(4);
        }
        const read = { user: { permissions: permissionsForRoles(['READ']) } };
        let continued = false;
        routeByKey('GET /exports/flight').stack[1].handle(read, { status() { return this; }, json() {} }, () => {
            continued = true;
        });
        expect(read.user.permissions).to.include('exports:read');
        expect(continued).to.equal(true);
    });

    it('does not query the roster for a request with no bearer token', async () => {
        const product = http.createServer(app);
        const productPort = await listen(product);
        try {
            const response = await request(
                productPort,
                `/exports/flight?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}&filter=Veterans`
            );
            expect(response.status).to.equal(401);
            expect(calls.filter((call) => call.url.includes('/active_by_flight'))).to.deep.equal([]);
            expect(maxPersonDocs(calls)).to.equal(0);
        } finally {
            await close(product);
        }
    });

    it('stops a signed-in role without exports:read before any person document is read', async () => {
        const response = await request(
            port,
            `/exports/flight?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}&filter=Veterans`,
            { 'x-test-role': 'medical' }
        );
        expect(outcome(response)).to.deep.equal({
            status: 403,
            maxPersonDocs: 0,
            flightIds: [],
            text: JSON.stringify({
                message: 'Forbidden: requires permission exports:read',
                requiredPermission: 'exports:read'
            })
        });
    });

    it('rejects None for every roster filter before reading person documents', async () => {
        const results = [];
        for (const filter of ['Veterans', 'Guardians', 'All']) {
            calls.length = 0;
            const response = await request(
                port,
                `/exports/flight?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}&filter=${filter}`
            );
            const seen = outcome(response);
            results.push({
                filter,
                status: seen.status,
                maxPersonDocs: seen.maxPersonDocs,
                flightIds: seen.flightIds,
                containsUnassignedVeteran: seen.text.includes('none-v-0'),
                containsUnassignedGuardian: seen.text.includes('none-g-0')
            });
        }
        expect(results).to.deep.equal(['Veterans', 'Guardians', 'All'].map((filter) => ({
            filter,
            status: 404,
            maxPersonDocs: 0,
            flightIds: [],
            containsUnassignedVeteran: false,
            containsUnassignedGuardian: false
        })));
    });

    it('rejects None for the call-center export before reading person documents', async () => {
        const response = await request(
            port,
            `/exports/callcenterfollowup?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}`
        );
        const seen = outcome(response);
        expect({
            status: seen.status,
            maxPersonDocs: seen.maxPersonDocs,
            flightIds: seen.flightIds,
            containsUnassignedVeteran: seen.text.includes(`none-v-${UNASSIGNED_VETERANS - 1}`),
            containsUnassignedGuardian: seen.text.includes('none-g-0')
        }).to.deep.equal({
            status: 404,
            maxPersonDocs: 0,
            flightIds: [],
            containsUnassignedVeteran: false,
            containsUnassignedGuardian: false
        });
        expect(seen.text).to.equal(JSON.stringify({ error: 'Flight not found' }));
    });

    it('rejects None again on a second request without reading person documents', async () => {
        const first = await request(
            port,
            `/exports/flight?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}&filter=Veterans`
        );
        const firstSeen = outcome(first);
        calls.length = 0;
        const second = await request(
            port,
            `/exports/callcenterfollowup?flightName=${encodeURIComponent(UNASSIGNED_FLIGHT_NAME)}`
        );
        const secondSeen = outcome(second);
        expect([
            { status: firstSeen.status, maxPersonDocs: firstSeen.maxPersonDocs },
            { status: secondSeen.status, maxPersonDocs: secondSeen.maxPersonDocs }
        ]).to.deep.equal([
            { status: 404, maxPersonDocs: 0 },
            { status: 404, maxPersonDocs: 0 }
        ]);
    });

    it('rejects a flight id that has people but no flight document', async () => {
        const response = await request(
            port,
            `/exports/flight?flightName=${encodeURIComponent(RETIRED)}&filter=Veterans`
        );
        const seen = outcome(response);
        expect({
            status: seen.status,
            maxPersonDocs: seen.maxPersonDocs,
            flightIds: seen.flightIds,
            containsRetired: seen.text.includes('retired-v-0')
        }).to.deep.equal({
            status: 404,
            maxPersonDocs: 0,
            flightIds: [],
            containsRetired: false
        });
    });

    it('rejects a prefix of an existing flight without loading that flight', async () => {
        const response = await request(port, '/exports/flight?flightName=SSHF&filter=All');
        const seen = outcome(response);
        expect({
            status: seen.status,
            maxPersonDocs: seen.maxPersonDocs,
            flightIds: seen.flightIds,
            containsApril: seen.text.includes('apr-v-0'),
            containsOverflow: seen.text.includes('overflow-v-0')
        }).to.deep.equal({
            status: 404,
            maxPersonDocs: 0,
            flightIds: [],
            containsApril: false,
            containsOverflow: false
        });
    });

    it('pages an existing flight roster and does not load other flight ids', async () => {
        const cases = [
            { filter: 'Veterans', path: `/exports/flight?flightName=${encodeURIComponent(`  ${APR}  `)}&filter=Veterans` },
            { filter: 'Guardians', path: `/exports/flight?flightName=${encodeURIComponent(APR)}&filter=Guardians` },
            { filter: 'All', path: `/exports/flight?flightName=${encodeURIComponent(APR)}&filter=All` },
            { filter: 'call-center', path: `/exports/callcenterfollowup?flightName=${encodeURIComponent(APR)}` }
        ];
        const results = [];
        for (const item of cases) {
            calls.length = 0;
            const response = await request(port, item.path);
            const active = calls.filter((call) => call.url.includes('/active_by_flight'));
            const limits = active.map((call) => queryParams(call.url).get('limit'));
            const keys = active.map((call) => {
                const params = queryParams(call.url);
                return {
                    start: JSON.parse(params.get('startkey'))[0],
                    end: JSON.parse(params.get('endkey'))[0]
                };
            });
            results.push({
                filter: item.filter,
                status: response.status,
                maxPersonDocs: maxPersonDocs(calls),
                flightIds: loadedFlightIds(calls).sort(),
                requests: active.length,
                limits,
                keys,
                containsFirstVeteran: response.text.includes('apr-v-0'),
                containsLastVeteran: response.text.includes(`apr-v-${FLIGHT_VETERANS - 1}`),
                containsGuardian: response.text.includes('apr-g-0'),
                containsOverflow: response.text.includes('overflow-v-0'),
                containsUnassigned: response.text.includes('none-v-0')
            });
        }

        for (const result of results) {
            expect(result.status, result.filter).to.equal(200);
            expect(result.maxPersonDocs, result.filter).to.be.at.most(PAGE);
            expect(result.flightIds, result.filter).to.deep.equal([APR]);
            expect(result.requests, result.filter).to.be.at.least(1);
            expect(result.keys, result.filter).to.satisfy((rows) => rows.every((row) => row.start === APR && row.end === APR));
            for (const limit of result.limits) {
                const parsed = Number(limit);
                expect(Number.isInteger(parsed), `${result.filter} limit ${limit}`).to.equal(true);
                expect(parsed, result.filter).to.be.at.least(1);
                expect(parsed, result.filter).to.be.at.most(PAGE);
            }
            expect(result.containsOverflow, result.filter).to.equal(false);
            expect(result.containsUnassigned, result.filter).to.equal(false);
        }

        const veterans = results.find((result) => result.filter === 'Veterans');
        expect(veterans.requests).to.be.at.least(2);
        expect(veterans.containsFirstVeteran).to.equal(true);
        expect(veterans.containsLastVeteran).to.equal(true);
        expect(veterans.containsGuardian).to.equal(false);

        const guardians = results.find((result) => result.filter === 'Guardians');
        expect(guardians.containsGuardian).to.equal(true);
        expect(guardians.containsFirstVeteran).to.equal(false);

        const all = results.find((result) => result.filter === 'All');
        expect(all.requests).to.be.at.least(2);
        expect(all.containsFirstVeteran).to.equal(true);
        expect(all.containsLastVeteran).to.equal(true);
        expect(all.containsGuardian).to.equal(true);

        const callCenter = results.find((result) => result.filter === 'call-center');
        expect(callCenter.requests).to.be.at.least(2);
        expect(callCenter.containsFirstVeteran).to.equal(true);
        expect(callCenter.containsLastVeteran).to.equal(true);
        expect(callCenter.containsGuardian).to.equal(true);
    });
});
