/**
 * Caller-supplied view limits must be bounded before they are sent to CouchDB.
 *
 * These tests fail while GET /veterans/search, GET /search, GET /waitlist, and
 * GET /recent-activity copy an arbitrary limit into the view query and then
 * buffer the whole JSON body. They pass once each of those limits is an
 * integer from 1 through 100, with a missing or non-numeric value replaced by
 * that endpoint's default (25 for the two searches, 20 for waitlist and
 * recent activity).
 */
import { expect } from 'chai';
import express from 'express';
import sinon from 'sinon';
import { searchUnpairedVeterans } from '../routes/veterans.js';
import { getSearch } from '../routes/search.js';
import { getWaitlist } from '../routes/waitlist.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { requirePermission } from '../utils/auth.js';
import { UnpairedVeteranRequest } from '../models/unpaired_veteran_request.js';
import { SearchRequest } from '../models/search_request.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { RecentActivityRequest } from '../models/recent_activity_request.js';

const MAX_LIMIT = 100;
const SEARCH_DEFAULT = 25;
const PAGE_DEFAULT = 20;

function expressQuery(search) {
    const app = express();
    return app.get('query parser fn')(search);
}

function limitOf(url) {
    const query = String(url).slice(String(url).indexOf('?') + 1);
    return new URLSearchParams(query).get('limit');
}

function expectBoundedLimit(url) {
    const raw = limitOf(url);
    expect(raw, 'view query limit').to.match(/^[1-9]\d*$/);
    const parsed = Number(raw);
    expect(parsed).to.be.at.least(1);
    expect(parsed).to.be.at.most(MAX_LIMIT);
    return parsed;
}

function expectLimit(url, expected) {
    expect(expectBoundedLimit(url)).to.equal(expected);
}

function viewBody(rows) {
    return JSON.stringify({
        total_rows: rows.length,
        offset: 0,
        rows
    });
}

function unpairedRows() {
    return [0, 1, 2].map((index) => ({
        id: `vet-${index}`,
        key: ['Active', 'SMITH'],
        value: {
            name: `Veteran ${index}`,
            city: 'Chicago, IL',
            flight: 'F23',
            prefs: `note-${index}`
        }
    }));
}

function installFetch(rows) {
    const response = new Response(viewBody(rows), {
        status: 200,
        headers: { 'content-type': 'application/json' }
    });
    global.fetch = sinon.stub().resolves(response);
    return response;
}

function jsonResponse() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

