import { expect } from 'chai';
import express from 'express';
import { app } from '../index.js';
import { QueryRequest } from '../models/query_request.js';
import { MAX_PAGE_LIMIT, MAX_PAGE_OFFSET } from '../models/page_limit.js';
import { PHONE_FETCH_LIMIT, SearchRequest } from '../models/search_request.js';
import { RecentActivityRequest } from '../models/recent_activity_request.js';
import { UnpairedVeteranRequest } from '../models/unpaired_veteran_request.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { getSearch } from '../routes/search.js';
import { searchUnpairedVeterans } from '../routes/veterans.js';
import { getWaitlist } from '../routes/waitlist.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { requirePermission } from '../utils/auth.js';
import { permissionsForRoles } from '../utils/permissions.js';

const nativeFetch = global.fetch.bind(global);
const PAGE_MAX = QueryRequest.MAX_LIMIT;
const VIEW_PAGE_MAX = MAX_PAGE_LIMIT;
const SEARCH_DEFAULT = new SearchRequest().limit;
const UNPAIRED_DEFAULT = new UnpairedVeteranRequest().limit;
const WAITLIST_DEFAULT = new WaitlistRequest({ type: 'veterans' }).limit;
const WAITLIST_VIEW_LIMIT = 10000;
const ACTIVITY_DEFAULT = new RecentActivityRequest({ type: 'modified' }).limit;
const OVERSIZED_LIMIT = '10000000';
const ROWS_ABOVE_MAX = PAGE_MAX + 20;

/**
 * Query object Express produces for this search string.
 * The product app uses the extended parser (qs), same as a fresh express().
 * @param {string} search
 * @returns {Promise<Object>}
 */
function expressQuery(search) {
    const probe = express();
    let captured;
    probe.get('/probe', (req, res) => {
        captured = req.query;
        res.end();
    });

    return new Promise((resolve, reject) => {
        const server = probe.listen(0, '127.0.0.1', async () => {
            try {
                const { port } = server.address();
                const response = await nativeFetch(`http://127.0.0.1:${port}/probe?${search}`);
                if (!response.ok) {
                    throw new Error(`query probe failed with status ${response.status}`);
                }
                resolve(captured);
            } catch (error) {
                reject(error);
            } finally {
                server.close();
            }
        });
        server.on('error', reject);
    });
}

function restoreEnv(name, previous) {
    if (previous === undefined) {
        delete process.env[name];
    } else {
        process.env[name] = previous;
    }
}

async function asCloudRun(run) {
    const previousService = process.env.K_SERVICE;
    const previousOverride = process.env.AUTHZ_DEV_OVERRIDE_ROLES;
    process.env.K_SERVICE = 'sshf-api';
    delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
    try {
        return await run();
    } finally {
        restoreEnv('K_SERVICE', previousService);
        restoreEnv('AUTHZ_DEV_OVERRIDE_ROLES', previousOverride);
    }
}

function reader() {
    return {
        email: 'reader@example.com',
        permissions: permissionsForRoles(['READ'])
    };
}

function jsonSink() {
    return {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            if (this.statusCode == null) {
                this.statusCode = 200;
            }
            return this;
        }
    };
}

function expectRecordsReadAllows(req) {
    const res = jsonSink();
    let allowed = false;
    requirePermission('records:read')(req, res, () => {
        allowed = true;
    });
    expect(allowed, 'records:read caller reaches the handler').to.equal(true);
    expect(res.statusCode).to.equal(null);
}

function expectRecordsReadDenies(user) {
    const res = jsonSink();
    let allowed = false;
    requirePermission('records:read')({ user }, res, () => {
        allowed = true;
    });
    expect(allowed).to.equal(false);
    expect(res.statusCode).to.equal(403);
}

function mountedHandlers(path) {
    const layer = app._router.stack.find((entry) => (
        entry.route
        && entry.route.path === path
        && entry.route.methods.get
    ));
    expect(layer, `GET ${path} is mounted`).to.exist;
    return layer.route.stack.map((entry) => entry.handle);
}

function expectReaderRoute(path, handlerName) {
    const handlers = mountedHandlers(path);
    expect(handlers.map((handler) => handler.name)).to.deep.equal([
        'authenticate',
        'requirePermission',
        'session',
        handlerName
    ]);
    expect(handlers[1].requiredPermissions).to.deep.equal(['records:read']);
}

