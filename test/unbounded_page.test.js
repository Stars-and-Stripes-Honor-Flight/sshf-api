/**
 * Caller-controlled view pagination on GET /waitlist and GET /recent-activity
 * must stay within MAX_PAGE_LIMIT, while GET /search and GET /veterans/search
 * stay within QueryRequest.MAX_LIMIT. Requests must not ask CouchDB to skip
 * more than MAX_OFFSET rows.
 *
 * These tests fail while GET /waitlist, GET /recent-activity, GET /search
 * (non-phone), and GET /veterans/search forward the caller's limit and offset.
 * A fix passes them by clamping or rejecting before dbFetch. A rejection must
 * not call the database first. A successful response must not contain more
 * than the applicable page cap, and the CouchDB URL must not carry a larger limit or
 * skip, even if the handler looks the values up again after validating them.
 *
 * The CouchDB stand-in follows Apache CouchDB 3.4.3 (the product does not pin
 * a server version): parse_pos_int accepts the caller's limit and skip,
 * apply_limit allows a limit up to query_server_config.query_limit, which
 * defaults to MAX_VIEW_LIMIT (268435456), map_fold discards `skip` index rows
 * before loading documents, and include_docs attaches the full document.
 *
 * Not covered here, because the caller does not choose skip and limit:
 * - GET /search phone post-filter uses SearchRequest.PHONE_PREFILTER_FETCH_LIMIT
 * - GET /waitlist/veteran-groups always reads the whole view
 * - flight, export, and report views choose their own page size
 */
import http from 'node:http';
import express from 'express';
import { expect } from 'chai';
import { QueryRequest } from '../models/query_request.js';
import { MAX_PAGE_LIMIT, MAX_PAGE_OFFSET } from '../models/page_limit.js';
import { getWaitlist } from '../routes/waitlist.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { getSearch } from '../routes/search.js';
import { searchUnpairedVeterans } from '../routes/veterans.js';

const VIEW_PAGE_MAX = MAX_PAGE_LIMIT;
const QUERY_PAGE_MAX = QueryRequest.MAX_LIMIT;
const MAX_OFFSET = MAX_PAGE_OFFSET;
const COUCH_MAX_VIEW_LIMIT = 0x10000000;
const ROWS_AVAILABLE = VIEW_PAGE_MAX + 50;
const ATTACK_LIMIT = 5000000;
const ATTACK_OFFSET = 5000000;

const RECENT_ACTIVITY_TYPES = ['modified', 'added', 'call', 'flight', 'pairing'];

function personDoc(kind, index) {
    const id = `${kind}-${index}`;
    return {
        _id: id,
        _rev: '1-abc',
        type: kind === 'vet' ? 'Veteran' : 'Guardian',
        name: { first: 'Pat', last: `${kind}${index}` },
        address: {
            street: `${index} Main St`,
            city: 'Chicago',
            state: 'IL',
            zip: '60601'
        },
        medical: {
            limitations: 'walker',
            level: 'A',
            form: true
        },
        flight: { id: 'None', status: 'Active', group: '' },
        app_date: '2020-01-15',
        vet_type: 'WWII',
        veteran: { pairings: [] }
    };
}

function viewRows(kind) {
    const rows = [];
    for (let index = 0; index < ROWS_AVAILABLE; index += 1) {
        const doc = personDoc(kind, index);
        rows.push({
            id: doc._id,
            key: doc.app_date,
            value: kind === 'activity' || kind === 'search' || kind === 'unpaired'
                ? {
                    type: 'Veteran',
                    name: `${doc.name.first} ${doc.name.last}`,
                    phone: '312-555-0100',
                    city: 'Chicago, IL',
                    appdate: doc.app_date,
                    flight: 'None',
                    status: 'Active',
                    pairing: 'None',
                    pairingId: '',
                    prefs: '',
                    recdate: '2024-01-01T00:00:00Z',
                    recby: 'staff',
                    change: 'changed flight from: None to: None'
                }
                : (kind === 'vet'
                    ? {
                        last: doc.name.last,
                        vet_type: doc.vet_type || '',
                        status: doc.flight.status,
                        group: doc.flight.group || ''
                    }
                    : (kind === 'guard'
                        ? { last: doc.name.last, status: doc.flight.status }
                        : doc.flight.group)),
            doc
        });
    }
    return rows;
}

/**
 * View query behavior read from Apache CouchDB 3.4.3
 * couch_mrview_http.erl parse_pos_int / include_docs,
 * couch_mrview_util.erl apply_limit, and couch_mrview.erl map_fold.
 */
