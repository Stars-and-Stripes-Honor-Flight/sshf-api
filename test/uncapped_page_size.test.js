import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { requirePermission } from '../utils/auth.js';
import { permissionsForRoles } from '../utils/permissions.js';
import { getRecentActivity } from '../routes/recent-activity.js';
import { getWaitlist } from '../routes/waitlist.js';
import { getSearch } from '../routes/search.js';
import { searchUnpairedVeterans } from '../routes/veterans.js';

// POST /query already rejects skip and clamps limit to 100. These view
// routes must not forward a larger page. Offset 40 and limit 50 stay legal
// because the existing pagination tests send those values.
const MAX_LIMIT = 100;
const MAX_OFFSET = 100;

const RECENT_VIEWS = Object.freeze({
    modified: 'admin_recent_changes',
    added: 'admin_recent_additions',
    call: 'admin_recent_call_changes',
    flight: 'admin_recent_flight_changes',
    pairing: 'admin_recent_pairing_changes'
});

function parseAppQuery(search) {
    return app.get('query parser fn')(search);
}

function viewParams(url) {
    const query = String(url).split('?')[1] || '';
    return new URLSearchParams(query);
}

function mockRes() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

function readUser() {
    return {
        email: 'reader@example.com',
        permissions: permissionsForRoles(['READ'])
    };
}

function withCloudRun(fn) {
    const previous = process.env.K_SERVICE;
    process.env.K_SERVICE = 'sshf-api';
    try {
        return fn();
    } finally {
        if (previous === undefined) {
            delete process.env.K_SERVICE;
        } else {
            process.env.K_SERVICE = previous;
        }
    }
}

function allowRecordsRead(req, res) {
    withCloudRun(() => {
        let allowed = false;
        requirePermission('records:read')(req, res, () => {
            allowed = true;
        });
        expect(allowed, 'a READ user is allowed into the handler').to.equal(true);
        expect(res.status.called, 'permission gate must not respond').to.equal(false);
    });
}

function stubViewFetch() {
    const fetchStub = sinon.stub().resolves({
        ok: true,
        status: 200,
        json: async () => ({ rows: [], total_rows: 0, offset: 0 })
    });
    global.fetch = fetchStub;
    return fetchStub;
}

function assertBoundedView(res, fetchStub, viewName) {
    const status = res.status.called ? res.status.firstCall.args[0] : 200;
    if (!fetchStub.called) {
        expect(status, 'refusal must happen before a database request').to.equal(400);
        expect(res.json.calledOnce).to.equal(true);
        return;
    }

    expect(fetchStub.calledOnce, 'one view request').to.equal(true);
    const url = String(fetchStub.firstCall.args[0]);
    expect(url).to.include(`/_design/basic/_view/${viewName}`);
    const params = viewParams(url);
    const limit = Number(params.get('limit'));
    expect(params.has('limit'), `limit missing from ${url}`).to.equal(true);
    expect(Number.isInteger(limit), `limit in ${url}`).to.equal(true);
    expect(limit, `limit in ${url}`).to.be.within(1, MAX_LIMIT);
    if (params.has('skip')) {
        const skip = Number(params.get('skip'));
        expect(Number.isInteger(skip), `skip in ${url}`).to.equal(true);
        expect(skip, `skip in ${url}`).to.be.within(0, MAX_OFFSET);
    }
    if (res.status.called) {
        expect(status).to.not.be.oneOf([500, 503]);
    }
}

describe('uncapped view page size', () => {
    afterEach(() => {
        sinon.restore();
        delete global.fetch;
    });

    it('parses the attack query as decimal strings', () => {
        const parsed = parseAppQuery('type=modified&offset=10000000&limit=1000000');
        expect(parsed).to.deep.equal({
            type: 'modified',
            offset: '10000000',
            limit: '1000000'
        });
    });

    describe('GET /recent-activity', () => {
        async function run(search) {
            const req = {
                query: parseAppQuery(search),
                dbCookie: 'session-cookie',
                user: readUser()
            };
            const res = mockRes();
            allowRecordsRead(req, res);
            const fetchStub = stubViewFetch();
            await getRecentActivity(req, res);
            return { res, fetchStub };
        }

        for (const [type, viewName] of Object.entries(RECENT_VIEWS)) {
            it(`does not forward offset 10000000 and limit 1000000 for type ${type}`, async () => {
                const { res, fetchStub } = await run(
                    `type=${type}&offset=10000000&limit=1000000`
                );
                assertBoundedView(res, fetchStub, viewName);
            });
        }

        it('does not forward a huge offset when limit stays at the default page', async () => {
            const { res, fetchStub } = await run('type=modified&offset=10000000');
            assertBoundedView(res, fetchStub, RECENT_VIEWS.modified);
        });

        it('does not forward a huge limit when offset stays at zero', async () => {
            const { res, fetchStub } = await run('type=modified&offset=0&limit=1000000');
            assertBoundedView(res, fetchStub, RECENT_VIEWS.modified);
        });

        it('does not forward limit 101 or offset 101', async () => {
            const { res, fetchStub } = await run('type=modified&offset=101&limit=101');
            assertBoundedView(res, fetchStub, RECENT_VIEWS.modified);
        });
    });

    describe('GET /waitlist', () => {
        async function run(search) {
            const req = {
                query: parseAppQuery(search),
                dbCookie: 'session-cookie',
                user: readUser()
            };
            const res = mockRes();
            allowRecordsRead(req, res);
            const fetchStub = stubViewFetch();
            await getWaitlist(req, res);
            return { res, fetchStub };
        }

        for (const [type, viewName] of Object.entries({
            veterans: 'waitlist_veterans',
            guardians: 'waitlist_guardians'
        })) {
            it(`does not forward offset 10000000 and limit 1000000 for ${type}`, async () => {
                const { res, fetchStub } = await run(
                    `type=${type}&offset=10000000&limit=1000000`
                );
                assertBoundedView(res, fetchStub, viewName);
                if (fetchStub.called) {
                    expect(viewParams(fetchStub.firstCall.args[0]).get('include_docs')).to.equal('true');
                }
            });
        }
    });

    describe('GET /search', () => {
        it('does not forward limit 1000000 on the name view', async () => {
            const req = {
                query: parseAppQuery('lastname=&status=All&flight=All&limit=1000000'),
                dbCookie: 'session-cookie',
                user: readUser()
            };
            const res = mockRes();
            allowRecordsRead(req, res);
            const fetchStub = stubViewFetch();
            await getSearch(req, res, () => {});
            assertBoundedView(res, fetchStub, 'all_by_name');
        });
    });

    describe('GET /veterans/search', () => {
        it('does not forward limit 1000000', async () => {
            const req = {
                query: parseAppQuery('paired=false&status=Active&lastname=&limit=1000000'),
                dbCookie: 'session-cookie',
                user: readUser()
            };
            const res = mockRes();
            allowRecordsRead(req, res);
            const fetchStub = stubViewFetch();
            await searchUnpairedVeterans(req, res);
            assertBoundedView(res, fetchStub, 'unpaired_veterans_by_last_name');
        });
    });
});