function queryParamsFrom(url) {
    return new URLSearchParams(String(url).slice(String(url).indexOf('?') + 1));
}

function expectBoundedLimit(params, max = PAGE_MAX) {
    const raw = params.get('limit');
    expect(raw, 'CouchDB limit parameter').to.match(/^[1-9][0-9]*$/);
    const value = Number(raw);
    expect(value).to.be.at.least(1);
    expect(value).to.be.at.most(max);
    return value;
}

function expectClampedLimit(params, exact, max = PAGE_MAX) {
    expect(expectBoundedLimit(params, max)).to.equal(exact);
}

function expectBoundedSkip(params) {
    const raw = params.get('skip');
    if (raw == null) {
        return 0;
    }
    expect(raw, 'CouchDB skip parameter').to.match(/^[0-9]+$/);
    const value = Number(raw);
    expect(value).to.be.at.least(0);
    expect(value).to.be.at.most(MAX_PAGE_OFFSET);
    return value;
}

function expectClampedSkip(params, exact) {
    expect(expectBoundedSkip(params)).to.equal(exact);
}

/**
 * Body whose json() call has to pull every byte. Tracks that read.
 * @param {Object} body
 */
function jsonBody(body) {
    const encoded = Buffer.from(JSON.stringify(body));
    let read = 0;
    const stream = new ReadableStream({
        pull(controller) {
            if (read >= encoded.length) {
                controller.close();
                return;
            }
            controller.enqueue(encoded.subarray(read));
            read = encoded.length;
        }
    });
    return {
        response: new Response(stream, {
            status: 200,
            headers: { 'content-type': 'application/json' }
        }),
        bytesRead: () => read,
        byteLength: encoded.length
    };
}

function installFetch(body) {
    const delivered = jsonBody(body);
    const calls = [];
    global.fetch = async (url, options) => {
        calls.push({ url, options });
        return delivered.response;
    };
    return { delivered, calls };
}

function searchRows(count) {
    return Array.from({ length: count }, (_, index) => ({
        id: `person-${index}`,
        key: [''],
        value: {
            type: 'Veteran',
            name: `Person ${index}`,
            phone: '217-555-0100',
            city: 'Springfield, IL',
            appdate: '2024-01-01',
            flight: 'None',
            status: 'Active',
            pairing: 'None',
            pairingId: ''
        }
    }));
}

function searchResultBody(count) {
    return {
        total_rows: count,
        offset: 0,
        rows: searchRows(count)
    };
}

async function runReaderHandler(search, handler, body) {
    return asCloudRun(async () => {
        const query = await expressQuery(search);
        const req = {
            query,
            user: reader(),
            dbCookie: 'session-cookie'
        };
        expect(req.user.permissions).to.include('records:read');
        expectRecordsReadAllows(req);
        const installed = installFetch(body);
        const res = jsonSink();
        await handler(req, res, () => {});
        expect(res.statusCode).to.equal(200);
        expect(installed.calls).to.have.lengthOf(1);
        expect(installed.delivered.bytesRead()).to.equal(installed.delivered.byteLength);
        return {
            query,
            res,
            params: queryParamsFrom(installed.calls[0].url),
            url: installed.calls[0].url
        };
    });
}

function waitlistViewRow(index) {
    return {
        id: `wait-${index}`,
        key: `4-2024-01-${index}`,
        value: {
            last: `Person${index}`,
            vet_type: 'WWII',
            status: 'Active',
            group: ''
        }
    };
}

function waitlistDoc(id) {
    return {
        _id: id,
        type: 'Veteran',
        name: { first: 'Ada', last: id }
    };
}

