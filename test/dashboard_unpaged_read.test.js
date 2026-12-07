/**
 * GET /dashboard must not parse an unbounded set of full documents.
 *
 * A signed-in user with records:read calls the home dashboard. The handler
 * asks CouchDB for waitlist_veterans and, for each open flight, flight_pairings.
 * Those requests use include_docs and no limit. CouchDB then returns every
 * matching row up to its default view limit, and the API parses the whole
 * JSON body before it counts.
 *
 * These tests fail while that read is unbounded. They pass when one dashboard
 * build parses at most MAX_PAGE_LIMIT full documents from the waitlist view
 * and at most MAX_PAGE_LIMIT full documents from flight_pairings, including
 * the build that runs again after the 60 second cache expires. A reduced or
 * index-only query passes because it has no full documents. Paging through
 * every document in one build still fails.
 *
 * The CouchDB stand-in follows Apache CouchDB 3.4.3 (this repository does not
 * pin a server version): couch_mrview.hrl sets the default mrargs.limit to
 * MAX_VIEW_LIMIT (16#10000000), couch_mrview_http.erl parse_params sets limit
 * and include_docs only when those query keys are present, couch_mrview_util.erl
 * apply_limit keeps that default, and couch_mrview.erl map_fold emits one row
 * per index entry until the limit, attaching the document only when
 * include_docs is true (couch_mrview_util.erl maybe_load_doc).
 *
 * The API uses Node's fetch. Node 22.23.5 bundles undici 6.29.1, whose
 * Response.json fully reads the body and JSON.parses it. The handler awaits
 * that result, so a completed dashboard response means the body was parsed.
 *
 * Not covered here, same missing limit on a different route:
 * - routes/exports.js viewCsvExport (active_by_flight, include_docs, one flight)
 * - routes/flight-assignments.js waitlist_veteran_groups include_docs read
 *   inside addVeteransToFlight (flights:manage)
 * GET /flights and readExactView already send a limit (500).
 */
import http from 'node:http';
import express from 'express';
import { expect } from 'chai';
import { MAX_PAGE_LIMIT } from '../models/page_limit.js';
import { DASHBOARD_CACHE_TTL_MS, clearDashboardCache } from '../models/dashboard.js';
import { getDashboard } from '../routes/dashboard.js';
import { requirePermission } from '../utils/auth.js';
import { createAuthenticator } from '../utils/authenticate.js';

const COUCH_MAX_VIEW_LIMIT = 0x10000000;
const ROWS_BEYOND_CAP = 40;
const ROW_COUNT = MAX_PAGE_LIMIT + ROWS_BEYOND_CAP;
const OPEN_FLIGHT = 'Open-Flight';
const DB_NAME = 'logistics';
const PLACEHOLDER_COOKIE = 'AuthSession=placeholder';

function veteranDoc(index) {
    return {
        _id: `vet-${index}`,
        _rev: '1-placeholder',
        type: 'Veteran',
        vet_type: index % 2 === 0 ? 'WWII' : 'Korea',
        flight: { id: 'None', status: 'Active', group: '' },
        app_date: '2020-01-15',
        note: `record-${index}`
    };
}

function pairingDoc(index) {
    return {
        _id: `pair-${index}`,
        _rev: '1-placeholder',
        type: 'Veteran',
        vet_type: 'WWII',
        flight: { id: OPEN_FLIGHT, status: 'Active', seat: '', confirmed_date: '' },
        note: `pairing-${index}`
    };
}

function flightDoc(name, completed) {
    return {
        _id: `flight-${name}`,
        _rev: '1-placeholder',
        type: 'Flight',
        name,
        flight_date: completed ? '2020-01-01' : '2026-11-07',
        capacity: 20,
        completed
    };
}

function indexRows() {
    const waitlist = [];
    const pairings = [];
    for (let index = 0; index < ROW_COUNT; index += 1) {
        const veteran = veteranDoc(index);
        waitlist.push({
            id: veteran._id,
            key: `1-2020-01-15-${index}`,
            value: '',
            doc: veteran
        });
        const person = pairingDoc(index);
        pairings.push({
            id: person._id,
            key: [OPEN_FLIGHT, person._id],
            value: 'Veteran',
            doc: person
        });
    }
    const openFlight = flightDoc(OPEN_FLIGHT, false);
    const closedFlight = flightDoc('Closed-Flight', true);
    const flights = [openFlight, closedFlight].map((doc) => ({
        id: doc._id,
        key: doc.flight_date,
        value: null,
        doc
    }));
    return { waitlist, pairings, flights };
}

function compareKeys(left, right) {
    const leftParts = Array.isArray(left) ? left : [left];
    const rightParts = Array.isArray(right) ? right : [right];
    const length = Math.max(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
        if (index >= leftParts.length) {
            return -1;
        }
        if (index >= rightParts.length) {
            return 1;
        }
        if (leftParts[index] < rightParts[index]) {
            return -1;
        }
        if (leftParts[index] > rightParts[index]) {
            return 1;
        }
    }
    return 0;
}

