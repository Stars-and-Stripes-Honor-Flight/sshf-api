/**
 * GET /review/applications paging and GET /review/applications/counts (issue #208).
 *
 * listReviewApplications already exists. listReviewApplicationCounts does not.
 * These tests fail until offset, type, lastname, has_more, exact total_rows,
 * and the counts route are implemented. No production code is added here.
 *
 * CouchDB's list limit is the page size plus one. Page size uses the shared
 * strict parser (1-100, default 25): 9999 is page 100 and couch limit 101;
 * limit 0 and "10abc" are page 25 and couch limit 26; "abc" stays page 25
 * and couch limit 26. test/review-applications.test.js expects those same
 * couch limits.
 *
 * Pinned list contract. Every 200 body is exactly
 * { rows, total_rows, offset, has_more }. rows are ReviewApplicationSummary.
 * offset is the parsed request offset. CouchDB's own total_rows and offset
 * are not copied through.
 *
 * A. Status only (no type, or lastname that normalizes to empty):
 *    new_apps startkey [status, "9"], endkey [status, "0"], descending=true,
 *    limit = page size + 1, skip = offset only when offset > 0.
 *    No reduce, group_level, or include_docs on that query.
 *    total_rows is apps_by_status_type?reduce=true&group_level=1
 *    startkey [status], endkey [status, {}]. An empty rows array means 0.
 *    The count is rows[0].value. has_more comes from splitLimitPlusOne
 *    (an extra fetched row), including when that disagrees with total_rows.
 *    Row order is the view order.
 *
 * B. Status and type, no lastnameKey:
 *    apps_by_status_type reduce=false, descending=true,
 *    startkey [status, type, "9"], endkey [status, type, "0"],
 *    same skip and limit-plus-one rule.
 *    total_rows is the same view reduce=true&group_level=2
 *    startkey [status, type], endkey [status, type, {}].
 *    Row order is the view order.
 *
 * C. Any non-empty lastnameKey, with or without type:
 *    apps_by_status_last_name, no descending and no skip,
 *    startkey [status, prefixRange.startkey],
 *    endkey [status, prefixRange.endkey], limit=10000.
 *    Type is applied in Node. Rows are sorted by appdate newest first,
 *    then id ascending. pageFromArray supplies total_rows, offset, and has_more.
 *    A view read of 10000 rows console.warns a message containing 10000.
 *    The warn follows the view read, before the type filter.
 *
 * Invalid type is 400 "Application type must be VeteranApp or GuardianApp"
 * and does not fetch. Limit uses the shared strict page parser (1-100,
 * default 25), so "10abc" is page size 25 and the view limit is 26.
 *
 * Counts: export listReviewApplicationCounts. One query,
 * apps_by_status_type?reduce=true&group_level=2, with no startkey, endkey,
 * key, skip, limit, or descending. Query parameters are ignored.
 * Body is exactly { counts, by_type }. counts and by_type each have
 * New, Hold, Accepted, Rejected, Trash in that order. by_type[status] has
 * VeteranApp then GuardianApp. Missing groups are 0. counts[status] is the
 * sum of those two types. Unknown statuses and types are omitted.
 * A database error is 500 { error: "Failed to count applications" }.
 * A session error is 503.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { listReviewApplications } from '../routes/review-applications.js';
import { prefixRange } from '../models/paged_response.js';
import { clearSessionCache, clearReviewSessionCache } from '../utils/db.js';

const TYPE_ERROR = 'Application type must be VeteranApp or GuardianApp';
const STATUSES = ['New', 'Hold', 'Accepted', 'Rejected', 'Trash'];
const TYPES = ['VeteranApp', 'GuardianApp'];

function viewRow(id, overrides = {}) {
    const value = {
        type: 'VeteranApp',
        appdate: '2024-06-01T15:04:05.000Z',
        app_status: 'New',
        name: 'Rex Sampleton',
        city: 'Faketown WI',
        pairing: 'Guide Sample',
        email: 'rex.sampleton@example.com',
        ipaddr: '203.0.113.10',
        ...overrides
    };
    return {
        id,
        key: [value.app_status, value.appdate],
        value
    };
}

function summaryOf(row) {
    return {
        id: row.id,
        type: row.value.type,
        name: row.value.name,
        city: row.value.city,
        app_date: row.value.appdate.substring(0, 10),
        app_status: row.value.app_status,
        pairing: row.value.pairing,
        email: row.value.email,
        ip_address: row.value.ipaddr
    };
}

function jsonOk(body) {
    return {
        ok: true,
        status: 200,
        json: async () => body
    };
}

function parseViewUrl(url) {
    const parsed = new URL(String(url));
    const jsonParam = (name) => {
        const raw = parsed.searchParams.get(name);
        return raw === null ? null : JSON.parse(raw);
    };
    const viewMatch = parsed.pathname.match(/\/_view\/([^/]+)$/);
    return {
        href: String(url),
        pathname: parsed.pathname,
        view: viewMatch ? viewMatch[1] : '',
        reduce: parsed.searchParams.get('reduce'),
        groupLevel: parsed.searchParams.get('group_level'),
        descending: parsed.searchParams.get('descending'),
        limit: parsed.searchParams.get('limit'),
        skip: parsed.searchParams.get('skip'),
        startkey: jsonParam('startkey'),
        endkey: jsonParam('endkey'),
        key: jsonParam('key'),
        includeDocs: parsed.searchParams.get('include_docs')
    };
}

function expectReviewCookie(call) {
    const headers = call.options?.headers || {};
    expect(headers.Cookie || headers.cookie).to.equal('AuthSession=review');
}

function expectReviewView(call) {
    expect(call.href.startsWith('http://review:5984/hf_apps/_design/hf-app-review/_view/')).to.equal(true);
    expectReviewCookie(call);
}

describe('GET /review/applications paging', () => {
    let req;
    let res;
    const originalEnv = {};

    before(() => {
        ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME'].forEach((key) => {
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
        req = {
            params: {},
            query: {},
            body: {},
            user: { firstName: 'Admin', lastName: 'User' },
            dbCookie: 'AuthSession=main',
            reviewDbCookie: 'AuthSession=review'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
    });

    afterEach(() => {
        sinon.restore();
    });

    async function list(query, respond) {
        req.query = query;
        const seen = [];
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            const call = { ...parseViewUrl(url), options: options || {} };
            seen.push(call);
            return respond(call);
        });
        await listReviewApplications(req, res);
        return {
            seen,
            status: res.status.firstCall ? res.status.firstCall.args[0] : undefined,
            body: res.json.firstCall ? res.json.firstCall.args[0] : undefined
        };
    }

    function statusRespond(pageRows, countValue, countKey) {
        return (call) => {
            if (call.reduce === 'true') {
                const rows = countValue === undefined
                    ? []
                    : [{ key: countKey, value: countValue }];
                return jsonOk({ rows });
            }
            return jsonOk({ total_rows: 9999, offset: 77, rows: pageRows });
        };
    }

    function expectStatusPage(call, { status, limit, offset }) {
        expectReviewView(call);
        expect(call.view).to.equal('new_apps');
        expect(call.startkey).to.deep.equal([status, '9']);
        expect(call.endkey).to.deep.equal([status, '0']);
        expect(call.descending).to.equal('true');
        expect(call.skip).to.equal(offset > 0 ? String(offset) : null);
        expect(call.limit).to.equal(String(limit + 1));
        expect(call.reduce).to.equal(null);
        expect(call.groupLevel).to.equal(null);
        expect(call.includeDocs).to.equal(null);
        expect(call.key).to.equal(null);
    }

    function expectStatusCount(call, status) {
        expectReviewView(call);
        expect(call.view).to.equal('apps_by_status_type');
        expect(call.reduce).to.equal('true');
        expect(call.groupLevel).to.equal('1');
        expect(call.startkey).to.deep.equal([status]);
        expect(call.endkey).to.deep.equal([status, {}]);
        expect(call.descending).to.equal(null);
        expect(call.skip).to.equal(null);
        expect(call.limit).to.equal(null);
        expect(call.key).to.equal(null);
    }

    function expectTypePage(call, { status, type, limit, offset }) {
        expectReviewView(call);
        expect(call.view).to.equal('apps_by_status_type');
        expect(call.reduce).to.equal('false');
        expect(call.groupLevel).to.equal(null);
        expect(call.descending).to.equal('true');
        expect(call.startkey).to.deep.equal([status, type, '9']);
        expect(call.endkey).to.deep.equal([status, type, '0']);
        expect(call.skip).to.equal(offset > 0 ? String(offset) : null);
        expect(call.limit).to.equal(String(limit + 1));
        expect(call.includeDocs).to.equal(null);
    }

    function expectTypeCount(call, status, type) {
        expectReviewView(call);
        expect(call.view).to.equal('apps_by_status_type');
        expect(call.reduce).to.equal('true');
        expect(call.groupLevel).to.equal('2');
        expect(call.startkey).to.deep.equal([status, type]);
        expect(call.endkey).to.deep.equal([status, type, {}]);
        expect(call.descending).to.equal(null);
        expect(call.skip).to.equal(null);
        expect(call.limit).to.equal(null);
    }

    it('returns a status page with has_more, the request offset, and the grouped count', async () => {
        const older = viewRow('app-older', { appdate: '2024-01-01T00:00:00.000Z' });
        const newer = viewRow('app-newer', { appdate: '2024-06-01T15:04:05.000Z' });
        const result = await list({}, statusRespond([older, newer], 42, ['New']));

        expect(result.status).to.equal(200);
        expect(result.seen).to.have.length(2);
        expectStatusPage(result.seen.find((call) => call.reduce !== 'true'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
        expectStatusCount(result.seen.find((call) => call.reduce === 'true'), 'New');
        expect(Object.keys(result.body).sort()).to.deep.equal(['has_more', 'offset', 'rows', 'total_rows']);
        expect(result.body.total_rows).to.equal(42);
        expect(result.body.offset).to.equal(0);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.rows).to.deep.equal([summaryOf(older), summaryOf(newer)]);
    });

    it('skips only when offset is greater than 0 and echoes that offset', async () => {
        const row = viewRow('app-hold', { app_status: 'Hold' });
        const result = await list(
            { status: 'Hold', limit: '50', offset: '10' },
            statusRespond([row], 80, ['Hold'])
        );

        expect(result.status).to.equal(200);
        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'Hold',
            limit: 50,
            offset: 10
        });
        expectStatusCount(result.seen.find((call) => call.reduce === 'true'), 'Hold');
        expect(result.body).to.deep.equal({
            rows: [summaryOf(row)],
            total_rows: 80,
            offset: 10,
            has_more: false
        });
    });

    it('queries limit 101 when the page size is capped at 100', async () => {
        const pageRows = Array.from({ length: 101 }, (_, index) => viewRow(`app-${index}`));
        const result = await list({ limit: '9999' }, statusRespond(pageRows, 900, ['New']));
        const page = result.seen.find((call) => call.view === 'new_apps');

        expectStatusPage(page, { status: 'New', limit: 100, offset: 0 });
        expect(result.body.rows).to.have.length(100);
        expect(result.body.rows[0].id).to.equal('app-0');
        expect(result.body.rows[99].id).to.equal('app-99');
        expect(result.body.has_more).to.equal(true);
        expect(result.body.total_rows).to.equal(900);
        expect(result.body.offset).to.equal(0);
    });

    it('queries limit 26 when limit 0 uses the default page size 25', async () => {
        const rows = [viewRow('app-0'), viewRow('app-1')];
        const result = await list({ limit: '0' }, statusRespond(rows, 2, ['New']));

        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
        expect(result.body.rows).to.deep.equal([summaryOf(rows[0]), summaryOf(rows[1])]);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.total_rows).to.equal(2);
    });

    it('queries limit 26 when limit abc defaults to page size 25', async () => {
        const result = await list({ limit: 'abc' }, statusRespond([], 0, ['New']));

        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
        expect(result.body).to.deep.equal({
            rows: [],
            total_rows: 0,
            offset: 0,
            has_more: false
        });
    });

    it('queries limit 26 when limit 10abc uses the default page size 25', async () => {
        const result = await list({ limit: '10abc' }, statusRespond([], 0, ['New']));

        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
    });

    it('treats offset abc as 0 and does not send skip', async () => {
        const result = await list({ offset: 'abc' }, statusRespond([], 0, ['New']));

        expect(result.body.offset).to.equal(0);
        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
    });

    it('clamps offset 10001 to 10000 and sends that skip', async () => {
        const result = await list({ offset: '10001' }, statusRespond([], 4, ['New']));

        expect(result.body.offset).to.equal(10000);
        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 10000
        });
        expect(result.body.total_rows).to.equal(4);
        expect(result.body.rows).to.deep.equal([]);
        expect(result.body.has_more).to.equal(false);
    });

    it('sets has_more false when the view returns exactly the page size', async () => {
        const rows = [viewRow('app-0'), viewRow('app-1')];
        const result = await list({ limit: '2' }, statusRespond(rows, 2, ['New']));

        expect(result.seen.find((call) => call.view === 'new_apps').limit).to.equal('3');
        expect(result.body.rows.map((row) => row.id)).to.deep.equal(['app-0', 'app-1']);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.total_rows).to.equal(2);
    });

    it('drops the extra row and sets has_more when the view returns page size plus one', async () => {
        const rows = [viewRow('app-0'), viewRow('app-1'), viewRow('app-2')];
        const result = await list({ limit: '2' }, statusRespond(rows, 9, ['New']));

        expect(result.body.rows.map((row) => row.id)).to.deep.equal(['app-0', 'app-1']);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.total_rows).to.equal(9);
    });

    it('takes has_more from the extra row when the grouped count is larger', async () => {
        const rows = [viewRow('app-0'), viewRow('app-1')];
        const result = await list({}, statusRespond(rows, 100, ['New']));

        expect(result.body.rows).to.have.length(2);
        expect(result.body.total_rows).to.equal(100);
        expect(result.body.has_more).to.equal(false);
    });

    it('uses total_rows 0 when the grouped count has no row', async () => {
        const result = await list({ status: 'Trash' }, statusRespond([viewRow('app-0')], undefined, ['Trash']));
        const count = result.seen.find((call) => call.reduce === 'true');

        expect(count, 'grouped count query').to.exist;
        expectStatusCount(count, 'Trash');
        expect(result.body.total_rows).to.equal(0);
        expect(result.body.rows).to.deep.equal([summaryOf(viewRow('app-0'))]);
        expect(result.body.has_more).to.equal(false);
    });

    for (const type of ['Veteran', '', ' GuardianApp', 'veteranapp']) {
        it(`returns 400 and does not fetch when type is ${JSON.stringify(type)}`, async () => {
            global.fetch = sinon.stub().resolves({
                ok: true,
                status: 200,
                json: async () => ({ total_rows: 0, offset: 0, rows: [] })
            });
            req.query = { type };

            await listReviewApplications(req, res);

            expect(res.status.firstCall && res.status.firstCall.args[0]).to.equal(400);
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: TYPE_ERROR });
            expect(global.fetch.called).to.equal(false);
        });
    }

    it('lists one status and type from apps_by_status_type in view order', async () => {
        const older = viewRow('app-older', {
            type: 'GuardianApp',
            app_status: 'Accepted',
            appdate: '2024-01-01T00:00:00.000Z',
            name: 'Guin Sample'
        });
        const newer = viewRow('app-newer', {
            type: 'GuardianApp',
            app_status: 'Accepted',
            appdate: '2024-08-01T00:00:00.000Z',
            name: 'Guin Sample'
        });
        const result = await list(
            { status: 'Accepted', type: 'GuardianApp', limit: '1' },
            statusRespond([older, newer], 6, ['Accepted', 'GuardianApp'])
        );
        const page = result.seen.find((call) => call.reduce === 'false');
        const count = result.seen.find((call) => call.reduce === 'true');

        expect(result.seen).to.have.length(2);
        expectTypePage(page, { status: 'Accepted', type: 'GuardianApp', limit: 1, offset: 0 });
        expectTypeCount(count, 'Accepted', 'GuardianApp');
        expect(result.body).to.deep.equal({
            rows: [summaryOf(older)],
            total_rows: 6,
            offset: 0,
            has_more: true
        });
    });

    it('skips on the type view when offset is greater than 0', async () => {
        const result = await list(
            { status: 'Hold', type: 'VeteranApp', offset: '4', limit: '2' },
            statusRespond([], 0, ['Hold', 'VeteranApp'])
        );

        const page = result.seen.find((call) => call.reduce === 'false');
        expect(page, 'apps_by_status_type page query').to.exist;
        expectTypePage(page, {
            status: 'Hold',
            type: 'VeteranApp',
            limit: 2,
            offset: 4
        });
        expect(result.body.offset).to.equal(4);
        expect(result.body.total_rows).to.equal(0);
        expect(result.body.has_more).to.equal(false);
    });

    it('searches a last-name prefix, sorts newest first, and pages in memory', async () => {
        const warn = sinon.spy(console, 'warn');
        const range = prefixRange("O'Sample");
        const rows = [
            viewRow('app-c', { appdate: '2024-03-01T00:00:00.000Z', name: 'Rex Sample' }),
            viewRow('app-b', { appdate: '2024-06-01T00:00:00.000Z', name: 'Rex Sample' }),
            viewRow('app-a', { appdate: '2024-06-01T00:00:00.000Z', name: 'Ada Sample' }),
            viewRow('app-d', { appdate: '2024-01-01T00:00:00.000Z', name: 'Rex Sample' }),
            viewRow('app-e', { appdate: '2024-07-01T00:00:00.000Z', name: 'Rex Sample' })
        ];
        const result = await list({ status: 'Rejected', lastname: "O'Sample", offset: '1', limit: '2' }, (call) => {
            if (call.view === 'apps_by_status_last_name') {
                return jsonOk({ rows });
            }
            return jsonOk({ total_rows: 9999, offset: 77, rows: [viewRow('wrong-view')] });
        });
        expect(result.seen).to.have.length(1);
        expect(result.seen[0].view).to.equal('apps_by_status_last_name');
        const query = result.seen[0];
        expectReviewView(query);
        expect(query.descending).to.equal(null);
        expect(query.skip).to.equal(null);
        expect(query.reduce).to.equal(null);
        expect(query.limit).to.equal('10000');
        expect(query.startkey).to.deep.equal(['Rejected', range.startkey]);
        expect(query.endkey).to.deep.equal(['Rejected', range.endkey]);
        expect(result.body).to.deep.equal({
            rows: [summaryOf(rows[2]), summaryOf(rows[1])],
            total_rows: 5,
            offset: 1,
            has_more: true
        });
        expect(result.body.rows.map((row) => row.id)).to.deep.equal(['app-a', 'app-b']);
        expect(warn.getCalls().map((call) => call.args.join(' ')).join('\n')).to.not.include('10000');
    });

    it('filters last-name matches by type in Node and counts the filtered rows', async () => {
        const veteran = viewRow('vet-new', {
            type: 'VeteranApp',
            appdate: '2024-02-01T00:00:00.000Z'
        });
        const guardianNew = viewRow('guardian-new', {
            type: 'GuardianApp',
            appdate: '2024-05-01T00:00:00.000Z',
            name: 'Guin Sample'
        });
        const guardianOld = viewRow('guardian-old', {
            type: 'GuardianApp',
            appdate: '2024-01-01T00:00:00.000Z',
            name: 'Guin Sample'
        });
        const result = await list(
            { type: 'GuardianApp', lastname: 'sample', limit: '1' },
            (call) => {
                if (call.view === 'apps_by_status_last_name') {
                    return jsonOk({ rows: [veteran, guardianOld, guardianNew] });
                }
                return jsonOk({ total_rows: 9999, offset: 77, rows: [viewRow('wrong-view')] });
            }
        );

        expect(result.seen.map((call) => call.view)).to.deep.equal(['apps_by_status_last_name']);
        expect(result.seen[0].startkey).to.deep.equal(['New', 'sample']);
        expect(result.body).to.deep.equal({
            rows: [summaryOf(guardianNew)],
            total_rows: 2,
            offset: 0,
            has_more: true
        });
    });

    it('keeps a punctuation-only lastname on the status path', async () => {
        const result = await list({ lastname: " . '" }, statusRespond([], 0, ['New']));

        expect(result.seen.map((call) => call.view).sort()).to.deep.equal([
            'apps_by_status_type',
            'new_apps'
        ]);
        expectStatusPage(result.seen.find((call) => call.view === 'new_apps'), {
            status: 'New',
            limit: 25,
            offset: 0
        });
    });

    it('treats a hyphenated lastname as a last-name filter', async () => {
        const range = prefixRange('O-Sample');
        const result = await list({ lastname: 'O-Sample' }, (call) => {
            if (call.view === 'apps_by_status_last_name') {
                return jsonOk({ rows: [] });
            }
            return jsonOk({ total_rows: 9999, offset: 77, rows: [viewRow('wrong-view')] });
        });

        expect(result.seen[0].view).to.equal('apps_by_status_last_name');
        expect(result.seen[0].startkey).to.deep.equal(['New', range.startkey]);
        expect(result.seen[0].endkey).to.deep.equal(['New', range.endkey]);
        expect(result.body.total_rows).to.equal(0);
        expect(result.body.has_more).to.equal(false);
    });

    it('warns when a last-name read hits 10000 rows and still pages the newest', async () => {
        const warn = sinon.spy(console, 'warn');
        const rows = Array.from({ length: 10000 }, (_, index) => viewRow(
            `app-${String(index).padStart(5, '0')}`,
            { appdate: new Date(Date.UTC(2020, 0, 1) + index * 1000).toISOString() }
        ));
        const newestFirst = [...rows].sort((left, right) => {
            if (left.value.appdate === right.value.appdate) {
                return left.id < right.id ? -1 : 1;
            }
            return left.value.appdate < right.value.appdate ? 1 : -1;
        });
        const result = await list({ lastname: 'sample', limit: '25' }, (call) => {
            if (call.view === 'apps_by_status_last_name') {
                return jsonOk({ rows });
            }
            return jsonOk({ total_rows: 9999, offset: 77, rows: [viewRow('wrong-view')] });
        });

        expect(result.seen).to.have.length(1);
        expect(result.seen[0].view).to.equal('apps_by_status_last_name');
        expect(result.seen[0].limit).to.equal('10000');
        expect(warn.called).to.equal(true);
        expect(warn.getCalls().map((call) => call.args.join(' ')).join('\n')).to.include('10000');
        expect(result.body.total_rows).to.equal(10000);
        expect(result.body.offset).to.equal(0);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.rows).to.have.length(25);
        expect(result.body.rows[0].id).to.equal(newestFirst[0].id);
        expect(result.body.rows[24].id).to.equal(newestFirst[24].id);
    });

    it('returns 500 when a list view request fails', async () => {
        global.fetch = sinon.stub().resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'secret-couch-reason' })
        });

        await listReviewApplications(req, res);

        expect(res.status.calledWith(500)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Failed to list applications' });
    });

    it('returns 503 when the review database session is exhausted', async () => {
        global.fetch = sinon.stub().resolves({ ok: false, status: 401, json: async () => ({}) });

        await listReviewApplications(req, res);

        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
    });
});

describe('GET /review/applications/counts', () => {
    let req;
    let res;
    const originalEnv = {};

    before(() => {
        ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME'].forEach((key) => {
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
        req = {
            params: {},
            query: {},
            body: {},
            reviewDbCookie: 'AuthSession=review'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
    });

    afterEach(() => {
        sinon.restore();
    });

    function zeroCounts() {
        const counts = {};
        const byType = {};
        for (const status of STATUSES) {
            counts[status] = 0;
            byType[status] = { VeteranApp: 0, GuardianApp: 0 };
        }
        return { counts, by_type: byType };
    }

    async function callCounts(query, respond) {
        const mod = await import('../routes/review-applications.js');
        expect(mod.listReviewApplicationCounts, 'routes/review-applications.js must export listReviewApplicationCounts')
            .to.be.a('function');
        req.query = query;
        const seen = [];
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            const call = { ...parseViewUrl(url), options: options || {} };
            seen.push(call);
            return respond(call);
        });
        await mod.listReviewApplicationCounts(req, res);
        return {
            seen,
            status: res.status.firstCall ? res.status.firstCall.args[0] : undefined,
            body: res.json.firstCall ? res.json.firstCall.args[0] : undefined
        };
    }

    function expectCountQuery(call) {
        expectReviewView(call);
        expect(call.view).to.equal('apps_by_status_type');
        expect(call.reduce).to.equal('true');
        expect(call.groupLevel).to.equal('2');
        expect(call.startkey).to.equal(null);
        expect(call.endkey).to.equal(null);
        expect(call.key).to.equal(null);
        expect(call.skip).to.equal(null);
        expect(call.limit).to.equal(null);
        expect(call.descending).to.equal(null);
    }

    it('returns zero-filled counts and a per-type split for every status', async () => {
        const expected = zeroCounts();
        expected.counts.New = 3;
        expected.by_type.New.VeteranApp = 2;
        expected.by_type.New.GuardianApp = 1;
        expected.counts.Accepted = 1;
        expected.by_type.Accepted.GuardianApp = 1;

        const result = await callCounts({}, () => jsonOk({
            rows: [
                { key: ['New', 'VeteranApp'], value: 2 },
                { key: ['New', 'GuardianApp'], value: 1 },
                { key: ['Accepted', 'GuardianApp'], value: 1 }
            ]
        }));

        expect(result.status).to.equal(200);
        expect(result.seen).to.have.length(1);
        expectCountQuery(result.seen[0]);
        expect(Object.keys(result.body).sort()).to.deep.equal(['by_type', 'counts']);
        expect(Object.keys(result.body.counts)).to.deep.equal(STATUSES);
        for (const status of STATUSES) {
            expect(Object.keys(result.body.by_type[status])).to.deep.equal(TYPES);
            expect(result.body.counts[status]).to.equal(
                result.body.by_type[status].VeteranApp + result.body.by_type[status].GuardianApp
            );
        }
        expect(result.body).to.deep.equal(expected);
    });

    it('ignores query parameters and omits unknown statuses and types', async () => {
        const expected = zeroCounts();
        expected.counts.New = 2;
        expected.by_type.New.VeteranApp = 2;

        const result = await callCounts({
            lastname: 'sample',
            status: 'Hold',
            type: 'GuardianApp',
            limit: '1',
            offset: '5'
        }, () => jsonOk({
            rows: [
                { key: ['New', 'VeteranApp'], value: 2 },
                { key: ['New', 'OtherApp'], value: 4 },
                { key: ['Pending', 'VeteranApp'], value: 9 },
                { key: 'New', value: 5 }
            ]
        }));

        expect(result.seen).to.have.length(1);
        expectCountQuery(result.seen[0]);
        expect(result.body).to.deep.equal(expected);
    });

    it('returns 500 when the counts view request fails', async () => {
        const mod = await import('../routes/review-applications.js');
        expect(mod.listReviewApplicationCounts).to.be.a('function');
        global.fetch = sinon.stub().resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'secret-couch-reason' })
        });

        await mod.listReviewApplicationCounts(req, res);

        expect(res.status.calledWith(500)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Failed to count applications' });
    });

    it('returns 503 when the review database session is exhausted', async () => {
        const mod = await import('../routes/review-applications.js');
        expect(mod.listReviewApplicationCounts).to.be.a('function');
        global.fetch = sinon.stub().resolves({ ok: false, status: 401, json: async () => ({}) });

        await mod.listReviewApplicationCounts(req, res);

        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
    });
});
