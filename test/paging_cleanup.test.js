/**
 * Paging cleanup (issue #244). These tests fail until production matches
 * the approved cap. No production code is added in this phase.
 *
 * - MAX_PAGE_LIMIT is 100. GET /waitlist and GET /recent-activity clamp
 *   101, 102, and 10000000 to 100. Limit 100 is unchanged. A route response
 *   never contains more than 100 rows.
 * - GET /review/applications uses the shared strict parser: 100 passes,
 *   101 and 9999 clamp to 100, and the status-list read asks CouchDB for
 *   limit+1 (101 at the cap). 0, "abc", "10abc", and -3 use the default 25
 *   (CouchDB limit 26).
 * - Swagger maximum is 100 on /waitlist, /recent-activity, /search,
 *   /veterans/search, and /review/applications. Version stays 2.2.0.
 * - all_by_phone_number2 is gone from couchdb/design/basic (23 views) and
 *   is not named under routes, models, utils, or scripts.
 *
 * Search and unpaired stay on QueryRequest.MAX_LIMIT. Their limit+1 reads
 * stay. This file does not move them.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_PAGE_LIMIT } from '../models/page_limit.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { RecentActivityRequest } from '../models/recent_activity_request.js';
import { ReviewListRequest } from '../models/review_list_request.js';
import { getWaitlist } from '../routes/waitlist.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { listReviewApplications } from '../routes/review-applications.js';
import { clearReviewSessionCache } from '../utils/db.js';
import { specs } from '../swagger/swagger.js';
import { buildDesignDoc } from '../scripts/design/build.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_CAP = 100;
const REVIEW_DEFAULT = 25;
const ROWS_ABOVE_CAP = 150;
const REMOVED_VIEW = 'all_by_phone_number2';

function queryParams(url) {
    const text = String(url);
    const query = text.includes('?') ? text.slice(text.indexOf('?') + 1) : '';
    return new URLSearchParams(query);
}

function jsonResponse(body) {
    return {
        ok: true,
        status: 200,
        json: async () => body
    };
}

function limitParam(operation) {
    return (operation.parameters || []).find((entry) => entry.name === 'limit');
}

describe('paging cleanup', () => {
    describe('shared page cap', () => {
        it('sets MAX_PAGE_LIMIT to 100', () => {
            expect(MAX_PAGE_LIMIT).to.equal(PAGE_CAP);
        });
    });

    describe('GET /waitlist limit', () => {
        const cases = [
            ['100', 100, PAGE_CAP],
            ['101', 101, PAGE_CAP],
            ['102', 102, PAGE_CAP],
            ['10000000', 10000000, PAGE_CAP]
        ];

        for (const [label, input, expected] of cases) {
            it(`parses limit ${label} as page size ${expected}`, () => {
                const request = new WaitlistRequest({ type: 'veterans', limit: input });
                expect(request.limit).to.equal(expected);
            });
        }

        async function runWaitlist(limit) {
            const viewRows = Array.from({ length: ROWS_ABOVE_CAP }, (_, index) => ({
                id: `wait-${index}`,
                key: `4-2024-01-${index}`,
                value: {
                    last: 'Sampleton',
                    vet_type: 'WWII',
                    status: 'Active',
                    group: ''
                }
            }));
            const req = {
                query: { type: 'veterans', limit },
                dbCookie: 'auth-cookie'
            };
            const res = {
                status: sinon.stub().returnsThis(),
                json: sinon.spy()
            };
            global.fetch = sinon.stub().callsFake(async (url, options = {}) => {
                if (String(url).includes('/_all_docs')) {
                    const keys = JSON.parse(options.body).keys;
                    return jsonResponse({
                        rows: keys.map((key) => ({
                            id: key,
                            key,
                            doc: {
                                _id: key,
                                type: 'Veteran',
                                name: { first: 'Ada', last: 'Sampleton' }
                            }
                        }))
                    });
                }
                return jsonResponse({ rows: viewRows });
            });
            await getWaitlist(req, res);
            return res;
        }

        for (const [label, input] of cases) {
            it(`returns at most 100 rows when limit is ${label}`, async () => {
                const res = await runWaitlist(input);
                expect(res.status.called, JSON.stringify(res.json.firstCall?.args[0])).to.equal(false);
                const body = res.json.firstCall.args[0];
                expect(body.rows).to.have.length(PAGE_CAP);
                expect(body.rows.length).to.be.at.most(PAGE_CAP);
                expect(body.total_rows).to.equal(ROWS_ABOVE_CAP);
            });
        }
    });

    describe('GET /recent-activity limit', () => {
        const cases = [
            ['100', 100, PAGE_CAP],
            ['101', 101, PAGE_CAP],
            ['102', 102, PAGE_CAP],
            ['10000000', 10000000, PAGE_CAP]
        ];

        for (const [label, input, expected] of cases) {
            it(`parses limit ${label} as page size ${expected}`, () => {
                const activity = new RecentActivityRequest({ type: 'modified', limit: input });
                expect(activity.limit).to.equal(expected);
                expect(activity.plan().limit).to.equal(expected);
            });
        }

        async function runActivity(limit) {
            const source = Array.from({ length: ROWS_ABOVE_CAP }, (_, index) => ({
                id: `act-${index}`,
                key: '2026-06-01T12:00:00Z',
                value: {
                    type: 'Veteran',
                    name: `Person ${index}`,
                    city: 'Faketown, WI',
                    appdate: '2024-01-01',
                    recdate: '2026-06-01T12:00:00Z',
                    recby: 'Quinn Editor',
                    change: 'updated'
                }
            }));
            const req = {
                query: { type: 'modified', limit },
                dbCookie: 'auth-cookie'
            };
            const res = {
                status: sinon.stub().returnsThis(),
                json: sinon.spy()
            };
            let couchLimit = null;
            global.fetch = sinon.stub().callsFake(async (url) => {
                couchLimit = queryParams(url).get('limit');
                const count = Number(couchLimit);
                return jsonResponse({
                    total_rows: source.length,
                    offset: 0,
                    rows: source.slice(0, Number.isNaN(count) ? 0 : count)
                });
            });
            await getRecentActivity(req, res);
            return { res, couchLimit };
        }

        for (const [label, input] of cases) {
            it(`asks CouchDB for 100 rows and returns 100 when limit is ${label}`, async () => {
                const { res, couchLimit } = await runActivity(input);
                expect(res.status.called, JSON.stringify(res.json.firstCall?.args[0])).to.equal(false);
                expect(couchLimit).to.equal(String(PAGE_CAP));
                const body = res.json.firstCall.args[0];
                expect(body.rows).to.have.length(PAGE_CAP);
                expect(body.rows.length).to.be.at.most(PAGE_CAP);
            });
        }
    });

    describe('GET /review/applications limit', () => {
        const cases = [
            ['100', 100, PAGE_CAP, PAGE_CAP + 1],
            ['101', 101, PAGE_CAP, PAGE_CAP + 1],
            ['9999', 9999, PAGE_CAP, PAGE_CAP + 1],
            ['zero', 0, REVIEW_DEFAULT, REVIEW_DEFAULT + 1],
            ['abc', 'abc', REVIEW_DEFAULT, REVIEW_DEFAULT + 1],
            ['partial 10abc', '10abc', REVIEW_DEFAULT, REVIEW_DEFAULT + 1],
            ['negative', -3, REVIEW_DEFAULT, REVIEW_DEFAULT + 1]
        ];

        for (const [label, input, pageSize] of cases) {
            it(`parses limit ${label} as page size ${pageSize}`, () => {
                const request = new ReviewListRequest({ limit: input });
                expect(request.limit).to.equal(pageSize);
                expect(request.plan().limit).to.equal(pageSize);
            });
        }

        const originalEnv = {};

        before(() => {
            for (const key of ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME']) {
                originalEnv[key] = process.env[key];
            }
            process.env.DB_URL = 'http://main:5984';
            process.env.DB_NAME = 'hf';
            process.env.REVIEW_DB_URL = 'http://review:5984';
            process.env.REVIEW_DB_NAME = 'hf_apps';
        });

        after(() => {
            for (const [key, value] of Object.entries(originalEnv)) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
        });

        beforeEach(() => {
            clearReviewSessionCache();
        });

        async function runReview(limit) {
            const pageRows = Array.from({ length: ROWS_ABOVE_CAP }, (_, index) => ({
                id: `app-${index}`,
                key: ['New', '9'],
                value: {
                    type: 'VeteranApp',
                    appdate: '2024-06-01T15:04:05.000Z',
                    app_status: 'New',
                    name: 'Rex Sampleton',
                    city: 'Faketown WI',
                    pairing: 'Guide Sample',
                    email: 'rex.sampleton@example.com',
                    ipaddr: '203.0.113.10'
                }
            }));
            const req = {
                query: { limit },
                dbCookie: 'AuthSession=main',
                reviewDbCookie: 'AuthSession=review'
            };
            const res = {
                status: sinon.stub().returnsThis(),
                json: sinon.spy()
            };
            const seen = [];
            global.fetch = sinon.stub().callsFake(async (url) => {
                const href = String(url);
                seen.push(href);
                if (href.includes('reduce=true')) {
                    return jsonResponse({ rows: [{ key: ['New'], value: ROWS_ABOVE_CAP }] });
                }
                return jsonResponse({ rows: pageRows });
            });
            await listReviewApplications(req, res);
            const pageUrl = seen.find((href) => href.includes('/new_apps'));
            return {
                status: res.status.firstCall ? res.status.firstCall.args[0] : undefined,
                body: res.json.firstCall ? res.json.firstCall.args[0] : undefined,
                couchLimit: pageUrl ? queryParams(pageUrl).get('limit') : null
            };
        }

        for (const [label, input, pageSize, couchLimit] of cases) {
            it(`returns ${pageSize} rows and sends CouchDB limit ${couchLimit} for limit ${label}`, async () => {
                const result = await runReview(input);
                expect(result.status, JSON.stringify(result.body)).to.equal(200);
                expect(result.couchLimit).to.equal(String(couchLimit));
                expect(result.body.rows).to.have.length(pageSize);
                expect(result.body.rows.length).to.be.at.most(PAGE_CAP);
            });
        }
    });

    describe('OpenAPI page cap', () => {
        const endpoints = [
            {
                path: '/waitlist',
                description: 'Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.'
            },
            {
                path: '/recent-activity',
                description: 'Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.'
            },
            {
                path: '/search',
                description: 'Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.'
            },
            {
                path: '/veterans/search',
                description: 'Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.'
            },
            {
                path: '/review/applications',
                description: 'Maximum number of rows to return (clamped to 1-100; non-numeric or below 1 use the default 25)'
            }
        ];

        for (const endpoint of endpoints) {
            it(`documents limit maximum 100 on GET ${endpoint.path}`, () => {
                const operation = specs.paths[endpoint.path]?.get;
                expect(operation, `GET ${endpoint.path}`).to.be.an('object');
                const limit = limitParam(operation);
                expect(limit, 'limit parameter').to.be.an('object');
                expect(limit.schema.maximum).to.equal(PAGE_CAP);
                expect(limit.description).to.equal(endpoint.description);
            });
        }

        it('keeps API version 2.2.0', () => {
            const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
            expect(packageJson.version).to.equal('2.2.0');
            expect(specs.info.version).to.equal('2.2.0');
        });
    });

    describe('all_by_phone_number2 removal', () => {
        it('removes the view directory from couchdb/design/basic', () => {
            const viewDir = join(repoRoot, 'couchdb', 'design', 'basic', 'views', REMOVED_VIEW);
            expect(existsSync(viewDir)).to.equal(false);
        });

        it('builds _design/basic with 23 views and without all_by_phone_number2', () => {
            const doc = buildDesignDoc(join(repoRoot, 'couchdb', 'design', 'basic'));
            expect(doc.views).to.not.have.property(REMOVED_VIEW);
            expect(Object.keys(doc.views)).to.have.length(23);
        });

        it('is not named under routes, models, utils, or scripts', () => {
            const hits = [];
            for (const relative of ['routes', 'models', 'utils', 'scripts']) {
                const root = join(repoRoot, relative);
                const stack = [root];
                while (stack.length > 0) {
                    const dir = stack.pop();
                    for (const entry of readdirSync(dir)) {
                        const full = join(dir, entry);
                        if (statSync(full).isDirectory()) {
                            stack.push(full);
                            continue;
                        }
                        const text = readFileSync(full, 'utf8');
                        if (text.includes(REMOVED_VIEW)) {
                            hits.push(full.slice(repoRoot.length + 1));
                        }
                    }
                }
            }
            expect(hits).to.deep.equal([]);
        });
    });
});