async function runWaitlistHandler(search, rowCount) {
    return asCloudRun(async () => {
        const query = await expressQuery(search);
        const req = {
            query,
            user: reader(),
            dbCookie: 'session-cookie'
        };
        expectRecordsReadAllows(req);
        const calls = [];
        const viewBody = {
            rows: Array.from({ length: rowCount }, (_, index) => waitlistViewRow(index))
        };
        global.fetch = async (url, options = {}) => {
            calls.push({ url, options });
            if (String(url).includes('/_all_docs')) {
                const keys = JSON.parse(options.body).keys;
                return new Response(JSON.stringify({
                    rows: keys.map((key) => ({
                        id: key,
                        key,
                        doc: waitlistDoc(key)
                    }))
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response(JSON.stringify(viewBody), {
                status: 200,
                headers: { 'content-type': 'application/json' }
            });
        };
        const res = jsonSink();
        await getWaitlist(req, res, () => {});
        expect(res.statusCode).to.equal(200);
        expect(res.body).to.be.an('object');
        expect(res.body.rows).to.be.an('array');
        const viewCall = calls.find((call) => String(call.url).includes('/_view/'));
        expect(viewCall, 'view request').to.exist;
        return {
            query,
            res,
            params: queryParamsFrom(viewCall.url),
            url: viewCall.url,
            calls,
            body: res.body
        };
    });
}

describe('caller-controlled CouchDB page size', () => {
    afterEach(() => {
        delete global.fetch;
    });

    it('parses query strings with the extended parser the product app uses', () => {
        expect(app.get('query parser')).to.equal('extended');
        expect(express().get('query parser')).to.equal(app.get('query parser'));
    });

    describe('GET /search', () => {
        const wideEnd = JSON.stringify(['*', '\ufff0']);

        function installSearchFetch(listBody, countValue = listBody.rows.length) {
            const listDelivered = jsonBody(listBody);
            const countDelivered = jsonBody({ rows: [{ value: countValue }] });
            const calls = [];
            global.fetch = async (url, options) => {
                calls.push({ url, options });
                const reduce = queryParamsFrom(url).get('reduce');
                return reduce === 'true' ? countDelivered.response : listDelivered.response;
            };
            return { calls, listDelivered };
        }

        async function runSearchHandler(search, rowCount) {
            return asCloudRun(async () => {
                const query = await expressQuery(search);
                const req = {
                    query,
                    user: reader(),
                    dbCookie: 'session-cookie'
                };
                expectRecordsReadAllows(req);
                const listBody = searchResultBody(rowCount);
                const installed = installSearchFetch(listBody);
                const res = jsonSink();
                await getSearch(req, res, () => {});
                expect(res.statusCode).to.equal(200);
                const listCall = installed.calls.find((call) => queryParamsFrom(call.url).get('reduce') !== 'true');
                expect(listCall, 'list read').to.be.an('object');
                expect(installed.calls.length).to.be.at.least(1);
                expect(installed.listDelivered.bytesRead()).to.equal(installed.listDelivered.byteLength);
                return {
                    query,
                    res,
                    params: queryParamsFrom(listCall.url),
                    url: listCall.url,
                    calls: installed.calls
                };
            });
        }

        it('is authenticate, records:read, database session, then getSearch', () => {
            expectReaderRoute('/search', 'getSearch');
        });

        it('rejects a signed-in user who does not have records:read when the Cloud Run gate is closed', async () => {
            await asCloudRun(async () => {
                expectRecordsReadDenies({ permissions: permissionsForRoles(['REVIEW']) });
                expectRecordsReadDenies({ permissions: [] });
            });
        });

        it('sends an oversized empty-name scan of all_by_type_and_name with a limit of at most the query maximum', async () => {
            const result = await runSearchHandler(
                `lastname=&status=All&flight=All&limit=${OVERSIZED_LIMIT}`,
                ROWS_ABOVE_MAX
            );

            expect(result.query.limit).to.equal(OVERSIZED_LIMIT);
            expect(result.url).to.include('/_design/basic/_view/all_by_type_and_name?');
            expect(result.params.get('startkey')).to.equal(JSON.stringify(['*', '']));
            expect(result.params.get('endkey')).to.equal(wideEnd);
            expect(result.params.get('descending')).to.equal('false');
            expectClampedLimit(result.params, PAGE_MAX + 1, PAGE_MAX + 1);
        });

        it('falls back to the default page size when limit is not numeric', async () => {
            const result = await runSearchHandler(
                'lastname=&status=All&flight=All&limit=abc',
                1
            );

            expect(result.query.limit).to.equal('abc');
            expect(result.url).to.include('/_design/basic/_view/all_by_type_and_name?');
            expectClampedLimit(result.params, SEARCH_DEFAULT + 1, PAGE_MAX + 1);
        });

        it('falls back to the default page size when limit is repeated', async () => {
            const result = await runSearchHandler(
                `lastname=&status=All&flight=All&limit=100&limit=${OVERSIZED_LIMIT}`,
                1
            );

            expect(result.query.limit).to.deep.equal(['100', OVERSIZED_LIMIT]);
            expectBoundedLimit(result.params, PAGE_MAX + 1);
        });

        it('clamps a padded oversized limit and does not forward scientific notation', async () => {
            const padded = await runSearchHandler(
                'lastname=&status=All&flight=All&limit=%2010000000%20',
                1
            );
            expect(padded.query.limit).to.equal(' 10000000 ');
            expectClampedLimit(padded.params, PAGE_MAX + 1, PAGE_MAX + 1);

            const scientific = await runSearchHandler(
                'lastname=&status=All&flight=All&limit=1e7',
                1
            );
            expect(scientific.query.limit).to.equal('1e7');
            expectBoundedLimit(scientific.params, PAGE_MAX + 1);
        });

        it(`clamps limit 101 to ${PAGE_MAX} while the list read requests ${PAGE_MAX + 1} rows`, async () => {
            const result = await runSearchHandler(
                'lastname=Smith&status=Active&flight=All&limit=101',
                1
            );

            expect(result.query.limit).to.equal('101');
            expectClampedLimit(result.params, PAGE_MAX + 1, PAGE_MAX + 1);
        });

        it('keeps an in-range limit and still reads every returned row', async () => {
            const result = await runSearchHandler(
                'lastname=Smith&status=Active&flight=All&limit=40',
                2
            );

            expect(result.url).to.include('/_design/basic/_view/all_by_status_type_and_name?');
            expect(result.params.get('startkey')).to.equal(JSON.stringify(['Active', '*', 'smith']));
            expect(result.params.get('endkey')).to.equal(JSON.stringify(['Active', '*', 'smith\ufff0']));
            expectClampedLimit(result.params, 41, PAGE_MAX + 1);
            expect(result.res.body.rows.map((row) => row.id)).to.deep.equal(['person-0', 'person-1']);
        });

        it('uses the default page size when limit is omitted', async () => {
            const result = await runSearchHandler(
                'lastname=&status=All&flight=All',
                1
            );

            expect(result.query.limit).to.equal(undefined);
            expectClampedLimit(result.params, SEARCH_DEFAULT + 1, PAGE_MAX + 1);
        });

        it('clamps an oversized status-and-name search', async () => {
            const result = await runSearchHandler(
                `lastname=Sm&status=Active&flight=SSHF-Nov2024&limit=${OVERSIZED_LIMIT}`,
                1
            );

            expect(result.url).to.include('/_design/basic/_view/all_by_status_type_and_name?');
            expect(result.params.get('endkey')).to.equal(JSON.stringify(['Active', '*', 'sm\ufff0']));
            expectClampedLimit(result.params, PAGE_MAX + 1, PAGE_MAX + 1);
        });

        it('clamps an oversized flight-and-name search', async () => {
            const result = await runSearchHandler(
                `lastname=&status=All&flight=SSHF-Nov2024&limit=${OVERSIZED_LIMIT}`,
                1
            );

            expect(result.url).to.include('/_design/basic/_view/all_by_flight_type_and_name?');
            expect(result.params.get('startkey')).to.equal(JSON.stringify(['SSHF-Nov2024', '*', '']));
            expect(result.params.get('endkey')).to.equal(JSON.stringify(['SSHF-Nov2024', '*', '\ufff0']));
            expectClampedLimit(result.params, PAGE_MAX + 1, PAGE_MAX + 1);
        });

        it('clamps an oversized phone search with scoped 1000-row reads', async () => {
            await asCloudRun(async () => {
                const search = `phone_num=3125551212&status=All&flight=All&limit=${OVERSIZED_LIMIT}`;
                const query = await expressQuery(search);
                const req = {
                    query,
                    user: reader(),
                    dbCookie: 'session-cookie'
                };
                expectRecordsReadAllows(req);
                const calls = [];
                global.fetch = async (url, options) => {
                    calls.push({ url, options });
                    return jsonBody({ rows: [] }).response;
                };
                const res = jsonSink();
                await getSearch(req, res, () => {});
                expect(res.statusCode).to.equal(200);
                expect(calls).to.have.lengthOf(2);
                const params = queryParamsFrom(calls[0].url);
                expect(calls[0].url).to.include('/_design/basic/_view/all_by_scope_and_phone?');
                expect(params.get('startkey')).to.equal(JSON.stringify(['all', '', 'Veteran', 'prefix', '3125551212']));
                expect(params.get('endkey')).to.equal(JSON.stringify(['all', '', 'Veteran', 'prefix', '3125551212\ufff0']));
                expect(PHONE_FETCH_LIMIT).to.equal(1000);
                expect(params.get('limit')).to.equal('1000');
                expect(query.limit).to.equal(OVERSIZED_LIMIT);
                expect(res.body.rows).to.have.lengthOf(0);
            });
        });
    });

    describe('GET /veterans/search', () => {
        it('is authenticate, records:read, database session, then searchUnpairedVeterans', () => {
            expectReaderRoute('/veterans/search', 'searchUnpairedVeterans');
        });

        it('clamps an oversized empty-name scan of one status partition', async () => {
            const rows = Array.from({ length: ROWS_ABOVE_MAX }, (_, index) => ({
                id: `vet-${index}`,
                key: ['Active', ''],
                value: {
                    name: `Veteran ${index}`,
                    city: 'Chicago, IL',
                    flight: 'None',
                    prefs: ''
                }
            }));
            const result = await runReaderHandler(
                `paired=false&status=Active&lastname=&limit=${OVERSIZED_LIMIT}`,
                searchUnpairedVeterans,
                { total_rows: rows.length, offset: 0, rows }
            );

            expect(result.query.limit).to.equal(OVERSIZED_LIMIT);
            expect(result.url).to.include('/_design/basic/_view/unpaired_veterans_by_last_name?');
            expect(result.params.get('startkey')).to.equal(JSON.stringify(['Active', '']));
            expect(result.params.get('endkey')).to.equal(JSON.stringify(['Active', '\ufff0']));
            expectClampedLimit(result.params, PAGE_MAX);
        });

        it('falls back to the default page size when limit is not numeric', async () => {
            const result = await runReaderHandler(
                'paired=false&status=Active&lastname=&limit=abc',
                searchUnpairedVeterans,
                { total_rows: 0, offset: 0, rows: [] }
            );

            expectClampedLimit(result.params, UNPAIRED_DEFAULT);
        });

        it('keeps an in-range limit', async () => {
            const result = await runReaderHandler(
                'paired=false&status=Active&lastname=Smith&limit=40',
                searchUnpairedVeterans,
                { total_rows: 0, offset: 0, rows: [] }
            );

            expect(result.params.get('startkey')).to.equal(JSON.stringify(['Active', 'SMITH']));
            expectClampedLimit(result.params, 40);
        });
    });

    describe('GET /waitlist', () => {
        it('is authenticate, records:read, database session, then getWaitlist', () => {
            expectReaderRoute('/waitlist', 'getWaitlist');
        });

        it('clamps an oversized include_docs page', async () => {
            const result = await runWaitlistHandler(
                `type=veterans&offset=0&limit=${OVERSIZED_LIMIT}`,
                ROWS_ABOVE_MAX
            );

            expect(result.query.limit).to.equal(OVERSIZED_LIMIT);
            expect(result.url).to.include('/_design/basic/_view/waitlist_veterans?');
            expect(result.params.get('limit')).to.equal(String(WAITLIST_VIEW_LIMIT));
            expect(result.params.get('include_docs')).to.equal(null);
            expect(result.params.get('skip')).to.equal(null);
            expect(result.body.rows.length).to.be.at.most(VIEW_PAGE_MAX);
            expect(result.body.total_rows).to.equal(ROWS_ABOVE_MAX);
        });

        it('falls back to the default page size when limit is not numeric', async () => {
            const result = await runWaitlistHandler('type=guardians&limit=abc', ROWS_ABOVE_MAX);

            expect(result.url).to.include('/_design/basic/_view/waitlist_guardians?');
            expect(result.params.get('limit')).to.equal(String(WAITLIST_VIEW_LIMIT));
            expect(result.params.get('include_docs')).to.equal(null);
            expect(result.body.rows).to.have.length(WAITLIST_DEFAULT);
        });

        it('keeps an in-range limit', async () => {
            const result = await runWaitlistHandler('type=veterans&limit=40', 0);

            expect(result.params.get('limit')).to.equal(String(WAITLIST_VIEW_LIMIT));
            expect(result.body.rows).to.have.length(0);
        });

        it('forwards an in-range offset unchanged as CouchDB skip', async () => {
            const result = await runWaitlistHandler(
                'type=veterans&offset=1100&limit=20',
                0
            );

            expect(result.query.offset).to.equal('1100');
            expect(result.params.get('skip')).to.equal(null);
            expect(result.body.offset).to.equal(1100);
        });

        it(`clamps an oversized offset to ${MAX_PAGE_OFFSET}`, async () => {
            const result = await runWaitlistHandler(
                `type=veterans&offset=${MAX_PAGE_OFFSET + 1}&limit=20`,
                0
            );

            expect(result.query.offset).to.equal(String(MAX_PAGE_OFFSET + 1));
            expect(result.params.get('skip')).to.equal(null);
            expect(result.body.offset).to.equal(MAX_PAGE_OFFSET);
        });

        it('clamps limit 101 to 100', async () => {
            const result = await runWaitlistHandler('type=veterans&limit=101', ROWS_ABOVE_MAX);

            expect(result.query.limit).to.equal('101');
            expect(result.params.get('limit')).to.equal(String(WAITLIST_VIEW_LIMIT));
            expect(result.body.rows.length).to.equal(100);
        });

        it(`clamps limit ${VIEW_PAGE_MAX + 1} to ${VIEW_PAGE_MAX}`, async () => {
            const result = await runWaitlistHandler(
                `type=veterans&limit=${VIEW_PAGE_MAX + 1}`,
                ROWS_ABOVE_MAX
            );

            expect(result.query.limit).to.equal(String(VIEW_PAGE_MAX + 1));
            expect(result.params.get('limit')).to.equal(String(WAITLIST_VIEW_LIMIT));
            expect(result.body.rows.length).to.equal(VIEW_PAGE_MAX);
        });
    });

    describe('GET /recent-activity', () => {
        it('is authenticate, records:read, database session, then getRecentActivity', () => {
            expectReaderRoute('/recent-activity', 'getRecentActivity');
        });

        it('clamps an oversized descending activity page', async () => {
            const rows = Array.from({ length: ROWS_ABOVE_MAX }, (_, index) => ({
                id: `act-${index}`,
                key: index,
                value: {
                    type: 'modified',
                    name: `Person ${index}`,
                    city: 'Springfield, IL',
                    appdate: '2024-01-01',
                    recdate: '2024-02-01',
                    recby: 'staff@example.com',
                    change: 'updated'
                }
            }));
            const result = await runReaderHandler(
                `type=modified&limit=${OVERSIZED_LIMIT}`,
                getRecentActivity,
                { total_rows: rows.length, offset: 0, rows }
            );

            expect(result.query.limit).to.equal(OVERSIZED_LIMIT);
            expect(result.url).to.include('/_design/basic/_view/admin_recent_changes?');
            expect(result.params.get('descending')).to.equal('true');
            expectClampedLimit(result.params, VIEW_PAGE_MAX, VIEW_PAGE_MAX);
        });

        it('falls back to the default page size when limit is not numeric', async () => {
            const result = await runReaderHandler(
                'type=added&limit=abc',
                getRecentActivity,
                { total_rows: 0, offset: 0, rows: [] }
            );

            expect(result.url).to.include('/_design/basic/_view/admin_recent_additions?');
            expectClampedLimit(result.params, ACTIVITY_DEFAULT);
        });

        it('keeps an in-range limit', async () => {
            const result = await runReaderHandler(
                'type=modified&limit=40',
                getRecentActivity,
                { total_rows: 0, offset: 0, rows: [] }
            );

            expectClampedLimit(result.params, 40);
        });
    });
});