describe('uncapped CouchDB view limits', () => {
    afterEach(() => {
        sinon.restore();
    });

    describe('GET /veterans/search', () => {
        async function runSearch(search) {
            const response = installFetch(unpairedRows());
            const res = jsonResponse();
            await searchUnpairedVeterans({
                query: expressQuery(search),
                dbCookie: 'session-cookie'
            }, res);
            expect(global.fetch.calledOnce).to.equal(true);
            return {
                url: global.fetch.firstCall.args[0],
                response,
                body: res.json.firstCall.args[0]
            };
        }

        it('clamps limit=10000000 to 100 before the view request and buffers every returned row', async () => {
            const { url, response, body } = await runSearch(
                'paired=false&status=Active&lastname=&limit=10000000'
            );

            expectLimit(url, MAX_LIMIT);
            expect(url).to.include('/_design/basic/_view/unpaired_veterans_by_last_name?');
            expect(response.bodyUsed).to.equal(true);
            expect(body).to.have.length(3);
            expect(body[2]).to.include({ id: 'vet-2', prefs: 'note-2' });
        });

        it('clamps other oversized integer limits, including values above the CouchDB default cap', async () => {
            const cases = ['101', '10000000', '268435456', '999999999999'];
            for (const limit of cases) {
                sinon.restore();
                const { url } = await runSearch(
                    `paired=false&status=Active&lastname=&limit=${limit}`
                );
                expectLimit(url, MAX_LIMIT);
            }
        });

        it('keeps an in-range limit and uses 25 when limit is missing or not an integer', async () => {
            const cases = [
                ['paired=false&status=Active&lastname=Smith&limit=50', 50],
                ['paired=false&status=Active&lastname=Smith&limit=100', 100],
                ['paired=false&status=Active&lastname=Smith&limit=1', 1],
                ['paired=false&status=Active&lastname=Smith', SEARCH_DEFAULT],
                ['paired=false&status=Active&lastname=Smith&limit=', SEARCH_DEFAULT],
                ['paired=false&status=Active&lastname=Smith&limit=abc', SEARCH_DEFAULT]
            ];
            for (const [search, expected] of cases) {
                sinon.restore();
                const { url } = await runSearch(search);
                expectLimit(url, expected);
            }
        });

        it('sends an integer from 1 to 100 for numeric strings that are not canonical integers', async () => {
            const cases = ['10abc', '1e7', '25.9', '100.2'];
            for (const limit of cases) {
                sinon.restore();
                const { url } = await runSearch(
                    `paired=false&status=Active&lastname=Smith&limit=${limit}`
                );
                expectBoundedLimit(url);
            }
        });

        it('puts the same bounded limit on the model query string the route sends', () => {
            const attack = new UnpairedVeteranRequest(
                expressQuery('paired=false&status=Active&lastname=&limit=10000000')
            );
            expectLimit(`?${attack.toQueryParams()}`, MAX_LIMIT);
            expect(attack.limit).to.equal(MAX_LIMIT);

            const missing = new UnpairedVeteranRequest(expressQuery('paired=false&status=Active'));
            expect(missing.limit).to.equal(SEARCH_DEFAULT);
            expectLimit(`?${missing.toQueryParams()}`, SEARCH_DEFAULT);

            const junk = new UnpairedVeteranRequest(expressQuery('limit=nope'));
            expect(junk.limit).to.equal(SEARCH_DEFAULT);
            expectLimit(`?${junk.toQueryParams()}`, SEARCH_DEFAULT);
        });

        it('allows a records:read caller through on Cloud Run and does not rewrite limit', () => {
            const previous = process.env.K_SERVICE;
            process.env.K_SERVICE = 'sshf-api';
            try {
                const guard = requirePermission('records:read');
                const req = {
                    user: { permissions: ['records:read'] },
                    query: expressQuery('paired=false&status=Active&lastname=&limit=10000000')
                };
                const res = jsonResponse();
                let continued = false;
                guard(req, res, () => {
                    continued = true;
                });
                expect(continued).to.equal(true);
                expect(req.query.limit).to.equal('10000000');
                expect(res.status.called).to.equal(false);

                const denied = jsonResponse();
                let deniedContinued = false;
                requirePermission('records:read')({
                    user: { permissions: ['medical:read'] },
                    query: { limit: '10000000' }
                }, denied, () => {
                    deniedContinued = true;
                });
                expect(deniedContinued).to.equal(false);
                expect(denied.status.calledWith(403)).to.equal(true);
            } finally {
                if (previous === undefined) {
                    delete process.env.K_SERVICE;
                } else {
                    process.env.K_SERVICE = previous;
                }
            }
        });
    });

    describe('GET /search', () => {
        async function runSearch(search) {
            const rows = [0, 1, 2].map((index) => ({
                id: `person-${index}`,
                key: ['Active', 'Smith'],
                value: {
                    type: 'Veteran',
                    name: `Person ${index}`,
                    phone: '312-555-0100',
                    city: 'Chicago',
                    appdate: '2024-01-15',
                    flight: 'F23',
                    status: 'Active',
                    pairing: '',
                    pairingId: ''
                }
            }));
            const response = installFetch(rows);
            const res = jsonResponse();
            await getSearch({
                query: expressQuery(search),
                dbCookie: 'session-cookie'
            }, res);
            expect(global.fetch.calledOnce).to.equal(true);
            return {
                url: global.fetch.firstCall.args[0],
                response,
                body: res.json.firstCall.args[0]
            };
        }

        it('clamps a name-search limit of 10000000 to 100 and buffers every row', async () => {
            const { url, response, body } = await runSearch(
                'lastname=&status=Active&flight=All&limit=10000000'
            );
            expectLimit(url, MAX_LIMIT);
            expect(url).to.include('/_design/basic/_view/all_by_status_and_name?');
            expect(response.bodyUsed).to.equal(true);
            expect(body.rows).to.have.length(3);
            expect(body.rows[2].id).to.equal('person-2');
        });

        it('clamps a phone search that uses the caller limit directly', async () => {
            const { url } = await runSearch(
                'phone_num=5551234567&status=All&flight=All&limit=10000000'
            );
            expectLimit(url, MAX_LIMIT);
            expect(url).to.include('/_design/basic/_view/all_by_phone_number2?');
        });

        it('uses 25 when the name-search limit is missing or not an integer', async () => {
            const cases = [
                ['lastname=Smith&status=Active', SEARCH_DEFAULT],
                ['lastname=Smith&status=Active&limit=', SEARCH_DEFAULT],
                ['lastname=Smith&status=Active&limit=abc', SEARCH_DEFAULT],
                ['lastname=Smith&status=Active&limit=40', 40]
            ];
            for (const [search, expected] of cases) {
                sinon.restore();
                const { url } = await runSearch(search);
                expectLimit(url, expected);
            }
        });

        it('bounds the SearchRequest query string', () => {
            const attack = new SearchRequest(
                expressQuery('lastname=&status=Active&limit=10000000')
            );
            expectLimit(`?${attack.toQueryParams()}`, MAX_LIMIT);
            expect(attack.limit).to.equal(MAX_LIMIT);
        });
    });

    describe('GET /waitlist', () => {
        async function runWaitlist(search) {
            const rows = [0, 1].map((index) => ({
                id: `wait-${index}`,
                key: ['Veteran', 'SMITH'],
                doc: {
                    _id: `wait-${index}`,
                    type: 'Veteran',
                    name: { first: 'Ada', last: `Wait${index}` }
                }
            }));
            const response = installFetch(rows);
            const res = jsonResponse();
            await getWaitlist({
                query: expressQuery(search),
                dbCookie: 'session-cookie'
            }, res);
            expect(global.fetch.calledOnce).to.equal(true);
            return {
                url: global.fetch.firstCall.args[0],
                response,
                body: res.json.firstCall.args[0]
            };
        }

        it('clamps limit=10000000 to 100, keeps include_docs, and buffers every document', async () => {
            const { url, response, body } = await runWaitlist(
                'type=veterans&offset=0&limit=10000000'
            );
            expectLimit(url, MAX_LIMIT);
            expect(url).to.include('/_design/basic/_view/waitlist_veterans?');
            expect(url).to.include('include_docs=true');
            expect(response.bodyUsed).to.equal(true);
            expect(body).to.have.length(2);
            expect(body[1]._id).to.equal('wait-1');
        });

        it('uses 20 when limit is missing or not an integer and keeps an in-range limit', async () => {
            const cases = [
                ['type=veterans', PAGE_DEFAULT],
                ['type=veterans&limit=', PAGE_DEFAULT],
                ['type=veterans&limit=abc', PAGE_DEFAULT],
                ['type=veterans&limit=50', 50]
            ];
            for (const [search, expected] of cases) {
                sinon.restore();
                const { url } = await runWaitlist(search);
                expectLimit(url, expected);
            }
        });

        it('bounds the WaitlistRequest query string', () => {
            const attack = new WaitlistRequest(
                expressQuery('type=veterans&limit=10000000')
            );
            expectLimit(`?${attack.toQueryParams()}`, MAX_LIMIT);
            expect(attack.limit).to.equal(MAX_LIMIT);
        });
    });

    describe('GET /recent-activity', () => {
        async function runActivity(search) {
            const rows = [0, 1].map((index) => ({
                id: `act-${index}`,
                key: [index],
                value: {
                    type: 'modified',
                    name: `Activity ${index}`,
                    city: 'Chicago',
                    appdate: '2024-01-01',
                    recdate: '2024-02-01',
                    recby: 'staff',
                    change: `change-${index}`
                }
            }));
            const response = installFetch(rows);
            const res = jsonResponse();
            await getRecentActivity({
                query: expressQuery(search),
                dbCookie: 'session-cookie'
            }, res);
            expect(global.fetch.calledOnce).to.equal(true);
            return {
                url: global.fetch.firstCall.args[0],
                response,
                body: res.json.firstCall.args[0]
            };
        }

        it('clamps limit=10000000 to 100 and buffers every activity row', async () => {
            const { url, response, body } = await runActivity(
                'type=modified&offset=0&limit=10000000'
            );
            expectLimit(url, MAX_LIMIT);
            expect(url).to.include('/_design/basic/_view/admin_recent_changes?');
            expect(response.bodyUsed).to.equal(true);
            expect(body).to.have.length(2);
            expect(body[1]).to.include({ id: 'act-1', change: 'change-1' });
        });

        it('uses 20 when limit is missing or not an integer and keeps an in-range limit', async () => {
            const cases = [
                ['type=modified', PAGE_DEFAULT],
                ['type=added&limit=', PAGE_DEFAULT],
                ['type=call&limit=abc', PAGE_DEFAULT],
                ['type=flight&limit=30', 30]
            ];
            for (const [search, expected] of cases) {
                sinon.restore();
                const { url } = await runActivity(search);
                expectLimit(url, expected);
            }
        });

        it('bounds the RecentActivityRequest query string', () => {
            const attack = new RecentActivityRequest(
                expressQuery('type=pairing&limit=10000000')
            );
            expectLimit(`?${attack.toQueryParams()}`, MAX_LIMIT);
            expect(attack.limit).to.equal(MAX_LIMIT);
        });
    });
});