function couchViewResponse(url, rows) {
    const parsed = new URL(url, 'http://couch.invalid');
    const limitRaw = parsed.searchParams.get('limit');
    const skipRaw = parsed.searchParams.get('skip');
    const limit = limitRaw === null ? COUCH_MAX_VIEW_LIMIT : Number(limitRaw);
    const skip = skipRaw === null ? 0 : Number(skipRaw);
    const includeDocs = parsed.searchParams.get('include_docs') === 'true';

    if (!Number.isInteger(limit) || limit < 0 || limit > COUCH_MAX_VIEW_LIMIT) {
        return {
            status: 400,
            body: {
                error: 'query_parse_error',
                reason: `Limit is too large, must not exceed ${COUCH_MAX_VIEW_LIMIT}`
            }
        };
    }
    if (!Number.isInteger(skip) || skip < 0) {
        return {
            status: 400,
            body: { error: 'query_parse_error', reason: 'skip must be >= 0' }
        };
    }

    let remainingSkip = skip;
    const emitted = [];
    for (const row of rows) {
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
        }
        emitted.push(viewRow);
    }

    return {
        status: 200,
        body: {
            total_rows: rows.length,
            offset: Math.min(skip, rows.length),
            rows: emitted
        }
    };
}

function installCouch(rows) {
    const calls = [];
    global.fetch = async (url, options = {}) => {
        calls.push(String(url));
        if (String(url).includes('_all_docs')) {
            const keys = JSON.parse(options.body).keys;
            const emitted = keys.map((key) => {
                const row = rows.find((item) => item.id === key);
                return {
                    id: key,
                    key,
                    doc: row?.doc
                };
            });
            return new Response(JSON.stringify({ rows: emitted }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        }
        const result = couchViewResponse(url, rows);
        return new Response(JSON.stringify(result.body), {
            status: result.status,
            headers: { 'Content-Type': 'application/json' }
        });
    };
    return calls;
}

function readPage(url) {
    const parsed = new URL(url, 'http://couch.invalid');
    const limit = Number(parsed.searchParams.get('limit'));
    const skip = Number(parsed.searchParams.get('skip') || '0');
    return {
        limit,
        skip,
        includeDocs: parsed.searchParams.get('include_docs') === 'true'
    };
}

function assertDatabasePageBounded(calls, pageMax) {
    expect(calls.length, 'database calls').to.be.at.least(1);
    for (const url of calls) {
        if (String(url).includes('_all_docs')) {
            continue;
        }
        const page = readPage(url);
        expect(page.limit, url).to.be.at.most(pageMax);
        expect(page.skip, url).to.be.at.most(MAX_OFFSET);
    }
}

const WAITLIST_VIEW_LIMIT = 10000;

function assertWaitlistViewRead(calls) {
    const viewUrl = calls.find((url) => url.includes('/_view/'));
    expect(viewUrl, 'view read').to.exist;
    const page = readPage(viewUrl);
    expect(page.limit).to.equal(WAITLIST_VIEW_LIMIT);
    expect(page.skip).to.equal(0);
    expect(page.includeDocs).to.equal(false);
}

function assertRefusedBeforeDatabase(status, calls) {
    expect(status).to.equal(400);
    expect(calls, 'database was called before the request was refused').to.deep.equal([]);
}

async function invoke(handler, query) {
    const app = express();
    app.get('/under-test', (req, res, next) => {
        Promise.resolve(handler(req, res, next)).catch(next);
    });
    const server = http.createServer(app);
    await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    try {
        const response = await new Promise((resolve, reject) => {
            const request = http.get(
                `http://127.0.0.1:${port}/under-test?${query}`,
                resolve
            );
            request.on('error', reject);
        });
        const chunks = [];
        for await (const chunk of response) {
            chunks.push(chunk);
        }
        const text = Buffer.concat(chunks).toString('utf8');
        return {
            status: response.statusCode,
            body: JSON.parse(text)
        };
    } finally {
        await new Promise((resolve) => {
            server.close(resolve);
        });
    }
}

function rowCount(body) {
    if (Array.isArray(body)) {
        return body.length;
    }
    if (body && Array.isArray(body.rows)) {
        return body.rows.length;
    }
    return null;
}

describe('unbounded view page parameters', () => {
    describe('GET /waitlist', () => {
        for (const type of ['veterans', 'guardians']) {
            const kind = type === 'veterans' ? 'vet' : 'guard';

            it(`does not load more than ${VIEW_PAGE_MAX} full ${type} documents when limit is ${ATTACK_LIMIT}`, async () => {
                const calls = installCouch(viewRows(kind));
                const result = await invoke(
                    getWaitlist,
                    `type=${type}&limit=${ATTACK_LIMIT}&offset=0`
                );

                if (calls.length === 0) {
                    assertRefusedBeforeDatabase(result.status, calls);
                    return;
                }

                expect(result.status).to.equal(200);
                expect(result.body.rows).to.be.an('array');
                expect(result.body.rows.length).to.be.at.least(1);
                expect(result.body.rows[0].address.street).to.equal('0 Main St');
                expect(result.body.rows[0].medical.limitations).to.equal('walker');
                expect(result.body.rows[0].type).to.equal(type === 'veterans' ? 'Veteran' : 'Guardian');
                expect(result.body.rows.length).to.be.at.most(VIEW_PAGE_MAX);
                assertWaitlistViewRead(calls);
            });

            it(`does not ask CouchDB to skip ${ATTACK_OFFSET} ${type} rows`, async () => {
                const calls = installCouch(viewRows(kind));
                const result = await invoke(
                    getWaitlist,
                    `type=${type}&limit=20&offset=${ATTACK_OFFSET}`
                );

                if (calls.length === 0) {
                    assertRefusedBeforeDatabase(result.status, calls);
                    return;
                }

                expect(result.status).to.equal(200);
                assertWaitlistViewRead(calls);
            });

            it(`rejects or caps ${type} limit ${VIEW_PAGE_MAX + 1} and offset ${MAX_OFFSET + 1} before use`, async () => {
                const calls = installCouch(viewRows(kind));
                const result = await invoke(
                    getWaitlist,
                    `type=${type}&limit=${VIEW_PAGE_MAX + 1}&offset=${MAX_OFFSET + 1}`
                );

                if (calls.length === 0) {
                    assertRefusedBeforeDatabase(result.status, calls);
                    return;
                }

                expect(result.status).to.equal(200);
                assertWaitlistViewRead(calls);
                expect(rowCount(result.body)).to.be.at.most(VIEW_PAGE_MAX);
            });
        }

        it('still returns a bounded veteran page with address and medical fields', async () => {
            const calls = installCouch(viewRows('vet'));
            const result = await invoke(
                getWaitlist,
                `type=veterans&limit=${VIEW_PAGE_MAX}&offset=0`
            );

            expect(result.status).to.equal(200);
            assertWaitlistViewRead(calls);
            expect(result.body.rows).to.have.length(VIEW_PAGE_MAX);
            expect(result.body.rows[0].address.city).to.equal('Chicago');
            expect(result.body.rows[0].medical.form).to.equal(true);
        });
    });

    describe('GET /recent-activity', () => {
        for (const type of RECENT_ACTIVITY_TYPES) {
            it(`does not return more than ${VIEW_PAGE_MAX} ${type} rows for a multi-million limit and offset`, async () => {
                const calls = installCouch(viewRows('activity'));
                const result = await invoke(
                    getRecentActivity,
                    `type=${type}&limit=${ATTACK_LIMIT}&offset=${ATTACK_OFFSET}`
                );

                if (calls.length === 0) {
                    assertRefusedBeforeDatabase(result.status, calls);
                    return;
                }

                expect(result.status).to.equal(200);
                assertDatabasePageBounded(calls, VIEW_PAGE_MAX);
                expect(result.body.rows).to.be.an('array');
                expect(result.body.rows.length).to.be.at.most(VIEW_PAGE_MAX);
            });
        }
    });

    describe('GET /search', () => {
        it('does not return more than the query page cap for a multi-million name search', async () => {
            const calls = installCouch(viewRows('search'));
            const result = await invoke(
                getSearch,
                `lastname=Smith&status=Active&flight=All&limit=${ATTACK_LIMIT}`
            );

            if (calls.length === 0) {
                assertRefusedBeforeDatabase(result.status, calls);
                return;
            }

            expect(result.status).to.equal(200);
            expect(result.body.rows).to.be.an('array');
            expect(result.body.rows.length).to.be.at.least(1);
            expect(result.body.rows[0].value.name).to.include('Pat');
            expect(result.body.rows.length).to.be.at.most(QUERY_PAGE_MAX);
            assertDatabasePageBounded(calls, QUERY_PAGE_MAX + 1);
        });
    });

    describe('GET /veterans/search', () => {
        it('does not return more than the query page cap for a multi-million unpaired search', async () => {
            const calls = installCouch(viewRows('unpaired'));
            const result = await invoke(
                searchUnpairedVeterans,
                `lastname=Smith&status=Active&paired=false&limit=${ATTACK_LIMIT}`
            );

            if (calls.length === 0) {
                assertRefusedBeforeDatabase(result.status, calls);
                return;
            }

            expect(result.status).to.equal(200);
            expect(result.body).to.be.an('array');
            expect(result.body.length).to.be.at.least(1);
            expect(result.body[0].city).to.equal('Chicago, IL');
            expect(result.body.length).to.be.at.most(QUERY_PAGE_MAX);
            assertDatabasePageBounded(calls, QUERY_PAGE_MAX);
        });
    });
});
