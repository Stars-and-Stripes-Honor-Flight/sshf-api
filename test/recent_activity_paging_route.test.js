/**
 * GET /recent-activity envelope, path A, and filtered path B (issue #207).
 *
 * These tests fail until routes/recent-activity.js returns
 * {rows, total_rows, offset, has_more} and applies the filters in
 * test/recent_activity_paging_contract.js. No production code is added
 * in this phase.
 *
 * Path A (no real filter): one view read whose query is today's
 * (skip only when offset > 0, limit equal to the page size, descending,
 * no startkey, no endkey, no limit+1). total_rows is the view total.
 * has_more is offset + rows.length < total_rows. Rows are
 * RecentActivityEntry objects, so value.last is not copied out.
 *
 * Path B (lastname, recby, from, or to): one descending read with
 * limit 10000 and no skip. startkey and endkey are JSON strings.
 * Date filtering is that key range only. Node keeps
 * lastNamePrefixMatch(value.last, lastname) and a lowercase contains
 * on value.recby, preserves view order, and pages with pageFromArray.
 * total_rows is the filtered length, not the view total. A read of at
 * least 10000 rows console.warns the waitlist-style message. A missing
 * last or recby does not match that filter and does not throw.
 * Validation is 400 and does not fetch. A not-ok read is 500
 * "Failed to retrieve recent activity". DatabaseSessionError is 503.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { getRecentActivity } from '../routes/recent-activity.js';
import { DatabaseSessionError } from '../utils/db.js';
import { lastNamePrefixMatch, pageFromArray } from '../models/paged_response.js';
import {
    ACTIVITY_FETCH_LIMIT,
    ACTIVITY_VIEWS,
    FROM_ERROR,
    RANGE_ERROR,
    TO_ERROR,
    activityPlan,
    truncationWarning
} from './recent_activity_paging_contract.js';

const ROWS = [
    row('a', {
        key: '2026-06-03T10:00:00Z',
        last: "O'Brien",
        name: "Lou O'Brien",
        recby: 'Quinn Editor'
    }),
    row('b', {
        key: '2026-06-02T10:00:00Z',
        last: 'Sampleton',
        name: 'Rae Sampleton',
        recby: 'Pat Clerk'
    }),
    row('c', {
        key: '2026-05-01T10:00:00Z',
        last: 'St. John',
        name: 'Lou St. John',
        recby: 'Quinn Editor'
    }),
    row('d', {
        key: '2026-04-01T10:00:00Z',
        last: 'Booker',
        name: 'Nia Booker',
        recby: 'Ada North'
    }),
    row('e', {
        key: '2026-03-01T10:00:00Z',
        last: 'Stone',
        name: 'Bea Stone',
        recby: 'Quinn Editor'
    })
];

function row(id, fields = {}) {
    const key = fields.key || '2026-06-01T12:00:00Z';
    const value = {
        type: fields.type || 'Veteran',
        name: fields.name || 'Rae Sampleton',
        city: fields.city || 'Faketown, WI',
        appdate: fields.appdate || '2024-03-15',
        recdate: fields.recdate || key,
        change: fields.change || ''
    };
    if (fields.includeRecby !== false) {
        value.recby = fields.recby === undefined ? 'Quinn Editor' : fields.recby;
    }
    if (fields.includeLast !== false && fields.last !== undefined) {
        value.last = fields.last;
    }
    if (fields.value === null) {
        return { id, key };
    }
    return { id, key, value };
}

function parseCall(url) {
    const text = String(url);
    const query = text.includes('?') ? text.slice(text.indexOf('?') + 1) : '';
    const params = new URLSearchParams(query);
    const jsonParam = (name) => {
        const raw = params.get(name);
        return raw === null ? null : JSON.parse(raw);
    };
    const viewMatch = text.match(/_view\/([A-Za-z0-9_]+)/);
    return {
        href: text,
        view: viewMatch ? viewMatch[1] : '',
        descending: params.get('descending'),
        limit: params.get('limit'),
        skip: params.get('skip'),
        startkey: jsonParam('startkey'),
        endkey: jsonParam('endkey'),
        key: jsonParam('key'),
        reduce: params.get('reduce'),
        includeDocs: params.get('include_docs'),
        inclusiveEnd: params.get('inclusive_end')
    };
}

function jsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function toEntry(viewRow) {
    const value = viewRow.value || {};
    return {
        id: viewRow.id,
        type: value.type || '',
        name: value.name || '',
        city: value.city || '',
        appdate: value.appdate || '',
        recdate: value.recdate || '',
        recby: value.recby || '',
        change: value.change || ''
    };
}

function matches(viewRow, query) {
    const plan = activityPlan(query);
    if (plan.filters.lastnameKey) {
        if (!lastNamePrefixMatch(viewRow.value?.last, query.lastname)) {
            return false;
        }
    }
    if (plan.filters.recby) {
        const haystack = String(viewRow.value?.recby ?? '').toLowerCase();
        if (!haystack.includes(plan.filters.recby)) {
            return false;
        }
    }
    return true;
}

function filteredPage(query, viewRows) {
    const plan = activityPlan(query);
    const filtered = viewRows.filter((viewRow) => matches(viewRow, query));
    const paged = pageFromArray(filtered, plan.offset, plan.limit);
    return {
        plan,
        body: {
            rows: paged.rows.map(toEntry),
            total_rows: paged.total_rows,
            offset: paged.offset,
            has_more: paged.has_more
        }
    };
}

describe('GET /recent-activity paging and filters', () => {
    let req;
    let res;
    let warn;

    beforeEach(() => {
        req = {
            query: { type: 'modified' },
            dbCookie: 'auth-cookie'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        warn = sinon.stub(console, 'warn');
    });

    afterEach(() => {
        sinon.restore();
    });

    async function run(query, payload, { rejectWith = null, fail = false } = {}) {
        req.query = query;
        const seen = [];
        global.fetch = sinon.stub().callsFake(async (url) => {
            seen.push(parseCall(url));
            if (rejectWith) {
                throw rejectWith;
            }
            if (fail) {
                return jsonResponse({ error: 'not_found', reason: 'hidden' }, 500);
            }
            return jsonResponse(payload);
        });
        await getRecentActivity(req, res);
        const lastStatusCall = res.status.callCount > 0 ? res.status.lastCall : null;
        const lastJsonCall = res.json.callCount > 0 ? res.json.lastCall : null;
        return {
            seen,
            status: lastStatusCall ? lastStatusCall.args[0] : (lastJsonCall ? 200 : undefined),
            body: lastJsonCall ? lastJsonCall.args[0] : undefined
        };
    }

    function expectPathA(call, plan) {
        expect(call.href).to.include(`/_design/basic/_view/${plan.view}`);
        expect(call.view).to.equal(plan.view);
        expect(call.descending).to.equal('true');
        expect(call.limit).to.equal(String(plan.limit));
        expect(call.limit).to.not.equal(String(plan.limit + 1));
        expect(call.limit).to.not.equal(String(ACTIVITY_FETCH_LIMIT));
        expect(call.skip).to.equal(plan.offset > 0 ? String(plan.offset) : null);
        expect(call.startkey).to.equal(null);
        expect(call.endkey).to.equal(null);
        expect(call.key).to.equal(null);
        expect(call.reduce).to.equal(null);
        expect(call.includeDocs).to.equal(null);
    }

    function expectPathB(call, plan) {
        expect(call.href).to.include(`/_design/basic/_view/${plan.view}`);
        expect(call.view).to.equal(plan.view);
        expect(call.descending).to.equal('true');
        expect(call.limit).to.equal(String(ACTIVITY_FETCH_LIMIT));
        expect(call.skip).to.equal(null);
        expect(call.startkey).to.equal(plan.startkey);
        expect(call.endkey).to.equal(plan.endkey);
        expect(call.key).to.equal(null);
        expect(call.reduce).to.equal(null);
        expect(call.includeDocs).to.equal(null);
        expect(call.inclusiveEnd).to.equal(null);
    }

    describe('path A', () => {
        it('returns the view total in an envelope and does not read limit+1', async () => {
            const query = { type: 'modified', offset: 0, limit: 1 };
            const plan = activityPlan(query);
            const viewRows = ROWS.slice(0, 1);
            const result = await run(query, {
                total_rows: 4,
                offset: 0,
                rows: viewRows
            });

            expect(result.seen).to.have.lengthOf(1);
            expectPathA(result.seen[0], plan);
            expect(result.body).to.deep.equal({
                rows: viewRows.map(toEntry),
                total_rows: 4,
                offset: 0,
                has_more: true
            });
            expect(result.body.rows[0]).to.not.have.property('last');
            expect(warn.called).to.equal(false);
        });

        it('uses the view total when the page is shorter than the limit', async () => {
            const query = { type: 'added', limit: 20 };
            const plan = activityPlan(query);
            const viewRows = ROWS.slice(0, 2);
            const result = await run(query, {
                total_rows: 10,
                offset: 0,
                rows: viewRows
            });

            expect(result.seen).to.have.lengthOf(1);
            expectPathA(result.seen[0], plan);
            expect(result.body.total_rows).to.equal(10);
            expect(result.body.rows).to.have.lengthOf(2);
            expect(result.body.has_more).to.equal(true);
            expect(result.body.offset).to.equal(0);
        });

        it('sets has_more false on the last page and echoes offset', async () => {
            const query = { type: 'call', offset: 3, limit: 2 };
            const plan = activityPlan(query);
            const viewRows = ROWS.slice(0, 1);
            const result = await run(query, {
                total_rows: 4,
                offset: 3,
                rows: viewRows
            });

            expectPathA(result.seen[0], plan);
            expect(result.seen[0].skip).to.equal('3');
            expect(result.seen[0].limit).to.equal('2');
            expect(result.body).to.deep.equal({
                rows: viewRows.map(toEntry),
                total_rows: 4,
                offset: 3,
                has_more: false
            });
        });

        it('returns empty rows when offset is past the end', async () => {
            const query = { type: 'flight', offset: 30, limit: 20 };
            const result = await run(query, {
                total_rows: 5,
                offset: 30,
                rows: []
            });

            expect(result.seen).to.have.lengthOf(1);
            expectPathA(result.seen[0], activityPlan(query));
            expect(result.body).to.deep.equal({
                rows: [],
                total_rows: 5,
                offset: 30,
                has_more: false
            });
        });

        it('keeps blank filters on the unfiltered read for every type', async () => {
            for (const type of Object.keys(ACTIVITY_VIEWS)) {
                const query = {
                    type,
                    lastname: "'. '",
                    recby: '   ',
                    from: '',
                    to: '  ',
                    limit: 40
                };
                const result = await run(query, {
                    total_rows: 0,
                    offset: 0,
                    rows: []
                });
                expect(result.seen, type).to.have.lengthOf(1);
                expectPathA(result.seen[0], activityPlan(query));
                expect(result.body, type).to.deep.equal({
                    rows: [],
                    total_rows: 0,
                    offset: 0,
                    has_more: false
                });
            }
        });
    });

    describe('path B', () => {
        const shapes = [
            ['lastname', { lastname: 'st. john' }],
            ['recby', { recby: '  QUINN  ' }],
            ['from date', { from: '2026-06-01' }],
            ['to date', { to: '2026-06-02' }],
            ['timestamps', { from: '2026-04-01T00:00:00Z', to: '2026-06-03T10:00:00.500Z' }],
            ['combined', {
                lastname: 's',
                recby: 'quinn',
                from: '2026-01-01',
                to: '2026-12-31'
            }]
        ];

        for (const type of Object.keys(ACTIVITY_VIEWS)) {
            for (const [label, filters] of shapes) {
                it(`filters ${type} by ${label}`, async () => {
                    const query = { type, limit: 20, offset: 0, ...filters };
                    const expected = filteredPage(query, ROWS);
                    const result = await run(query, {
                        total_rows: 99999,
                        offset: 0,
                        rows: ROWS
                    });

                    expect(result.seen).to.have.lengthOf(1);
                    expect(expected.plan.path).to.equal('B');
                    expectPathB(result.seen[0], expected.plan);
                    expect(result.body).to.deep.equal(expected.body);
                    expect(result.body.total_rows).to.not.equal(99999);
                    expect(result.body.rows.every((entry) => !Object.hasOwn(entry, 'last'))).to.equal(true);
                    expect(warn.called).to.equal(false);
                });
            }
        }

        it('preserves view order and pages the filtered set', async () => {
            const query = { type: 'modified', lastname: 's', offset: 1, limit: 1 };
            const expected = filteredPage(query, ROWS);
            const result = await run(query, {
                total_rows: 99999,
                offset: 0,
                rows: ROWS
            });

            expectPathB(result.seen[0], expected.plan);
            expect(result.seen[0].skip).to.equal(null);
            expect(result.seen[0].limit).to.equal('10000');
            expect(expected.body.total_rows).to.equal(3);
            expect(expected.body.rows.map((entry) => entry.id)).to.deep.equal(['c']);
            expect(expected.body.has_more).to.equal(true);
            expect(result.body).to.deep.equal(expected.body);
        });

        it('matches a last-name prefix and not a contains', async () => {
            const prefixQuery = { type: 'pairing', lastname: 'sam' };
            const containsQuery = { type: 'pairing', lastname: 'ample' };
            const prefix = await run(prefixQuery, { total_rows: 5, rows: ROWS });
            const contains = await run(containsQuery, { total_rows: 5, rows: ROWS });

            expect(prefix.body).to.deep.equal(filteredPage(prefixQuery, ROWS).body);
            expect(contains.body).to.deep.equal(filteredPage(containsQuery, ROWS).body);
        });

        it('matches recby as a case-insensitive contains', async () => {
            const query = { type: 'flight', recby: 'EDIT' };
            const result = await run(query, { total_rows: 80, rows: ROWS });

            expect(result.body).to.deep.equal(filteredPage(query, ROWS).body);
            expect(result.seen[0].startkey).to.equal(null);
            expect(result.seen[0].endkey).to.equal(null);
            expect(result.seen[0].limit).to.equal('10000');
        });

        it('does not drop rows in Node because of their key', async () => {
            const query = { type: 'call', from: '2026-06-03', to: '2026-06-03' };
            const result = await run(query, {
                total_rows: 1,
                rows: ROWS
            });

            expect(result.seen[0].startkey).to.equal('2026-06-03\ufff0');
            expect(result.seen[0].endkey).to.equal('2026-06-03');
            expect(result.body.rows.map((entry) => entry.id)).to.deep.equal(ROWS.map((entry) => entry.id));
            expect(result.body.total_rows).to.equal(ROWS.length);
        });

        it('skips a row with no last or no recby for that filter', async () => {
            const mixed = [
                row('kept', { last: 'Sampleton', recby: 'Quinn Editor' }),
                row('no-last', { includeLast: false, recby: 'Quinn Editor', name: 'Rae Sampleton' }),
                row('no-recby', { last: 'Sampleton', includeRecby: false, name: 'Rae Sampleton' }),
                row('no-value', { value: null })
            ];
            const lastQuery = { type: 'modified', lastname: 'sam' };
            const userQuery = { type: 'modified', recby: 'quinn' };
            const byLast = await run(lastQuery, { total_rows: 4, rows: mixed });
            const byUser = await run(userQuery, { total_rows: 4, rows: mixed });

            expect(byLast.body).to.deep.equal(filteredPage(lastQuery, mixed).body);
            expect(byUser.body).to.deep.equal(filteredPage(userQuery, mixed).body);
        });

        it('warns when the bounded read returns 10000 rows', async () => {
            const viewRows = Array.from({ length: ACTIVITY_FETCH_LIMIT }, (_, index) => row(`n-${index}`, {
                key: '2026-06-01T00:00:00Z',
                last: index % 2 === 0 ? 'Sampleton' : 'Booker',
                recby: 'Quinn Editor'
            }));
            const result = await run({ type: 'added', lastname: 'sam', limit: 20 }, {
                total_rows: 10000,
                rows: viewRows
            });

            expect(result.seen).to.have.lengthOf(1);
            expect(result.seen[0].limit).to.equal('10000');
            expect(result.seen[0].view).to.equal('admin_recent_additions');
            expect(warn.calledOnce).to.equal(true);
            expect(warn.firstCall.args[0]).to.equal(truncationWarning('admin_recent_additions'));
            expect(result.body.total_rows).to.equal(5000);
            expect(result.body.rows).to.have.lengthOf(20);
            expect(result.body.has_more).to.equal(true);
            expect(result.body.offset).to.equal(0);
        });

        it('does not warn when the bounded read returns 9999 rows', async () => {
            const viewRows = Array.from({ length: ACTIVITY_FETCH_LIMIT - 1 }, (_, index) => row(`n-${index}`, {
                last: 'Sampleton',
                recby: 'Quinn Editor'
            }));
            const result = await run({ type: 'modified', recby: 'quinn' }, {
                total_rows: viewRows.length,
                rows: viewRows
            });

            expect(warn.called).to.equal(false);
            expect(result.body.total_rows).to.equal(ACTIVITY_FETCH_LIMIT - 1);
            expect(result.body.has_more).to.equal(true);
        });

        it('returns 400 for a bad from, a bad to, and from later than to without fetching', async () => {
            const cases = [
                [{ type: 'modified', from: 'nope' }, FROM_ERROR],
                [{ type: 'modified', from: '2026-02-31' }, FROM_ERROR],
                [{ type: 'added', to: '2026-04-31' }, TO_ERROR],
                [{ type: 'flight', from: '2026-12-14', to: '2026-12-13' }, RANGE_ERROR]
            ];
            for (const [query, error] of cases) {
                const result = await run(query, { rows: ROWS });
                expect(result.status, error).to.equal(400);
                expect(result.body, error).to.deep.equal({ error });
                expect(result.seen, error).to.have.lengthOf(0);
            }
        });

        it('returns 500 when the filtered read is not ok', async () => {
            const result = await run(
                { type: 'pairing', lastname: 'sam' },
                { rows: [] },
                { fail: true }
            );

            expect(result.seen).to.have.lengthOf(1);
            expectPathB(result.seen[0], activityPlan({ type: 'pairing', lastname: 'sam' }));
            expect(result.status).to.equal(500);
            expect(result.body).to.deep.equal({ error: 'Failed to retrieve recent activity' });
        });

        it('returns 503 when the filtered read cannot get a database session', async () => {
            const result = await run(
                { type: 'modified', from: '2026-01-01' },
                { rows: [] },
                { rejectWith: new DatabaseSessionError('Database session could not be established') }
            );

            expect(result.status).to.equal(503);
            expect(result.body.error).to.include('Database session could not be established');
            const viewCalls = result.seen.filter((call) => call.view === 'admin_recent_changes');
            expect(viewCalls.length).to.be.at.least(1);
            expect(viewCalls[0].limit).to.equal('10000');
            expect(viewCalls[0].endkey).to.equal('2026-01-01');
            expect(viewCalls[0].descending).to.equal('true');
        });
    });
});