/**
 * One view response, using the CouchDB 3.4.3 rules cited above.
 * @param {string} url
 * @param {Array<{ id: string, key: unknown, value: unknown, doc: object }>} rows
 */
function couchViewResponse(url, rows) {
    const parsed = new URL(url, 'http://127.0.0.1');
    const limitRaw = parsed.searchParams.get('limit');
    const skipRaw = parsed.searchParams.get('skip');
    const limit = limitRaw === null ? COUCH_MAX_VIEW_LIMIT : Number(limitRaw);
    const skip = skipRaw === null ? 0 : Number(skipRaw);
    const includeDocs = parsed.searchParams.get('include_docs') === 'true';
    const reduceRaw = parsed.searchParams.get('reduce');
    const reduce = reduceRaw === 'true' || reduceRaw === '_count';

    if (!Number.isInteger(limit) || limit < 0 || limit > COUCH_MAX_VIEW_LIMIT) {
        return {
            status: 400,
            fullDocs: 0,
            body: {
                error: 'query_parse_error',
                reason: `Limit is too large, must not exceed ${COUCH_MAX_VIEW_LIMIT}`
            }
        };
    }
    if (!Number.isInteger(skip) || skip < 0) {
        return {
            status: 400,
            fullDocs: 0,
            body: { error: 'query_parse_error', reason: 'Invalid value for positive integer: skip' }
        };
    }
    if (reduce && includeDocs) {
        return {
            status: 400,
            fullDocs: 0,
            body: { error: 'query_parse_error', reason: '`include_docs` is invalid for reduce' }
        };
    }

    const startRaw = parsed.searchParams.get('startkey');
    const endRaw = parsed.searchParams.get('endkey');
    const startKey = startRaw === null ? null : JSON.parse(startRaw);
    const endKey = endRaw === null ? null : JSON.parse(endRaw);
    let selected = rows.filter((row) => {
        if (startKey !== null && compareKeys(row.key, startKey) < 0) {
            return false;
        }
        if (endKey !== null && compareKeys(row.key, endKey) > 0) {
            return false;
        }
        return true;
    });
    if (parsed.searchParams.get('descending') === 'true') {
        selected = selected.slice().reverse();
    }

    if (reduce) {
        return {
            status: 200,
            fullDocs: 0,
            body: {
                rows: [{ key: null, value: selected.length }]
            }
        };
    }

    let remainingSkip = skip;
    const emitted = [];
    let fullDocs = 0;
    for (const row of selected) {
        if (remainingSkip > 0) {
            remainingSkip -= 1;
            continue;
        }
        if (emitted.length >= limit) {
            break;
        }
        const viewRow = { id: row.id, key: row.key, value: row.value };
        if (includeDocs) {
            viewRow.doc = row.doc;
            fullDocs += 1;
        }
        emitted.push(viewRow);
    }

    return {
        status: 200,
        fullDocs,
        body: {
            total_rows: rows.length,
            offset: Math.min(skip, rows.length),
            rows: emitted
        }
    };
}

function viewName(url) {
    const match = String(url).match(/\/_view\/([^?]+)/);
    return match ? decodeURIComponent(match[1]) : '';
}

function startCouch(datasets) {
    const calls = [];
    const server = http.createServer((req, res) => {
        const url = req.url || '/';
        const name = viewName(url);
        const dataset = datasets[name];
        if (!dataset) {
            const body = JSON.stringify({ error: 'not_found', reason: 'missing view' });
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(body);
            calls.push({ url, view: name, status: 404, fullDocs: 0, bytes: Buffer.byteLength(body) });
            return;
        }
        const result = couchViewResponse(url, dataset);
        const body = JSON.stringify(result.body);
        res.writeHead(result.status, { 'Content-Type': 'application/json' });
        res.end(body);
        calls.push({
            url,
            view: name,
            status: result.status,
            fullDocs: result.fullDocs,
            bytes: Buffer.byteLength(body)
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({
                port,
                calls,
                close() {
                    return new Promise((done) => {
                        server.close(done);
                    });
                }
            });
        });
    });
}

function fullDocsFor(calls, view) {
    return calls
        .filter((call) => call.view === view)
        .reduce((sum, call) => sum + call.fullDocs, 0);
}

async function listen(app) {
    const server = http.createServer(app);
    await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    return {
        port,
        close() {
            return new Promise((resolve) => {
                server.close(resolve);
            });
        }
    };
}

async function request(port, path, { headers } = {}) {
    const response = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path, headers }, resolve);
        req.on('error', reject);
    });
    const chunks = [];
    for await (const chunk of response) {
        chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return {
        status: response.statusCode,
        body: text.length > 0 ? JSON.parse(text) : null
    };
}

