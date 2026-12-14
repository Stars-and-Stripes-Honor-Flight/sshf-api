/**
 * GET /search phone paging (issues #205 and #70).
 *
 * These tests fail until phone search reads all_by_scope_and_phone ranges
 * instead of all_by_phone_number2 plus a post-filter. No production code
 * is added in this phase.
 *
 * Key layout, also emitted by the view tests:
 *   [scopeKind, scopeValue, type, mode, digits]
 * scopeKind is "all", "status", or "flight".
 * scopeValue is "" for all, the status for status, and the flight id for
 * flight. scopeKind stays so a missing status does not collide with "all".
 * mode is "prefix" or "last4".
 *
 * Status other than All forces flight to All before the scope is chosen,
 * on a phone search the same way as on a name search. There is no
 * status+flight scope. The route does not drop a row because value.status
 * or value.flight disagrees with the query; scope is entirely in the key.
 *
 * Matching, pinned: input digits are normalized like the view (strip
 * non-digits, drop one leading 1 only from an 11-digit string). A stored
 * number matches when it starts with those digits. When the input is
 * exactly 4 digits, a stored number also matches when its last 4 digits
 * equal the input. Both reads run. Rows are deduped by doc id. If several
 * of one person's numbers match, the shown number is day, then evening,
 * then mobile. The same type keeps the earlier read, and prefix is read
 * before last4.
 *
 * Read order: for each mode (prefix, then last4 when the input length is
 * 4), for each type (Veteran, then Guardian, or only the requested type).
 * Prefix uses startkey/endkey with end = digits + "\ufff0". Last4 uses
 * key set to the exact 5-tuple. Every read uses limit 10000 and omits
 * skip, reduce, group_level, descending, and include_docs.
 *
 * The route dedupes, sorts by value.name code-unit ascending and then id
 * (not localeCompare), and pages with pageFromArray. total_rows is the
 * deduped length. offset echoes the request. has_more comes from that
 * page. A read of at least 10000 rows console.warns a message containing
 * "10000" and "all_by_scope_and_phone". A not-ok read is 500
 * "Failed to search". Validation is 400 and does not fetch.
 * DatabaseSessionError is 503.
 *
 * Phone result values include matched_phone (the raw stored phone that
 * won) and matched_phone_type ("day", "evening", or "mobile"). value.phone
 * is that same raw string. Name searches do not add these fields; that is
 * covered by the name route tests.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { getSearch } from '../routes/search.js';
import { pageFromArray } from '../models/paged_response.js';
import {
    PHONE_ERROR,
    PHONE_FETCH_LIMIT,
    PHONE_VIEW,
    SEARCH_ERROR,
    TYPE_ERROR,
    phonePlan
} from './search_paging_contract.js';

const PHONE_TYPE_RANK = { day: 0, evening: 1, mobile: 2 };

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
        matched_phone: '608-555-0100',
        matched_phone_type: 'day',
        ...overrides
    };
}

function viewRow(id, key, value) {
    return { id, key, value };
}

function expectPhoneRead(call, plan, read) {
    expect(call.href).to.include(`/_design/basic/_view/${PHONE_VIEW}`);
    expect(call.href).to.not.include('all_by_phone_number2');
    expect(call.view).to.equal(plan.view);
    expect(call.limit).to.equal(String(PHONE_FETCH_LIMIT));
    expect(call.skip).to.equal(null);
    expect(call.reduce).to.equal(null);
    expect(call.groupLevel).to.equal(null);
    expect(call.descending).to.equal(null);
    expect(call.includeDocs).to.equal(null);
    const headers = call.options.headers || {};
    expect(headers.Cookie || headers.cookie).to.equal('AuthSession=test');
    if (read.mode === 'prefix') {
        expect(call.startkey).to.deep.equal(read.start);
        expect(call.endkey).to.deep.equal(read.end);
        expect(call.key).to.equal(null);
    } else {
        expect(call.key).to.deep.equal(read.key);
        expect(call.startkey).to.equal(null);
        expect(call.endkey).to.equal(null);
    }
}

function compareRows(left, right) {
    const leftName = left.value?.name ?? '';
    const rightName = right.value?.name ?? '';
    if (leftName < rightName) {
        return -1;
    }
    if (leftName > rightName) {
        return 1;
    }
    const leftId = left.id ?? '';
    const rightId = right.id ?? '';
    if (leftId < rightId) {
        return -1;
    }
    if (leftId > rightId) {
        return 1;
    }
    return 0;
}

function winningRow(rows) {
    return rows.slice().sort((left, right) => {
        const leftRank = PHONE_TYPE_RANK[left.value?.matched_phone_type] ?? 9;
        const rightRank = PHONE_TYPE_RANK[right.value?.matched_phone_type] ?? 9;
        return leftRank - rightRank;
    })[0];
}

function expectedPage(query, rowsByRead) {
    const plan = phonePlan(query);
    const grouped = new Map();
    for (const rows of rowsByRead) {
        for (const row of rows) {
            const list = grouped.get(row.id) || [];
            list.push(row);
            grouped.set(row.id, list);
        }
    }
    const winners = [...grouped.values()].map(winningRow).sort(compareRows);
    const page = pageFromArray(winners, plan.offset, plan.limit);
    return { plan, page };
}

describe('GET /search phone paging', () => {
    let req;
    let res;
    let warn;

    beforeEach(() => {
        req = {
            query: {},
            dbCookie: 'AuthSession=test'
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

    async function run(query, rowsByRead, { failAt = -1 } = {}) {
        req.query = query;
        const plan = phonePlan(query);
        const seen = [];
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            const call = parseCall(url, options);
            const index = seen.length;
            seen.push(call);
            if (index === failAt) {
                return jsonResponse({ error: 'nope', reason: 'hidden' }, 500);
            }
            return jsonResponse({
                total_rows: 99999,
                offset: 0,
                rows: rowsByRead[index] || []
            });
        });
        await getSearch(req, res, () => {});
        return {
            plan,
            seen,
            status: res.status.called ? res.status.firstCall.args[0] : (res.json.called ? 200 : undefined),
            body: res.json.called ? res.json.firstCall.args[0] : undefined
        };
    }

    function expectReads(result) {
        expect(result.seen).to.have.lengthOf(result.plan.reads.length);
        result.plan.reads.forEach((read, index) => {
            expectPhoneRead(result.seen[index], result.plan, read);
        });
    }

    it('finds a mobile-only number on the Active status prefix range', async () => {
        const query = { phone_num: '(608) 555-0199', limit: 25 };
        const row = viewRow('m1', ['status', 'Active', 'Veteran', 'prefix', '6085550199'], searchValue({
            name: 'Mobile Only',
            phone: '608-555-0199',
            matched_phone: '608-555-0199',
            matched_phone_type: 'mobile',
            status: 'Flown'
        }));
        const result = await run(query, [[row], []]);

        expectReads(result);
        expect(result.plan.scopeKind).to.equal('status');
        expect(result.seen[0].startkey).to.deep.equal([
            'status', 'Active', 'Veteran', 'prefix', '6085550199'
        ]);
        expect(result.seen[0].endkey).to.deep.equal([
            'status', 'Active', 'Veteran', 'prefix', '6085550199\ufff0'
        ]);
        expect(result.body.total_rows).to.equal(1);
        expect(result.body.offset).to.equal(0);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.rows).to.have.lengthOf(1);
        expect(result.body.rows[0].id).to.equal('m1');
        expect(result.body.rows[0].value.matched_phone).to.equal('608-555-0199');
        expect(result.body.rows[0].value.matched_phone_type).to.equal('mobile');
        expect(result.body.rows[0].value.phone).to.equal('608-555-0199');
        expect(result.body.rows[0].value.status).to.equal('Flown');
    });

    it('folds a leading 1 on an 11-digit query before building the range', async () => {
        const query = {
            phone_num: '1-414-555-1234',
            status: 'All',
            flight: 'All',
            type: 'Veteran'
        };
        const result = await run(query, [[]]);

        expectReads(result);
        expect(result.plan.digits).to.equal('4145551234');
        expect(result.seen).to.have.lengthOf(1);
        expect(result.seen[0].startkey[4]).to.equal('4145551234');
        expect(JSON.stringify(result.seen[0].startkey)).to.not.include('14145551234');
        expect(result.body).to.deep.equal({
            total_rows: 0,
            offset: 0,
            has_more: false,
            rows: []
        });
    });

    it('reads a flight scope without putting status in the key', async () => {
        const query = {
            phone_num: '6085550100',
            status: 'All',
            flight: 'SSHF-Nov2024',
            type: 'Guardian'
        };
        const result = await run(query, [[]]);

        expectReads(result);
        expect(result.seen[0].startkey).to.deep.equal([
            'flight', 'SSHF-Nov2024', 'Guardian', 'prefix', '6085550100'
        ]);
    });

    it('forces flight to All and keeps a status-scope row from another flight', async () => {
        const query = {
            phone_num: '6085550100',
            status: 'Active',
            flight: 'SSHF-Nov2024'
        };
        const row = viewRow(
            'both',
            ['status', 'Active', 'Veteran', 'prefix', '6085550100'],
            searchValue({ status: 'Flown', flight: 'OTHER' })
        );
        const result = await run(query, [[row], []]);

        expectReads(result);
        expect(result.plan.flight).to.equal('All');
        expect(result.plan.scopeKind).to.equal('status');
        expect(result.plan.scopeValue).to.equal('Active');
        expect(result.seen[0].startkey).to.deep.equal([
            'status',
            'Active',
            'Veteran',
            'prefix',
            '6085550100'
        ]);
        expect(JSON.stringify(result.seen[0].startkey)).to.not.include('SSHF-Nov2024');
        expect(result.body.rows).to.have.lengthOf(1);
        expect(result.body.rows[0].id).to.equal('both');
        expect(result.body.rows[0].value.status).to.equal('Flown');
        expect(result.body.rows[0].value.flight).to.equal('OTHER');
    });

    it('dedupes a 4-digit input that matches a number both ways and prefers day', async () => {
        const query = { phone_num: '1212', status: 'All', flight: 'All', limit: 25 };
        const day = viewRow('p1', ['all', '', 'Veteran', 'last4', '1212'], searchValue({
            name: 'Rex Sampleton',
            phone: '608-555-1212',
            matched_phone: '608-555-1212',
            matched_phone_type: 'day'
        }));
        const mobile = viewRow('p1', ['all', '', 'Veteran', 'prefix', '1212'], searchValue({
            name: 'Rex Sampleton',
            phone: '121-255-5010',
            matched_phone: '121-255-5010',
            matched_phone_type: 'mobile'
        }));
        const other = viewRow('p2', ['all', '', 'Guardian', 'last4', '1212'], searchValue({
            type: 'Guardian',
            name: 'Ann Sample',
            phone: '414-555-1212',
            matched_phone: '414-555-1212',
            matched_phone_type: 'evening'
        }));
        const rowsByRead = [
            [mobile],
            [],
            [day],
            [other]
        ];
        const result = await run(query, rowsByRead);
        const expected = expectedPage(query, rowsByRead);

        expectReads(result);
        expect(result.plan.modes).to.deep.equal(['prefix', 'last4']);
        expect(result.seen.map((call) => call.key === null ? 'prefix' : 'last4')).to.deep.equal([
            'prefix', 'prefix', 'last4', 'last4'
        ]);
        expect(result.body.total_rows).to.equal(2);
        expect(result.body.has_more).to.equal(false);
        expect(result.body.rows.map((row) => row.id)).to.deep.equal(
            expected.page.rows.map((row) => row.id)
        );
        expect(result.body.rows[0].id).to.equal('p2');
        expect(result.body.rows[0].value.matched_phone_type).to.equal('evening');
        expect(result.body.rows[1].id).to.equal('p1');
        expect(result.body.rows[1].value.matched_phone).to.equal('608-555-1212');
        expect(result.body.rows[1].value.matched_phone_type).to.equal('day');
        expect(result.body.rows[1].value.phone).to.equal('608-555-1212');
    });

    it('sorts by name then id and pages in memory with an exact total', async () => {
        const query = { phone_num: '555', status: 'All', flight: 'All', limit: 1, offset: 1 };
        const rows = [
            viewRow('z', ['all', '', 'Veteran', 'prefix', '555'], searchValue({ name: 'Mira Sample' })),
            viewRow('b', ['all', '', 'Veteran', 'prefix', '555'], searchValue({ name: 'Ann Sample' })),
            viewRow('a', ['all', '', 'Guardian', 'prefix', '555'], searchValue({
                type: 'Guardian',
                name: 'Ann Sample'
            }))
        ];
        const result = await run(query, [[rows[0], rows[1]], [rows[2]]]);

        expectReads(result);
        expect(result.body.total_rows).to.equal(3);
        expect(result.body.offset).to.equal(1);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.rows.map((row) => row.id)).to.deep.equal(['b']);
        expect(warn.called).to.equal(false);
    });

    it('returns an empty page when offset is past the end and keeps the total', async () => {
        const query = { phone_num: '5551212', status: 'All', flight: 'All', offset: 10, limit: 2 };
        const rows = [0, 1, 2].map((index) => viewRow(
            `p${index}`,
            ['all', '', 'Veteran', 'prefix', '5551212'],
            searchValue({ name: `Person ${index}` })
        ));
        const result = await run(query, [rows, []]);

        expect(result.body).to.deep.equal({
            total_rows: 3,
            offset: 10,
            has_more: false,
            rows: []
        });
    });

    it('warns when a phone range read reaches the 10000 cap', async () => {
        const query = { phone_num: '6085550100', status: 'All', flight: 'All', limit: 1 };
        const capped = Array.from({ length: PHONE_FETCH_LIMIT }, (_, index) => viewRow(
            `p${index}`,
            ['all', '', 'Veteran', 'prefix', '6085550100'],
            searchValue({ name: `Person ${String(index).padStart(5, '0')}` })
        ));
        const result = await run(query, [capped, []]);
        const text = warn.getCalls().map((call) => call.args.map(String).join(' ')).join('\n');

        expectReads(result);
        expect(result.seen[0].limit).to.equal('10000');
        expect(text).to.include('10000');
        expect(text).to.include(PHONE_VIEW);
        expect(result.status).to.equal(200);
        expect(result.body.total_rows).to.equal(PHONE_FETCH_LIMIT);
        expect(result.body.rows).to.have.lengthOf(1);
        expect(result.body.has_more).to.equal(true);
        expect(result.body.offset).to.equal(0);
    });

    it('returns 400 for a short phone and does not fetch', async () => {
        global.fetch = sinon.stub();
        req.query = { phone_num: '12', status: 'All', flight: 'All' };

        await getSearch(req, res, () => {});

        expect(res.status.calledWith(400)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: PHONE_ERROR });
        expect(global.fetch.called).to.equal(false);
    });

    it('returns 400 for an invalid type on a phone search and does not fetch', async () => {
        global.fetch = sinon.stub().resolves(jsonResponse({ total_rows: 0, offset: 0, rows: [] }));
        req.query = { phone_num: '6085550100', status: 'All', flight: 'All', type: 'veteran' };

        await getSearch(req, res, () => {});

        expect(res.status.calledWith(400)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: TYPE_ERROR });
        expect(global.fetch.called).to.equal(false);
    });

    it('returns 500 when a phone range read is not ok', async () => {
        const query = { phone_num: '6085550100', status: 'All', flight: 'All', type: 'Veteran' };
        const result = await run(query, [[]], { failAt: 0 });

        expect(result.seen).to.have.lengthOf(1);
        expect(result.status).to.equal(500);
        expect(result.body).to.deep.equal({ error: SEARCH_ERROR });
        expect(JSON.stringify(result.body)).to.not.include('hidden');
    });

    it('returns 503 when the database session cannot be established', async () => {
        req.query = { phone_num: '6085550100', status: 'All', flight: 'All' };
        global.fetch = sinon.stub().rejects(new Error('Database error'));

        await getSearch(req, res, () => {});

        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
    });
});
