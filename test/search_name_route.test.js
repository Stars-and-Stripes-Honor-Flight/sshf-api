/**
 * GET /search name paging (issues #205 and #70).
 *
 * getSearch exists. These tests fail until name search uses a true
 * prefix, skip, limit+1, has_more, and exact totals. No production code
 * is added in this phase.
 *
 * Pinned route contract. A 200 body is exactly
 * { total_rows, offset, has_more, rows }. offset is the parsed request
 * offset, not CouchDB's offset. rows keep the list view's id, key, and
 * value. Name values do not gain matched_phone or matched_phone_type.
 *
 * Every name search reads a new lowercased-key view. The type slot is
 * "Veteran", "Guardian", or "*" when type is omitted. "*" is the any-type
 * sentinel, not a query value. Untyped list bounds are
 * [scope..., "*", prefixRange]. Untyped total_rows is one _count read on
 * those same "*" bounds, not a Veteran plus Guardian sum. Typed search
 * uses the requested type for the list and for that one count.
 * GET /search does not read all_by_name, all_by_status_and_name,
 * all_by_flight_and_name, or all_by_phone_number2.
 *
 * The list read uses descending=false, reduce=false, limit = page size + 1,
 * and skip only when offset > 0. It omits group_level, key, and include_docs.
 * Count queries are reduce=true, group_level 1 for [type, last] and 2 for
 * [status|flight, type, last], with the same prefix range. An empty count
 * rows array is 0. The count is rows[0].value. Order is the list read,
 * then that one count.
 *
 * has_more comes from splitLimitPlusOne on the list rows, including when
 * that disagrees with total_rows. A list response that is not ok is 500
 * "Failed to search" and does not issue a count read. A count response
 * that is not ok is 500 "Failed to count search results" and does not
 * fall back to the list total_rows. Validation is 400 and does not fetch.
 * DatabaseSessionError is 503.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { getSearch } from '../routes/search.js';
import {
    COUNT_ERROR,
    SEARCH_ERROR,
    TYPE_ERROR,
    namePlan
} from './search_paging_contract.js';

function parseCall(url, options) {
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
        reduce: params.get('reduce'),
        groupLevel: params.get('group_level'),
        descending: params.get('descending'),
        limit: params.get('limit'),
        skip: params.get('skip'),
        startkey: jsonParam('startkey'),
        endkey: jsonParam('endkey'),
        key: jsonParam('key'),
        includeDocs: params.get('include_docs'),
        options: options || {}
    };
}

function jsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function searchValue(overrides = {}) {
    return {
        type: 'Veteran',
        name: 'Rex Sampleton',
        phone: '608-555-0100',
        city: 'Faketown, WI',
        appdate: '2024-01-15',
        flight: 'SSHF-Nov2024',
        status: 'Active',
        pairing: 'Guin Sample',
        pairingId: 'g1',
        ...overrides
    };
}

function viewRow(id, key, value) {
    return { id, key, value };
}

function expectDesignView(call) {
    expect(call.href).to.include('/_design/basic/_view/');
    expect(call.href).to.not.include('/_design/hf-app-review/');
    const headers = call.options.headers || {};
    expect(headers.Cookie || headers.cookie).to.equal('AuthSession=test');
}

function expectListRead(call, plan) {
    expectDesignView(call);
    expect(call.view).to.equal(plan.listView);
    expect(call.reduce).to.equal(plan.listReduce === null ? null : 'false');
    expect(call.groupLevel).to.equal(null);
    expect(call.descending).to.equal('false');
    expect(call.limit).to.equal(String(plan.couchLimit));
    expect(call.skip).to.equal(plan.offset > 0 ? String(plan.offset) : null);
    expect(call.startkey).to.deep.equal(plan.listStart);
    expect(call.endkey).to.deep.equal(plan.listEnd);
    expect(call.key).to.equal(null);
    expect(call.includeDocs).to.equal(null);
}

function expectCountRead(call, plan, count) {
    expectDesignView(call);
    expect(call.view).to.equal(plan.countView);
    expect(call.reduce).to.equal('true');
    expect(call.groupLevel).to.equal(String(plan.countGroupLevel));
    expect(call.descending).to.equal(null);
    expect(call.limit).to.equal(null);
    expect(call.skip).to.equal(null);
    expect(call.startkey).to.deep.equal(count.start);
    expect(call.endkey).to.deep.equal(count.end);
    expect(call.key).to.equal(null);
    expect(call.includeDocs).to.equal(null);
}

function expectNameReads(seen, plan) {
    expect(seen).to.have.lengthOf(1 + plan.counts.length);
    expectListRead(seen[0], plan);
    plan.counts.forEach((count, index) => {
        expectCountRead(seen[index + 1], plan, count);
    });
}

describe('GET /search name paging', () => {
    let req;
    let res;

    beforeEach(() => {
        req = {
            query: {},
            dbCookie: 'AuthSession=test'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
    });

    afterEach(() => {
        sinon.restore();
    });

    async function run(query, respond) {
        res.status.resetHistory();
        res.json.resetHistory();
        req.query = query;
        const seen = [];
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            const call = parseCall(url, options);
            seen.push(call);
            return respond(call, seen.length - 1);
        });
        await getSearch(req, res, () => {});
        return {
            seen,
            status: res.status.called ? res.status.firstCall.args[0] : (res.json.called ? 200 : undefined),
            body: res.json.called ? res.json.firstCall.args[0] : undefined
        };
    }

    function countBody(value) {
        if (value === 'fail') {
            return jsonResponse({ error: 'missing_view', reason: 'hidden' }, 500);
        }
        if (value === 'empty') {
            return jsonResponse({ rows: [] });
        }
        return jsonResponse({ rows: [{ key: null, value }] });
    }

    function nameRespond(plan, listRows, countValues) {
        return (call, index) => {
            if (index === 0) {
                return jsonResponse({
                    total_rows: 99999,
                    offset: 12345,
                    rows: listRows
                });
            }
            const count = plan.counts[index - 1];
            return countBody(countValues[count.type]);
        };
    }

    it('uses the same lowercased true prefix for SMITH and smith', async () => {
        const rows = [
            viewRow('p1', ['*', 'smith'], searchValue())
        ];
        for (const lastname of ['SMITH', 'smith', "S.M.I.T.H"]) {
            const query = { status: 'All', flight: 'All', lastname, limit: 25 };
            const plan = namePlan(query);
            const result = await run(query, nameRespond(plan, rows, { '*': 1 }));

            expectNameReads(result.seen, plan);
            expect(result.seen.map((call) => call.view)).to.deep.equal([
                'all_by_type_and_name',
                'all_by_type_and_name'
            ]);
            expect(result.seen[0].startkey).to.deep.equal(['*', 'smith']);
            expect(result.seen[0].endkey).to.deep.equal(['*', 'smith\ufff0']);
            expect(result.seen[0].reduce).to.equal('false');
            expect(result.seen[1].startkey).to.deep.equal(['*', 'smith']);
            expect(result.seen[1].reduce).to.equal('true');
            expect(result.seen[1].groupLevel).to.equal('1');
            expect(result.body.total_rows).to.equal(1);
            expect(result.body.offset).to.equal(0);
            expect(result.body.has_more).to.equal(false);
        }
    });

    it('prefixes a status search and reads one any-type count', async () => {
        const query = { status: 'Active', lastname: "O'Sample", limit: 2, offset: 0 };
        const plan = namePlan(query);
        const rows = [
            viewRow('p1', ['Active', '*', 'osample'], searchValue({ name: 'Ann Osamp' })),
            viewRow('p2', ['Active', '*', 'osampleton'], searchValue({ name: 'Rex Osamp' })),
            viewRow('p3', ['Active', '*', 'osampleton'], searchValue({ name: 'Extra Osamp' }))
        ];
        const result = await run(query, nameRespond(plan, rows, { '*': 7 }));

        expectNameReads(result.seen, plan);
        expect(result.seen[0].view).to.equal('all_by_status_type_and_name');
        expect(result.seen[0].endkey).to.deep.equal(['Active', '*', 'osample\ufff0']);
        expect(result.seen[0].limit).to.equal('3');
        expect(result.seen[0].skip).to.equal(null);
        expect(result.status).to.equal(200);
        expect(Object.keys(result.body).sort()).to.deep.equal(['has_more', 'offset', 'rows', 'total_rows']);
        expect(result.body.total_rows).to.equal(7);
        expect(result.body.offset).to.equal(0);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.rows.map((row) => row.id)).to.deep.equal(['p1', 'p2']);
        expect(result.body.rows[0].value).to.not.have.property('matched_phone');
        expect(result.body.rows[0].value).to.not.have.property('matched_phone_type');
    });

    it('prefixes a flight search and skips when offset is set', async () => {
        const query = {
            status: 'All',
            flight: 'SSHF-Nov2024',
            lastname: 'Sample',
            limit: 1,
            offset: 12
        };
        const plan = namePlan(query);
        const rows = [
            viewRow('p9', ['SSHF-Nov2024', '*', 'sample'], searchValue())
        ];
        const result = await run(query, nameRespond(plan, rows, { '*': 2 }));

        expectNameReads(result.seen, plan);
        expect(result.seen[0].view).to.equal('all_by_flight_type_and_name');
        expect(result.seen[0].startkey).to.deep.equal(['SSHF-Nov2024', '*', 'sample']);
        expect(result.seen[0].endkey).to.deep.equal(['SSHF-Nov2024', '*', 'sample\ufff0']);
        expect(result.seen[0].skip).to.equal('12');
        expect(result.seen[0].limit).to.equal('2');
        expect(result.body.total_rows).to.equal(2);
        expect(result.body.offset).to.equal(12);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.rows).to.have.lengthOf(1);
    });

    it('forces flight to All when a name search sets status and flight', async () => {
        const query = {
            status: 'Flown',
            flight: 'SSHF-Nov2024',
            lastname: 'Sample',
            type: 'Veteran'
        };
        const plan = namePlan(query);
        const result = await run(query, nameRespond(plan, [], { Veteran: 0 }));

        expect(plan.flight).to.equal('All');
        expectNameReads(result.seen, plan);
        expect(result.seen[0].view).to.equal('all_by_status_type_and_name');
        expect(result.seen[0].reduce).to.equal('false');
        expect(result.seen[0].startkey).to.deep.equal(['Flown', 'Veteran', 'sample']);
        expect(result.seen[1].view).to.equal('all_by_status_type_and_name');
        expect(result.seen[1].reduce).to.equal('true');
        expect(result.seen[1].groupLevel).to.equal('2');
        expect(result.body.total_rows).to.equal(0);
        expect(result.body.rows).to.deep.equal([]);
        expect(result.body.has_more).to.equal(false);
    });

    it('reads one typed view for list and count', async () => {
        const query = {
            status: 'All',
            flight: 'All',
            lastname: 'Sample',
            type: 'Guardian',
            limit: 25,
            offset: 0
        };
        const plan = namePlan(query);
        const rows = [viewRow('g1', ['Guardian', 'sample'], searchValue({ type: 'Guardian', name: 'Guin Sample' }))];
        const result = await run(query, nameRespond(plan, rows, { Guardian: 8 }));

        expect(plan.counts).to.have.lengthOf(1);
        expectNameReads(result.seen, plan);
        expect(result.seen[0].view).to.equal('all_by_type_and_name');
        expect(result.seen[0].reduce).to.equal('false');
        expect(result.seen[0].limit).to.equal('26');
        expect(result.seen[1].startkey).to.deep.equal(['Guardian', 'sample']);
        expect(result.seen[1].endkey).to.deep.equal(['Guardian', 'sample\ufff0']);
        expect(result.body.total_rows).to.equal(8);
        expect(result.body.rows[0].value.name).to.equal('Guin Sample');
        expect(result.body.rows[0].value).to.not.have.property('matched_phone');
    });

    it('echoes an offset past the end and keeps the exact total', async () => {
        const query = { status: 'All', flight: 'All', lastname: 'Sample', offset: 50, limit: 10 };
        const plan = namePlan(query);
        const result = await run(query, nameRespond(plan, [], { '*': 7 }));

        expectNameReads(result.seen, plan);
        expect(result.seen[0].skip).to.equal('50');
        expect(result.body).to.deep.equal({
            total_rows: 7,
            offset: 50,
            has_more: false,
            rows: []
        });
    });

    it('clamps offset 10001 to skip 10000', async () => {
        const query = { status: 'Active', lastname: 'Sample', offset: '10001', limit: 1 };
        const plan = namePlan(query);
        const result = await run(query, nameRespond(plan, [], { '*': 'empty' }));

        expect(plan.offset).to.equal(10000);
        expect(result.seen).to.have.lengthOf(2);
        expect(result.seen[1].startkey).to.deep.equal(['Active', '*', 'sample']);
        expect(result.seen[0].skip).to.equal('10000');
        expect(result.body.offset).to.equal(10000);
        expect(result.body.total_rows).to.equal(0);
    });

    it('reads at most 101 rows when limit is 100 or 101', async () => {
        for (const limit of [100, 101, '10000000']) {
            const query = { status: 'All', flight: 'All', lastname: 'Sample', limit };
            const plan = namePlan(query);
            const result = await run(query, nameRespond(plan, [], { '*': 0 }));

            expect(plan.couchLimit).to.equal(101);
            expect(result.seen[0].limit).to.equal('101');
        }
    });

    it('lets has_more follow the extra list row when the count disagrees', async () => {
        const query = { status: 'All', flight: 'All', lastname: 'Sample', limit: 2 };
        const plan = namePlan(query);
        const rows = [1, 2, 3].map((index) => viewRow(
            `p${index}`,
            ['*', 'sample'],
            searchValue({ name: `Person ${index}` })
        ));
        const result = await run(query, nameRespond(plan, rows, { '*': 1 }));

        expect(result.body.total_rows).to.equal(1);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.rows).to.have.lengthOf(2);
    });

    it('returns 400 for an invalid type and does not fetch', async () => {
        global.fetch = sinon.stub().resolves(jsonResponse({ total_rows: 0, offset: 0, rows: [] }));
        req.query = { status: 'All', flight: 'All', type: 'VeteranApp' };

        await getSearch(req, res, () => {});

        expect(res.status.calledWith(400)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: TYPE_ERROR });
        expect(global.fetch.called).to.equal(false);
    });

    it('returns 500 when the list read is not ok and does not count', async () => {
        const query = { status: 'All', flight: 'All', lastname: 'Sample' };
        const result = await run(query, () => jsonResponse({ error: 'nope', reason: 'hidden' }, 500));

        expect(result.seen).to.have.lengthOf(1);
        expect(result.status).to.equal(500);
        expect(result.body).to.deep.equal({ error: SEARCH_ERROR });
        expect(JSON.stringify(result.body)).to.not.include('hidden');
        expect(JSON.stringify(result.body)).to.not.include('99999');
    });

    it('returns 500 when a count read fails and does not use the list total', async () => {
        const query = { status: 'Active', lastname: 'Sample' };
        const plan = namePlan(query);
        const rows = [viewRow('p1', ['Active', '*', 'sample'], searchValue())];
        const result = await run(query, (call, index) => {
            if (index === 0) {
                return jsonResponse({ total_rows: 99999, offset: 0, rows });
            }
            return countBody('fail');
        });

        expect(result.seen).to.have.lengthOf(2);
        expect(result.seen[1].reduce).to.equal('true');
        expect(result.seen[1].view).to.equal(plan.countView);
        expect(result.seen[1].startkey).to.deep.equal(['Active', '*', 'sample']);
        expect(result.seen[1].endkey).to.deep.equal(['Active', '*', 'sample\ufff0']);
        expect(result.status).to.equal(500);
        expect(result.body).to.deep.equal({ error: COUNT_ERROR });
        expect(JSON.stringify(result.body)).to.not.include('99999');
    });

    it('returns 503 when the database session cannot be established', async () => {
        req.query = { status: 'All', flight: 'All', lastname: 'Sample' };
        global.fetch = sinon.stub().rejects(new Error('Database error'));

        await getSearch(req, res, () => {});

        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
    });
});
