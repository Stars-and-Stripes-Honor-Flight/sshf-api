/**
 * GET /review/applications/:id/possible-matches (issue #173). Tests only.
 *
 * Handler export: listPossibleMatches from routes/review-applications.js.
 * Permission applications:review, same as GET /review/applications/:id.
 * No query parameters. Loads the review document with the existing
 * loadReviewDocument helper (400 invalid id, 404 missing, 400 when the
 * document is not a review application).
 *
 * Retrieval uses match_by_last_name and match_by_phone on _design/basic
 * and _design/hf-app-review. Each key is a GET with include_docs=true and
 * limit=100. Last-name key: lowercased, apostrophes/periods/spaces removed.
 * Phone key: digits, raw value longer than 4 characters and at least one
 * digit. An 11-digit key that starts with 1 drops that leading 1.
 * Identical phone keys are queried once. An application with no
 * last-name key and no usable phone does not query the views.
 *
 * Rows are deduped by source + id. The current application id is removed
 * from review rows only. Scoring comes from models/possible_match_score.js.
 * The body is { threshold, matches } sorted by score desc, then id, then
 * source, keeping score >= threshold and at most 10 matches.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { clearSessionCache, clearReviewSessionCache } from '../utils/db.js';

const MAIN = 'http://main:5984/hf';
const REVIEW = 'http://review:5984/hf_apps';

const ROLE_ENV = {
    AUTHZ_ROLE_READ_GROUPS: 'sshf_app_dev_read_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_WRITE_GROUPS: 'sshf_app_dev_write_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_FULL_GROUPS: 'sshf_app_dev_full_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_MEDICAL_GROUPS: 'sshf_app_dev_medical_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_REVIEW_GROUPS: 'sshf_app_dev_review_access@starsandstripeshonorflight.org'
};

function applicationDoc(overrides = {}) {
    return {
        _id: 'app-1',
        _rev: '1-abc',
        type: 'VeteranApp',
        app_status: 'New',
        'First-Name': 'Robert',
        'Last-Name': "O'Brien",
        Street: '123 Main St',
        Zip: '53703',
        'Primary-Phone': '(608) 555-1234',
        'Mobile-Phone': '608-555-9999',
        from_email: 'rob@example.com',
        'Date-Of-Birth': '05/17/1948',
        ...overrides
    };
}

function viewUrl(source, view) {
    const base = source === 'main' ? MAIN : REVIEW;
    const design = source === 'main' ? 'basic' : 'hf-app-review';
    return `${base}/_design/${design}/_view/${view}`;
}

function mockRes() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

function findRoute() {
    for (const layer of app._router.stack) {
        if (!layer.route || layer.route.path !== '/review/applications/:id/possible-matches') {
            continue;
        }
        if (layer.route.methods.get) {
            return layer.route;
        }
    }
    return null;
}

async function callHandler(req, res) {
    const mod = await import('../routes/review-applications.js');
    expect(mod.listPossibleMatches, 'routes/review-applications.js must export listPossibleMatches')
        .to.be.a('function');
    await mod.listPossibleMatches(req, res);
}

function cookieOf(options) {
    const headers = options?.headers || {};
    return headers.Cookie || headers.cookie;
}

function viewCalls() {
    return global.fetch.getCalls()
        .map((call) => ({ url: String(call.args[0]), options: call.args[1] || {} }))
        .filter((call) => call.url.includes('/_view/'));
}

function expectViewQueries(expected) {
    const actual = viewCalls();
    expect(actual, 'view queries').to.have.length(expected.length);
    for (const item of expected) {
        const match = actual.find((call) => {
            const url = new URL(call.url);
            return url.origin + url.pathname === viewUrl(item.source, item.view)
                && url.searchParams.get('include_docs') === 'true'
                && url.searchParams.get('limit') === '100'
                && url.searchParams.get('key') === JSON.stringify(item.key)
                && url.searchParams.get('startkey') === null
                && url.searchParams.get('endkey') === null;
        });
        expect(match, `${item.source} ${item.view} ${JSON.stringify(item.key)}`).to.exist;
        const cookie = item.source === 'main' ? 'AuthSession=main' : 'AuthSession=review';
        expect(cookieOf(match.options), item.source).to.equal(cookie);
    }
    for (const call of actual) {
        expect(call.url).to.not.include('all_by_name');
        expect(call.url).to.not.include('all_by_phone_number2');
    }
}

function installFetch(doc, buckets = []) {
    global.fetch = sinon.stub().callsFake(async (url) => {
        const parsed = new URL(url);
        if (!parsed.pathname.includes('/_view/')) {
            const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
            if (parsed.pathname === expectedPath) {
                return { ok: true, status: 200, json: async () => doc };
            }
            return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
        }
        const key = parsed.searchParams.get('key');
        const bucket = buckets.find((item) => (
            parsed.pathname.endsWith(`/_view/${item.view}`)
            && parsed.pathname.includes(`/_design/${item.design}/`)
            && key === JSON.stringify(item.key)
        ));
        const rows = bucket ? bucket.rows : [];
        return {
            ok: true,
            status: 200,
            json: async () => ({ total_rows: rows.length, offset: 0, rows })
        };
    });
}

function couchRow(doc) {
    return { id: doc._id, key: null, value: null, doc };
}

describe('GET /review/applications/:id/possible-matches', () => {
    let req;
    let res;
    const originalEnv = {};

    before(() => {
        ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME', 'MATCH_PROMPT_THRESHOLD'].forEach((key) => {
            originalEnv[key] = process.env[key];
        });
        process.env.DB_URL = 'http://main:5984';
        process.env.DB_NAME = 'hf';
        process.env.REVIEW_DB_URL = 'http://review:5984';
        process.env.REVIEW_DB_NAME = 'hf_apps';
    });

    after(() => {
        Object.entries(originalEnv).forEach(([key, value]) => {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        });
    });

    beforeEach(() => {
        clearSessionCache();
        clearReviewSessionCache();
        delete process.env.MATCH_PROMPT_THRESHOLD;

        req = {
            params: { id: 'app-1' },
            query: {},
            body: {},
            headers: {},
            user: { firstName: 'Admin', lastName: 'User', permissions: ['applications:review'] },
            dbCookie: 'AuthSession=main',
            reviewDbCookie: 'AuthSession=review'
        };
        res = mockRes();
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
    });

    describe('auth middleware', () => {
        const savedEnv = {};

        beforeEach(() => {
            for (const key of [...Object.keys(ROLE_ENV), 'K_SERVICE', 'AUTHZ_DEV_OVERRIDE_ROLES']) {
                savedEnv[key] = process.env[key];
            }
            delete process.env.K_SERVICE;
            delete process.env.AUTHZ_DEV_OVERRIDE_ROLES;
            Object.assign(process.env, ROLE_ENV);
        });

        afterEach(() => {
            for (const [key, value] of Object.entries(savedEnv)) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
        });

        it('returns 401 when the bearer token is missing', async () => {
            const route = findRoute();
            expect(route, 'GET /review/applications/:id/possible-matches is mounted').to.exist;
            let nextCalled = false;
            await route.stack[0].handle(
                { headers: {}, ip: '127.0.0.1' },
                res,
                () => {
                    nextCalled = true;
                }
            );

            expect(nextCalled).to.equal(false);
            expect(res.status.calledWith(401)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({
                message: 'Unauthorized: No Bearer token provided'
            });
        });

        it('returns 403 when the caller lacks applications:review', () => {
            const route = findRoute();
            expect(route, 'GET /review/applications/:id/possible-matches is mounted').to.exist;
            const gate = route.stack[1].handle;
            expect(gate.name).to.equal('requirePermission');
            expect(gate.requiredPermissions).to.deep.equal(['applications:review']);

            let nextCalled = false;
            gate({ user: { permissions: ['records:read'] } }, res, () => {
                nextCalled = true;
            });

            expect(nextCalled).to.equal(false);
            expect(res.status.calledWith(403)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({
                message: 'Forbidden: requires permission applications:review',
                requiredPermission: 'applications:review'
            });
        });

        it('allows a caller who holds applications:review', () => {
            const route = findRoute();
            expect(route, 'GET /review/applications/:id/possible-matches is mounted').to.exist;
            let nextCalled = false;
            route.stack[1].handle(
                { user: { permissions: ['applications:review'] } },
                res,
                () => {
                    nextCalled = true;
                }
            );
            expect(nextCalled).to.equal(true);
        });
    });

    describe('listPossibleMatches', () => {
        it('returns 400 for a slash in the id before querying CouchDB', async () => {
            req.params.id = 'foo/bar';

            await callHandler(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Invalid document id');
            expect(global.fetch.called).to.be.false;
        });

        it('returns 400 for an id that starts with an underscore', async () => {
            req.params.id = '_design';

            await callHandler(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Invalid document id');
            expect(global.fetch.called).to.be.false;
        });

        it('returns 404 when the review application is missing', async () => {
            global.fetch.resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });

            await callHandler(req, res);

            expect(res.status.calledWith(404)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Application not found');
            expect(viewCalls()).to.deep.equal([]);
        });

        it('returns 400 when the document is not a review application', async () => {
            global.fetch.resolves({
                ok: true,
                status: 200,
                json: async () => ({ _id: 'app-1', type: 'Veteran', 'Last-Name': 'Public' })
            });

            await callHandler(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Document is not a review application');
            expect(viewCalls()).to.deep.equal([]);
        });

        it('returns 503 when the review database session is exhausted', async () => {
            global.fetch.resolves({ ok: false, status: 401 });

            await callHandler(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include(
                'Database session could not be established'
            );
        });

        it('returns 500 with the view path, status, and CouchDB reason when a match view is missing', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                if (parsed.pathname.includes('match_by_last_name')) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => ({ error: 'not_found', reason: 'missing_named_view' })
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            const message = res.json.firstCall.args[0].error;
            expect(message).to.include('hf/_design/basic/_view/match_by_last_name');
            expect(message).to.include('404');
            expect(message).to.include('missing_named_view');
        });

        it('does not include the CouchDB host or full request URL in the client error payload', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                return {
                    ok: false,
                    status: 404,
                    json: async () => ({ error: 'not_found', reason: 'missing_named_view' })
                };
            });

            await callHandler(req, res);

            const message = res.json.firstCall.args[0].error;
            expect(message).to.not.include('http://');
            expect(message).to.not.include('http://main:5984');
            expect(message).to.not.include('/hf/_design/basic/_view/match_by_last_name?');
        });

        it('logs a failed match view without the query string or credentials', async () => {
            const savedUrl = process.env.DB_URL;
            process.env.DB_URL = 'http://secret-user:secret-pass@main:5984';
            const errorLog = sinon.stub(console, 'error');
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                if (parsed.pathname.includes('/_design/basic/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => ({ error: 'not_found', reason: 'missing_named_view' })
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            try {
                await callHandler(req, res);
            } finally {
                process.env.DB_URL = savedUrl;
            }

            const logged = errorLog.args.map((args) => args.map((part) => (
                typeof part === 'string' ? part : JSON.stringify(part)
            )).join(' ')).join('\n');
            expect(logged).to.include('hf');
            expect(logged).to.include('_design/basic/_view/match_by_last_name');
            expect(logged).to.not.include('?');
            expect(logged).to.not.include('smith');
            expect(logged).to.not.include('secret-user');
            expect(logged).to.not.include('secret-pass');
            expect(res.json.firstCall.args[0].error).to.not.include('secret-user');
            expect(res.json.firstCall.args[0].error).to.not.include('secret-pass');
        });

        it('reports an HTML error body once, with the database, view, and status', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            let reads = 0;
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                if (parsed.pathname.includes('/_design/basic/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 502,
                        json: async () => {
                            reads += 1;
                            throw new Error('Unexpected token <');
                        }
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(reads).to.equal(1);
            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf/_design/basic/_view/match_by_last_name (502)'
            );
        });

        it('reports an error-only JSON body once, including the error name', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            let reads = 0;
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                if (parsed.pathname.includes('/_design/basic/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => {
                            reads += 1;
                            if (reads > 1) {
                                throw new Error('body already read');
                            }
                            return { error: 'not_found' };
                        }
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(reads).to.equal(1);
            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf/_design/basic/_view/match_by_last_name (404): not_found'
            );
        });

        it('returns 500 when a review database match view fails', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    const expectedPath = `/hf_apps/${encodeURIComponent(doc._id)}`;
                    if (parsed.pathname === expectedPath) {
                        return { ok: true, status: 200, json: async () => doc };
                    }
                    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
                }
                if (parsed.pathname.includes('/_design/hf-app-review/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => ({ error: 'not_found', reason: 'missing_named_view' })
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf_apps/_design/hf-app-review/_view/match_by_last_name (404): missing_named_view'
            );
        });

        it('returns 503 when the main database session fails during a view query', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (parsed.pathname.endsWith(`/${encodeURIComponent(doc._id)}`)) {
                    return { ok: true, status: 200, json: async () => doc };
                }
                if (parsed.pathname.includes('/_design/basic/')) {
                    return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
                }
                if (parsed.pathname.endsWith('/_session')) {
                    return { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include(
                'Database session could not be established'
            );
        });

        it('skips a null doc, a missing id, and a deleted doc', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: 'a@b.co'
            });
            const live = {
                _id: 'live',
                type: 'Veteran',
                name: { first: 'Ann', last: 'Smith' },
                address: { email: 'a@b.co' }
            };
            const deleted = {
                _id: 'deleted',
                _deleted: true,
                type: 'Veteran',
                name: { first: 'Ann', last: 'Smith' },
                address: { email: 'a@b.co' }
            };
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [
                        { id: 'gone', key: 'smith', value: null, doc: null },
                        { key: 'smith', value: null, doc: { ...live, _id: 'no-id' } },
                        { id: 'deleted', key: 'smith', value: null, doc: deleted },
                        couchRow(live)
                    ]
                }
            ]);

            await callHandler(req, res);

            expect(res.status.calledWith(200)).to.be.true;
            expect(res.json.firstCall.args[0].matches.map((match) => match.id)).to.deep.equal(['live']);
        });

        it('returns ranked matches and skips the current review id', async () => {
            const doc = applicationDoc();
            const veteran = {
                _id: 'vet-1',
                type: 'Veteran',
                name: { first: 'Bob', last: 'Obrien' },
                birth_date: '1948-05-17',
                address: {
                    street: '123 Main St.',
                    zip: '53703-1234',
                    phone_eve: '6085551234',
                    email: 'ROB@example.com'
                }
            };
            const lastNameOnly = {
                _id: 'vet-2',
                type: 'Veteran',
                name: { first: 'Xavier', last: 'Obrien' },
                address: {}
            };
            const guardianApp = {
                _id: 'app-2',
                type: 'GuardianApp',
                app_status: 'Hold',
                'First-Name': 'Robert',
                'Last-Name': 'Obrien',
                from_email: 'rob@example.com'
            };
            const phoneTwin = {
                _id: 'app-3',
                type: 'VeteranApp',
                app_status: 'New',
                'First-Name': 'Ann',
                'Last-Name': 'Obrien',
                'Primary-Phone': '608-555-1234'
            };

            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'obrien',
                    rows: [couchRow(veteran), couchRow(lastNameOnly)]
                },
                {
                    design: 'basic',
                    view: 'match_by_phone',
                    key: '6085551234',
                    rows: [couchRow(veteran)]
                },
                {
                    design: 'hf-app-review',
                    view: 'match_by_last_name',
                    key: 'obrien',
                    rows: [couchRow(doc), couchRow(guardianApp), couchRow(phoneTwin)]
                },
                {
                    design: 'hf-app-review',
                    view: 'match_by_phone',
                    key: '6085551234',
                    rows: [couchRow(phoneTwin)]
                },
                {
                    design: 'hf-app-review',
                    view: 'match_by_phone',
                    key: '6085559999',
                    rows: [couchRow(doc)]
                }
            ]);

            await callHandler(req, res);

            expect(res.status.calledWith(200)).to.be.true;
            const documentCall = global.fetch.getCalls().find((call) => (
                String(call.args[0]) === `${REVIEW}/app-1`
            ));
            expect(documentCall, 'review document GET').to.exist;
            expect(cookieOf(documentCall.args[1])).to.equal('AuthSession=review');
            expectViewQueries([
                { source: 'main', view: 'match_by_last_name', key: 'obrien' },
                { source: 'review', view: 'match_by_last_name', key: 'obrien' },
                { source: 'main', view: 'match_by_phone', key: '6085551234' },
                { source: 'main', view: 'match_by_phone', key: '6085559999' },
                { source: 'review', view: 'match_by_phone', key: '6085551234' },
                { source: 'review', view: 'match_by_phone', key: '6085559999' }
            ]);
            expect(res.json.firstCall.args[0]).to.deep.equal({
                threshold: 50,
                matches: [
                    {
                        source: 'main',
                        id: 'vet-1',
                        type: 'Veteran',
                        name: 'Bob Obrien',
                        score: 182,
                        reasons: [
                            'same last name',
                            'nickname match',
                            'same birth date',
                            'same street and zip',
                            'same phone',
                            'same email'
                        ],
                        crossType: false
                    },
                    {
                        source: 'review',
                        id: 'app-2',
                        type: 'GuardianApp',
                        name: 'Robert Obrien',
                        score: 85,
                        reasons: [
                            'same last name',
                            'same first name',
                            'same email',
                            'different record type'
                        ],
                        crossType: true
                    },
                    {
                        source: 'review',
                        id: 'app-3',
                        type: 'VeteranApp',
                        name: 'Ann Obrien',
                        score: 55,
                        reasons: ['same last name', 'same phone'],
                        crossType: false
                    }
                ]
            });
        });

        it('returns no matches without querying views when last name and phone are unusable', async () => {
            const doc = applicationDoc({
                'Last-Name': '   ',
                'Primary-Phone': '1234',
                'Mobile-Phone': ''
            });
            installFetch(doc);

            await callHandler(req, res);

            expect(res.status.calledWith(200)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ threshold: 50, matches: [] });
            expect(global.fetch.callCount).to.equal(1);
            expect(viewCalls()).to.deep.equal([]);
        });

        it('treats a last name that strips to nothing as no last-name key', async () => {
            const doc = applicationDoc({
                'First-Name': 'Robert',
                'Last-Name': '.',
                'Primary-Phone': '',
                'Mobile-Phone': 'abcde'
            });
            installFetch(doc);

            await callHandler(req, res);

            expect(res.json.firstCall.args[0]).to.deep.equal({ threshold: 50, matches: [] });
            expect(viewCalls()).to.deep.equal([]);
        });

        it('queries only phone views when the application has no last name', async () => {
            const doc = applicationDoc({
                'Last-Name': '',
                'Primary-Phone': '(608) 555-0100',
                'Mobile-Phone': '6085550199'
            });
            installFetch(doc);

            await callHandler(req, res);

            expectViewQueries([
                { source: 'main', view: 'match_by_phone', key: '6085550100' },
                { source: 'main', view: 'match_by_phone', key: '6085550199' },
                { source: 'review', view: 'match_by_phone', key: '6085550100' },
                { source: 'review', view: 'match_by_phone', key: '6085550199' }
            ]);
        });

        it('queries the folded 10-digit key for an 11-digit phone that starts with 1', async () => {
            const doc = applicationDoc({
                'Last-Name': '',
                'Primary-Phone': '1-414-555-1234',
                'Mobile-Phone': '155-555-0100'
            });
            installFetch(doc);

            await callHandler(req, res);

            expectViewQueries([
                { source: 'main', view: 'match_by_phone', key: '4145551234' },
                { source: 'main', view: 'match_by_phone', key: '1555550100' },
                { source: 'review', view: 'match_by_phone', key: '4145551234' },
                { source: 'review', view: 'match_by_phone', key: '1555550100' }
            ]);
        });

        it('queries a five-character phone and not a four-character phone', async () => {
            const doc = applicationDoc({
                'Last-Name': '',
                'Primary-Phone': '12345',
                'Mobile-Phone': '1234'
            });
            installFetch(doc);

            await callHandler(req, res);

            expectViewQueries([
                { source: 'main', view: 'match_by_phone', key: '12345' },
                { source: 'review', view: 'match_by_phone', key: '12345' }
            ]);
        });

        it('queries only last-name views when the application has no usable phone', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '1234'
            });
            installFetch(doc);

            await callHandler(req, res);

            expectViewQueries([
                { source: 'main', view: 'match_by_last_name', key: 'smith' },
                { source: 'review', view: 'match_by_last_name', key: 'smith' }
            ]);
        });

        it('queries each distinct phone key once per database', async () => {
            const doc = applicationDoc({
                'Last-Name': '',
                'Primary-Phone': '(608) 555-0100',
                'Mobile-Phone': '608-555-0100'
            });
            installFetch(doc);

            await callHandler(req, res);

            expectViewQueries([
                { source: 'main', view: 'match_by_phone', key: '6085550100' },
                { source: 'review', view: 'match_by_phone', key: '6085550100' }
            ]);
        });

        it('keeps a main record whose id equals the application and drops the review row', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: 'a@b.co'
            });
            const mainSameId = {
                _id: 'app-1',
                type: 'Veteran',
                name: { first: 'Ann', last: 'Smith' },
                address: { email: 'a@b.co' }
            };
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow(mainSameId)]
                },
                {
                    design: 'hf-app-review',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow(doc)]
                }
            ]);

            await callHandler(req, res);

            const body = res.json.firstCall.args[0];
            expect(body.matches.map((match) => [match.source, match.id])).to.deep.equal([
                ['main', 'app-1']
            ]);
            expect(body.matches[0].score).to.equal(70);
        });

        it('keeps the same id from main and review when it is not the application', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: 'a@b.co'
            });
            const mainDoc = {
                _id: 'shared',
                type: 'Veteran',
                name: { first: 'Ann', last: 'Smith' },
                address: { email: 'a@b.co' }
            };
            const reviewDoc = {
                _id: 'shared',
                type: 'VeteranApp',
                'First-Name': 'Ann',
                'Last-Name': 'Smith',
                from_email: 'a@b.co'
            };
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow(mainDoc)]
                },
                {
                    design: 'hf-app-review',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow(reviewDoc)]
                }
            ]);

            await callHandler(req, res);

            expect(res.json.firstCall.args[0].matches.map((match) => [match.source, match.id]))
                .to.deep.equal([['main', 'shared'], ['review', 'shared']]);
        });

        it('returns at most 10 matches', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: 'shared@example.com'
            });
            const rows = [];
            for (let index = 1; index <= 12; index += 1) {
                const id = `c${String(index).padStart(2, '0')}`;
                rows.push(couchRow({
                    _id: id,
                    type: 'Veteran',
                    name: { first: 'Pat', last: 'Smith' },
                    address: { email: 'shared@example.com' }
                }));
            }
            installFetch(doc, [
                { design: 'basic', view: 'match_by_last_name', key: 'smith', rows }
            ]);

            await callHandler(req, res);

            const ids = res.json.firstCall.args[0].matches.map((match) => match.id);
            expect(ids).to.deep.equal([
                'c01', 'c02', 'c03', 'c04', 'c05', 'c06', 'c07', 'c08', 'c09', 'c10'
            ]);
        });

        it('sorts matches by score descending', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '608-555-0100',
                'Mobile-Phone': '',
                from_email: 'a@b.co'
            });
            const emailOnly = {
                _id: 'email-only',
                type: 'Veteran',
                name: { first: 'Zoe', last: 'Other' },
                address: { email: 'a@b.co' }
            };
            const emailAndPhone = {
                _id: 'email-phone',
                type: 'Veteran',
                name: { first: 'Zoe', last: 'Other' },
                address: { email: 'a@b.co', phone_day: '608-555-0100' }
            };
            const emailLast = {
                _id: 'email-last',
                type: 'Veteran',
                name: { first: 'Zoe', last: 'Smith' },
                address: { email: 'a@b.co' }
            };
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow(emailOnly), couchRow(emailLast)]
                },
                {
                    design: 'basic',
                    view: 'match_by_phone',
                    key: '6085550100',
                    rows: [couchRow(emailAndPhone), couchRow(emailOnly)]
                }
            ]);

            await callHandler(req, res);

            const matches = res.json.firstCall.args[0].matches;
            expect(matches.map((match) => match.id)).to.deep.equal([
                'email-phone',
                'email-last',
                'email-only'
            ]);
            expect(matches.map((match) => match.score)).to.deep.equal([85, 70, 50]);
        });

        it('ignores query parameters', async () => {
            req.query = { threshold: '0', limit: '1', key: 'nope' };
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: ''
            });
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow({
                        _id: 'vet-9',
                        type: 'Veteran',
                        name: { first: 'Xavier', last: 'Smith' }
                    })]
                }
            ]);

            await callHandler(req, res);

            expect(res.json.firstCall.args[0]).to.deep.equal({ threshold: 50, matches: [] });
            expectViewQueries([
                { source: 'main', view: 'match_by_last_name', key: 'smith' },
                { source: 'review', view: 'match_by_last_name', key: 'smith' }
            ]);
        });

        it('uses MATCH_PROMPT_THRESHOLD from the environment', async () => {
            process.env.MATCH_PROMPT_THRESHOLD = '20';
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': '',
                from_email: ''
            });
            installFetch(doc, [
                {
                    design: 'basic',
                    view: 'match_by_last_name',
                    key: 'smith',
                    rows: [couchRow({
                        _id: 'vet-9',
                        type: 'Veteran',
                        name: { first: 'Xavier', last: 'Smith' }
                    })]
                }
            ]);

            await callHandler(req, res);

            const body = res.json.firstCall.args[0];
            expect(body.threshold).to.equal(20);
            expect(body.matches.map((match) => match.id)).to.deep.equal(['vet-9']);
            expect(body.matches[0].score).to.equal(20);
        });

        it('logs a failed match view when the request URL is not parseable', async () => {
            const savedUrl = process.env.DB_URL;
            process.env.DB_URL = 'http://secret-user:secret-pass@';
            const errorLog = sinon.stub(console, 'error');
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const text = String(url);
                if (text.includes('/hf_apps/') && !text.includes('/_view/')) {
                    return { ok: true, status: 200, json: async () => doc };
                }
                if (text.includes('/_design/basic/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 404,
                        json: async () => ({ error: 'not_found', reason: 'missing_named_view' })
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            try {
                await callHandler(req, res);
            } finally {
                process.env.DB_URL = savedUrl;
            }

            const logged = errorLog.args.map((args) => args.map((part) => (
                typeof part === 'string' ? part : JSON.stringify(part)
            )).join(' ')).join('\n');
            expect(logged).to.include('_design/basic/_view/match_by_last_name');
            expect(logged).to.not.include('?');
            expect(logged).to.not.include('secret-user');
            expect(logged).to.not.include('secret-pass');
            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf/_design/basic/_view/match_by_last_name (404): missing_named_view'
            );
            expect(res.json.firstCall.args[0].error).to.not.include('secret-user');
        });

        it('reads an HTML error body through text() once', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            let reads = 0;
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    return { ok: true, status: 200, json: async () => doc };
                }
                if (parsed.pathname.includes('/_design/basic/_view/match_by_last_name')) {
                    return {
                        ok: false,
                        status: 502,
                        text: async () => {
                            reads += 1;
                            return '<html>bad gateway</html>';
                        }
                    };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(reads).to.equal(1);
            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf/_design/basic/_view/match_by_last_name (502)'
            );
        });

        it('reports a JSON error body that has neither reason nor error', async () => {
            const doc = applicationDoc({ 'Last-Name': 'Smith', 'Primary-Phone': '', 'Mobile-Phone': '' });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    return { ok: true, status: 200, json: async () => doc };
                }
                if (parsed.pathname.includes('/_design/basic/_view/match_by_last_name')) {
                    return { ok: false, status: 404, json: async () => ({}) };
                }
                return { ok: true, status: 200, json: async () => ({ rows: [] }) };
            });

            await callHandler(req, res);

            expect(res.json.firstCall.args[0].error).to.equal(
                'Failed to query hf/_design/basic/_view/match_by_last_name (404)'
            );
        });

        it('treats a view payload without a rows array as no matches', async () => {
            const doc = applicationDoc({
                'Last-Name': 'Smith',
                'Primary-Phone': '',
                'Mobile-Phone': ''
            });
            global.fetch = sinon.stub().callsFake(async (url) => {
                const parsed = new URL(String(url));
                if (!parsed.pathname.includes('/_view/')) {
                    return { ok: true, status: 200, json: async () => doc };
                }
                return { ok: true, status: 200, json: async () => ({ total_rows: 0, offset: 0 }) };
            });

            await callHandler(req, res);

            expect(res.status.calledWith(200)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ threshold: 50, matches: [] });
        });
    });
});