function dashboardApp(clock, permissions) {
    const app = express();
    app.get('/dashboard', (req, res, next) => {
        req.user = {
            email: 'reader@example.com',
            permissions
        };
        req.dbCookie = PLACEHOLDER_COOKIE;
        req.dashboardNow = () => clock.now;
        next();
    }, requirePermission('records:read'), getDashboard);
    return app;
}

describe('GET /dashboard unpaged full-document reads', () => {
    const originalEnv = {};
    const datasets = indexRows();
    let couch;
    let api;
    let clock;

    before(async () => {
        couch = await startCouch({
            waitlist_veterans: datasets.waitlist,
            flight_pairings: datasets.pairings,
            flights: datasets.flights
        });
        for (const key of ['DB_URL', 'DB_NAME', 'K_SERVICE']) {
            originalEnv[key] = process.env[key];
        }
        process.env.DB_URL = `http://127.0.0.1:${couch.port}`;
        process.env.DB_NAME = DB_NAME;
        process.env.K_SERVICE = 'sshf-api-test';
    });

    after(async () => {
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
        clearDashboardCache();
        if (api) {
            await api.close();
        }
        if (couch) {
            await couch.close();
        }
    });

    beforeEach(async () => {
        clearDashboardCache();
        couch.calls.length = 0;
        clock = { now: Date.parse('2026-06-01T00:00:00.000Z') };
        if (api) {
            await api.close();
        }
        api = await listen(dashboardApp(clock, ['records:read']));
    });

    async function getDashboardResponse() {
        const before = couch.calls.length;
        const result = await request(api.port, '/dashboard');
        return {
            result,
            calls: couch.calls.slice(before)
        };
    }

    it('does not parse more than one page of full waitlist veteran documents', async () => {
        const { result, calls } = await getDashboardResponse();

        expect(result.status, JSON.stringify(result.body)).to.equal(200);
        const waitlistCalls = calls.filter((call) => call.view === 'waitlist_veterans');
        expect(waitlistCalls, 'waitlist view was not read').to.not.be.empty;
        const fullDocs = fullDocsFor(calls, 'waitlist_veterans');
        expect(fullDocs, waitlistCalls.map((call) => call.url).join(' ')).to.be.at.most(MAX_PAGE_LIMIT);
        expect(result.body.waitlist.veterans).to.be.an('object');
    });

    it('does not parse more than one page of full flight pairing documents', async () => {
        const { result, calls } = await getDashboardResponse();

        expect(result.status, JSON.stringify(result.body)).to.equal(200);
        const pairingCalls = calls.filter((call) => call.view === 'flight_pairings');
        expect(pairingCalls, 'flight_pairings was not read').to.not.be.empty;
        const fullDocs = fullDocsFor(calls, 'flight_pairings');
        expect(fullDocs, pairingCalls.map((call) => call.url).join(' ')).to.be.at.most(MAX_PAGE_LIMIT);
    });

    it('stays within that page after the dashboard cache expires', async () => {
        const first = await getDashboardResponse();
        expect(first.result.status).to.equal(200);

        clock.now += DASHBOARD_CACHE_TTL_MS;
        const second = await getDashboardResponse();

        expect(second.result.status, JSON.stringify(second.result.body)).to.equal(200);
        expect(second.calls.some((call) => call.view === 'waitlist_veterans')).to.equal(true);
        expect(fullDocsFor(second.calls, 'waitlist_veterans')).to.be.at.most(MAX_PAGE_LIMIT);
        expect(fullDocsFor(second.calls, 'flight_pairings')).to.be.at.most(MAX_PAGE_LIMIT);
    });

    it('does not read the database for a signed-in user without records:read', async () => {
        await api.close();
        api = await listen(dashboardApp(clock, []));
        const before = couch.calls.length;
        const result = await request(api.port, '/dashboard');

        expect(result.status).to.equal(403);
        expect(result.body.message).to.equal('Forbidden: Account not permitted');
        expect(couch.calls.length).to.equal(before);
    });

    it('does not read the database when the caller has no bearer token', async () => {
        const authenticate = createAuthenticator({
            getTokenInfo: async () => {
                throw new Error('token introspection must not run without a bearer token');
            },
            getUserInfo: async () => {
                throw new Error('user info must not run without a bearer token');
            },
            getGroupMemberships: async () => {
                throw new Error('group lookup must not run without a bearer token');
            },
            cache: {
                get() {
                    return undefined;
                },
                set() {}
            }
        });
        const app = express();
        app.get('/dashboard', authenticate, requirePermission('records:read'), (req, res, next) => {
            req.dbCookie = PLACEHOLDER_COOKIE;
            req.dashboardNow = () => clock.now;
            next();
        }, getDashboard);
        await api.close();
        api = await listen(app);

        const before = couch.calls.length;
        const result = await request(api.port, '/dashboard');

        expect(result.status).to.equal(401);
        expect(result.body.message).to.equal('Unauthorized: No Bearer token provided');
        expect(couch.calls.length).to.equal(before);
    });
});
