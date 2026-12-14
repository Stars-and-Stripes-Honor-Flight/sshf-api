/**
 * GET /waitlist envelope, filters, and global position (issue #206).
 *
 * Fails until the route reads the full view (limit 10000, no skip, no
 * include_docs, no startkey/endkey), assigns position as index + 1 in that
 * key order, filters in Node, pages with pageFromArray, and loads the page
 * with POST /_all_docs?include_docs=true. Each row is Veteran or Guardian
 * toJSON() plus a plain position field. position is not written to CouchDB.
 *
 * total_rows and has_more describe the filtered view rows. A missing
 * _all_docs doc is omitted from rows and still counts in total_rows.
 * Caller limit stays capped at MAX_PAGE_LIMIT (101). The view safety limit
 * is 10000; a full 10000-row read logs a warning.
 *
 * group is an exact, case-sensitive match. vet_type is exact except WWII,
 * which also matches a blank vet_type. An unknown vet_type is a filter, not
 * a 400. Empty lastname, vet_type, group, and status do not filter.
 * type=guardians with a non-empty vet_type or group is 400. status, when
 * set, must be Active, Future-Fall, Future-Spring, or Future-PostRestriction.
 *
 * dbFetch is exercised through the global fetch stub, same as waitlist.test.js.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { getWaitlist } from '../routes/waitlist.js';
import { Veteran } from '../models/veteran.js';
import { Guardian } from '../models/guardian.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { DatabaseSessionError } from '../utils/db.js';

const VIEW_SAFETY_LIMIT = 10000;

const VETERANS = [
    { id: 'vet-alpha', last: 'Alphaq', vet_type: 'WWII', status: 'Active', group: '' },
    { id: 'vet-obrien', last: 'OBrien', vet_type: 'Korea', status: 'Active', group: 'North' },
    { id: 'vet-apostrophe', last: "O'Brien", vet_type: '', status: 'Future-Fall', group: 'North' },
    { id: 'vet-period', last: 'O. Brien', vet_type: 'Vietnam', status: 'Future-Spring', group: 'South' },
    { id: 'vet-space', last: 'O Brien', vet_type: 'Korea', status: 'Active', group: 'South' },
    { id: 'vet-oak', last: 'Oakq', vet_type: 'WWII', status: 'Future-PostRestriction', group: '' },
    { id: 'vet-blank', last: 'Quillq', vet_type: '', status: 'Active', group: 'North' },
    { id: 'vet-hyphen', last: 'O-Brien', vet_type: 'WWII', status: 'Active', group: '' },
    { id: 'vet-cold', last: 'Zimmerq', vet_type: 'Cold War', status: 'Active', group: 'South' }
];

const GUARDIANS = [
    { id: 'guard-alpha', last: 'Alphaq', status: 'Active' },
    { id: 'guard-apostrophe', last: "O'Brien", status: 'Future-Fall' },
    { id: 'guard-obrien', last: 'OBrien', status: 'Active' },
    { id: 'guard-spring', last: 'Quillq', status: 'Future-Spring' },
    { id: 'guard-post', last: 'Zimmerq', status: 'Future-PostRestriction' }
];

const OBRIEN_INDEXES = [1, 2, 3, 4];

function personDoc(fixture, type) {
    const doc = {
        _id: fixture.id,
        _rev: '1-testrev',
        type: type === 'guardians' ? 'Guardian' : 'Veteran',
        name: {
            first: type === 'guardians' ? 'Gx' : 'Fx',
            last: fixture.last
        }
    };
    if (type !== 'guardians') {
        doc.vet_type = fixture.vet_type;
    }
    return doc;
}

function viewValue(fixture, type) {
    if (type === 'guardians') {
        return { last: fixture.last, status: fixture.status };
    }
    return {
        last: fixture.last,
        vet_type: fixture.vet_type,
        status: fixture.status,
        group: fixture.group
    };
}

function expectedRow(fixture, position, type) {
    const Model = type === 'guardians' ? Guardian : Veteran;
    return {
        ...Model.fromJSON(personDoc(fixture, type)).toJSON(),
        position
    };
}

function rowsFor(type, fixtures, indexes) {
    return indexes.map((index) => expectedRow(fixtures[index], index + 1, type));
}

function jsonResponse(body, ok = true, status = ok ? 200 : 500) {
    return {
        ok,
        status,
        json: async () => body
    };
}

function allDocsRow(key, spec) {
    if (spec === 'not_found') {
        return { id: key, key, error: 'not_found' };
    }
    if (spec === 'null-doc') {
        return { id: key, key, doc: null };
    }
    return { id: key, key, doc: spec };
}

describe('GET /waitlist paged envelope', () => {
    let req;
    let res;
    let warn;

    beforeEach(() => {
        req = {
            query: { type: 'veterans', offset: 0, limit: 20 },
            dbCookie: 'auth-cookie'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        warn = sinon.stub(console, 'warn');
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
    });

    function installCouch(viewRows, docsById) {
        global.fetch = sinon.stub().callsFake(async (url, options) => {
            if (String(url).includes('/_all_docs')) {
                const keys = JSON.parse(options.body).keys;
                return jsonResponse({
                    rows: keys.map((key) => allDocsRow(key, docsById[key]))
                });
            }
            return jsonResponse({ rows: viewRows });
        });
    }

    function viewCall() {
        const call = global.fetch.getCalls().find((item) => String(item.args[0]).includes('/_view/'));
        expect(call, 'view request').to.not.equal(undefined);
        return call;
    }

    function assertFullViewRead(viewName) {
        const url = String(viewCall().args[0]);
        expect(url).to.include(`/_design/basic/_view/${viewName}`);
        expect(url).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
        expect(url).to.not.include('include_docs');
        expect(url).to.not.include('skip=');
        expect(url).to.not.include('startkey=');
        expect(url).to.not.include('endkey=');
    }

    function allDocsCall() {
        return global.fetch.getCalls().find((item) => String(item.args[0]).includes('/_all_docs'));
    }

    function assertPageDocs(ids) {
        const call = allDocsCall();
        expect(call, '_all_docs request').to.not.equal(undefined);
        const [url, options] = call.args;
        expect(String(url)).to.include('/_all_docs?include_docs=true');
        expect(options.method).to.equal('POST');
        expect(options.headers['Content-Type']).to.equal('application/json');
        expect(JSON.parse(options.body)).to.deep.equal({ keys: ids });
    }

    function assertPositionIsNotStored() {
        for (const call of global.fetch.getCalls()) {
            const url = String(call.args[0]);
            const method = String(call.args[1]?.method || 'GET').toUpperCase();
            expect(url).to.not.include('_bulk_docs');
            expect(method).to.be.oneOf(['GET', 'POST']);
            if (method === 'POST') {
                expect(url).to.include('/_all_docs');
            }
        }
    }

    async function queryWaitlist(type, fixtures, query = {}, hooks = {}) {
        req.query = { type, offset: 0, limit: 20, ...query };
        const docsById = {};
        const viewRows = fixtures.map((fixture) => {
            if (hooks.docs && Object.prototype.hasOwnProperty.call(hooks.docs, fixture.id)) {
                docsById[fixture.id] = hooks.docs[fixture.id];
            } else {
                docsById[fixture.id] = personDoc(fixture, type);
            }
            return {
                id: fixture.id,
                key: fixture.key || fixture.id,
                value: hooks.valueFor ? hooks.valueFor(fixture) : viewValue(fixture, type)
            };
        });
        installCouch(viewRows, docsById);
        await getWaitlist(req, res);
        return res.json.firstCall ? res.json.firstCall.args[0] : undefined;
    }

    function expectEnvelope(body, rows, meta) {
        expect(body, 'waitlist envelope').to.be.an('object');
        expect(Object.keys(body).sort()).to.deep.equal(['has_more', 'offset', 'rows', 'total_rows']);
        expect(body.total_rows).to.equal(meta.total_rows);
        expect(body.offset).to.equal(meta.offset);
        expect(body.has_more).to.equal(meta.has_more);
        expect(body.rows).to.deep.equal(rows);
    }

    async function expectFiltered(type, fixtures, filterCase) {
        const body = await queryWaitlist(type, fixtures, filterCase.query);
        const indexes = filterCase.indexes;
        const offset = filterCase.offset || 0;
        const limit = filterCase.limit || 20;
        const page = indexes.slice(offset, offset + limit);
        expectEnvelope(body, rowsFor(type, fixtures, page), {
            total_rows: indexes.length,
            offset,
            has_more: offset + limit < indexes.length
        });
        assertFullViewRead(type === 'guardians' ? 'waitlist_guardians' : 'waitlist_veterans');
        if (page.length > 0) {
            assertPageDocs(page.map((index) => fixtures[index].id));
        }
        assertPositionIsNotStored();
        expect(warn.called).to.equal(false);
        return body;
    }

    describe('veterans envelope', () => {
        it('returns rows, total_rows, offset, and has_more in view order with global positions', async () => {
            await expectFiltered('veterans', VETERANS, {
                query: {},
                indexes: VETERANS.map((_, index) => index)
            });
        });

        it('pages an unfiltered list without asking the view to skip', async () => {
            await expectFiltered('veterans', VETERANS, {
                query: { offset: 2, limit: 2 },
                indexes: VETERANS.map((_, index) => index),
                offset: 2,
                limit: 2
            });
        });

        it('returns the last partial page with has_more false', async () => {
            await expectFiltered('veterans', VETERANS, {
                query: { offset: 8, limit: 2 },
                indexes: VETERANS.map((_, index) => index),
                offset: 8,
                limit: 2
            });
        });

        it('returns an empty page when offset is past total_rows', async () => {
            const body = await queryWaitlist('veterans', VETERANS, { offset: 25, limit: 20 });
            expectEnvelope(body, [], {
                total_rows: VETERANS.length,
                offset: 25,
                has_more: false
            });
            assertFullViewRead('waitlist_veterans');
            const docsCall = allDocsCall();
            if (docsCall) {
                expect(JSON.parse(docsCall.args[1].body).keys).to.deep.equal([]);
            }
        });

        it('echoes the clamped offset when the caller asks to skip past MAX_PAGE_OFFSET', async () => {
            const body = await queryWaitlist('veterans', VETERANS, { offset: 10001, limit: 20 });
            expectEnvelope(body, [], {
                total_rows: VETERANS.length,
                offset: 10000,
                has_more: false
            });
            expect(String(viewCall().args[0])).to.not.include('skip=');
        });

        it('reads the view at the safety limit and posts only the page keys', async () => {
            await queryWaitlist('veterans', VETERANS, { offset: 1, limit: 2 });
            assertFullViewRead('waitlist_veterans');
            assertPageDocs(['vet-obrien', 'vet-apostrophe']);
            assertPositionIsNotStored();
        });
    });

    describe('veteran filters', () => {
        const allIndexes = VETERANS.map((_, index) => index);

        const cases = [
            {
                title: 'matches a case-insensitive last-name prefix',
                query: { lastname: 'OB' },
                indexes: OBRIEN_INDEXES
            },
            {
                title: 'matches a punctuation-insensitive last-name prefix such as o\'b to OBrien',
                query: { lastname: "o'b" },
                indexes: OBRIEN_INDEXES
            },
            {
                title: 'matches the same prefix when the query itself has periods and spaces',
                query: { lastname: 'O. b' },
                indexes: OBRIEN_INDEXES
            },
            {
                title: 'does not strip hyphens when matching a last-name prefix',
                query: { lastname: "o'b" },
                indexes: OBRIEN_INDEXES,
                absent: ['vet-hyphen', 'vet-oak']
            },
            {
                title: 'includes blank vet_type when the filter is WWII',
                query: { vet_type: 'WWII' },
                indexes: [0, 2, 5, 6, 7]
            },
            {
                title: 'matches other vet_type values exactly and does not include blanks',
                query: { vet_type: 'Korea' },
                indexes: [1, 4]
            },
            {
                title: 'does not treat a different vet_type spelling as WWII',
                query: { vet_type: 'wwii' },
                indexes: []
            },
            {
                title: 'matches group exactly, including case',
                query: { group: 'North' },
                indexes: [1, 2, 6]
            },
            {
                title: 'does not match a group that differs only by case',
                query: { group: 'north' },
                indexes: []
            },
            {
                title: 'matches status Active',
                query: { status: 'Active' },
                indexes: [0, 1, 4, 6, 7, 8]
            },
            {
                title: 'matches status Future-Fall',
                query: { status: 'Future-Fall' },
                indexes: [2]
            },
            {
                title: 'matches status Future-Spring',
                query: { status: 'Future-Spring' },
                indexes: [3]
            },
            {
                title: 'matches status Future-PostRestriction',
                query: { status: 'Future-PostRestriction' },
                indexes: [5]
            },
            {
                title: 'combines lastname, group, and status',
                query: { lastname: "o'b", group: 'North', status: 'Active' },
                indexes: [1]
            },
            {
                title: 'combines WWII (including blanks), group, and status',
                query: { vet_type: 'WWII', group: 'North', status: 'Active' },
                indexes: [6]
            },
            {
                title: 'returns an empty envelope when nothing matches',
                query: { lastname: 'zzz' },
                indexes: []
            },
            {
                title: 'does not filter when lastname is empty',
                query: { lastname: '' },
                indexes: allIndexes
            },
            {
                title: 'does not filter when lastname is only punctuation and spaces',
                query: { lastname: " '." },
                indexes: allIndexes
            }
        ];

        for (const filterCase of cases) {
            it(filterCase.title, async () => {
                const body = await expectFiltered('veterans', VETERANS, filterCase);
                if (filterCase.absent) {
                    const ids = body.rows.map((row) => row._id);
                    for (const id of filterCase.absent) {
                        expect(ids).to.not.include(id);
                    }
                }
            });
        }

        it('keeps global positions when a filter is paged', async () => {
            await expectFiltered('veterans', VETERANS, {
                query: { lastname: "o'b", offset: 1, limit: 1 },
                indexes: OBRIEN_INDEXES,
                offset: 1,
                limit: 1
            });
        });

        it('filters on the view value before loading documents', async () => {
            const doc = {
                _id: 'vet-split',
                _rev: '1-testrev',
                type: 'Veteran',
                name: { first: 'Fx', last: 'Zimmerq' },
                vet_type: 'Korea'
            };
            const fixture = {
                id: 'vet-split',
                last: 'Zimmerq',
                vet_type: 'Korea',
                status: 'Active',
                group: ''
            };
            const body = await queryWaitlist('veterans', [fixture], {
                lastname: "o'b",
                vet_type: 'WWII'
            }, {
                docs: { 'vet-split': doc },
                valueFor: () => ({
                    last: 'OBrien',
                    vet_type: 'WWII',
                    status: 'Active',
                    group: 'North'
                })
            });
            expectEnvelope(body, [{
                ...Veteran.fromJSON(doc).toJSON(),
                position: 1
            }], {
                total_rows: 1,
                offset: 0,
                has_more: false
            });
        });
    });

    describe('guardians', () => {
        it('returns guardian rows with global positions from waitlist_guardians', async () => {
            await expectFiltered('guardians', GUARDIANS, {
                query: {},
                indexes: GUARDIANS.map((_, index) => index)
            });
        });

        it('filters guardians by a punctuation-insensitive last-name prefix', async () => {
            await expectFiltered('guardians', GUARDIANS, {
                query: { lastname: "o'b" },
                indexes: [1, 2]
            });
        });

        it('filters guardians by status and keeps the unfiltered position', async () => {
            await expectFiltered('guardians', GUARDIANS, {
                query: { status: 'Active', offset: 1, limit: 1 },
                indexes: [0, 2],
                offset: 1,
                limit: 1
            });
        });

        for (const status of ['Future-Fall', 'Future-Spring', 'Future-PostRestriction']) {
            it(`filters guardians by status ${status}`, async () => {
                const indexes = GUARDIANS
                    .map((fixture, index) => (fixture.status === status ? index : -1))
                    .filter((index) => index >= 0);
                await expectFiltered('guardians', GUARDIANS, {
                    query: { status },
                    indexes
                });
            });
        }
    });

    describe('rejected filters', () => {
        async function expectRejected(query, pattern) {
            req.query = { offset: 0, limit: 20, ...query };
            await getWaitlist(req, res);

            expect(res.status.calledWith(400)).to.equal(true);
            expect(global.fetch.called).to.equal(false);
            const validation = new WaitlistRequest(req.query).validate();
            expect(validation.valid).to.equal(false);
            expect(validation.error).to.match(pattern);
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: validation.error });
        }

        it('returns 400 when guardians is combined with vet_type', async () => {
            await expectRejected({ type: 'guardians', vet_type: 'WWII' }, /vet_type/);
            expect(res.json.firstCall.args[0].error).to.match(/guardian/i);
        });

        it('returns 400 when guardians is combined with group', async () => {
            await expectRejected({ type: 'guardians', group: 'North' }, /group/);
            expect(res.json.firstCall.args[0].error).to.match(/guardian/i);
        });

        it('returns 400 when guardians is combined with both vet_type and group', async () => {
            await expectRejected(
                { type: 'guardians', vet_type: 'Korea', group: 'North' },
                /vet_type|group/
            );
        });

        for (const status of ['Flown', 'Removed', 'Deceased', 'active', 'WWII']) {
            it(`returns 400 when status is ${status}`, async () => {
                await expectRejected({ type: 'veterans', status }, /status/i);
                expect(res.json.firstCall.args[0].error).to.match(/Active/);
                expect(res.json.firstCall.args[0].error).to.match(/Future-Fall/);
                expect(res.json.firstCall.args[0].error).to.match(/Future-Spring/);
                expect(res.json.firstCall.args[0].error).to.match(/Future-PostRestriction/);
            });
        }

        it('returns 400 when guardians status is not a waitlist status', async () => {
            await expectRejected({ type: 'guardians', status: 'Flown' }, /status/i);
        });
    });

    describe('missing documents', () => {
        it('skips not_found and null docs and keeps total_rows and the other positions', async () => {
            const body = await queryWaitlist('veterans', VETERANS, {}, {
                docs: {
                    'vet-obrien': 'not_found',
                    'vet-period': 'null-doc'
                }
            });
            const indexes = VETERANS
                .map((_, index) => index)
                .filter((index) => index !== 1 && index !== 3);
            expectEnvelope(body, rowsFor('veterans', VETERANS, indexes), {
                total_rows: VETERANS.length,
                offset: 0,
                has_more: false
            });
            assertPageDocs(VETERANS.map((fixture) => fixture.id));
        });
    });

    describe('database errors', () => {
        it('returns 500 when the view request fails', async () => {
            global.fetch.resolves(jsonResponse(
                { reason: 'secret-couch-reason', error: 'internal_server_error' },
                false,
                500
            ));

            await getWaitlist(req, res);

            expect(res.status.calledWith(500)).to.equal(true);
            expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve waitlist');
            expect(JSON.stringify(res.json.firstCall.args[0])).to.not.include('secret-couch-reason');
        });

        it('returns 503 when the view request cannot keep a database session', async () => {
            global.fetch.rejects(new DatabaseSessionError('Database session could not be established'));

            await getWaitlist(req, res);

            expect(res.status.calledWith(503)).to.equal(true);
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        it('returns 500 when the _all_docs request fails', async () => {
            global.fetch.callsFake(async (url) => {
                if (String(url).includes('/_all_docs')) {
                    return jsonResponse(
                        { reason: 'secret-couch-reason', error: 'internal_server_error' },
                        false,
                        500
                    );
                }
                return jsonResponse({
                    rows: [{
                        id: 'vet-alpha',
                        key: 'vet-alpha',
                        value: viewValue(VETERANS[0], 'veterans')
                    }]
                });
            });

            await getWaitlist(req, res);

            expect(res.status.calledWith(500)).to.equal(true);
            expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve waitlist');
            expect(JSON.stringify(res.json.firstCall.args[0])).to.not.include('secret-couch-reason');
        });

        it('returns 503 when the _all_docs request cannot keep a database session', async () => {
            global.fetch.callsFake(async (url) => {
                if (String(url).includes('/_view/')) {
                    return jsonResponse({
                        rows: [{
                            id: 'vet-alpha',
                            key: 'vet-alpha',
                            value: viewValue(VETERANS[0], 'veterans')
                        }]
                    });
                }
                throw new DatabaseSessionError('Database session could not be established');
            });

            await getWaitlist(req, res);

            expect(res.status.calledWith(503)).to.equal(true);
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });
    });

    describe('safety limit', () => {
        function manyVeterans(count) {
            return Array.from({ length: count }, (_, index) => ({
                id: `vet-${String(index).padStart(5, '0')}`,
                last: 'Quillq',
                vet_type: 'WWII',
                status: 'Active',
                group: ''
            }));
        }

        it('warns when the view read hits 10000 rows and still pages full documents', async () => {
            const fixtures = manyVeterans(VIEW_SAFETY_LIMIT);
            const body = await queryWaitlist('veterans', fixtures, { limit: 20 });

            assertFullViewRead('waitlist_veterans');
            expect(warn.called).to.equal(true);
            expect(warn.getCalls().map((call) => call.args.join(' ')).join('\n')).to.include('10000');
            expectEnvelope(body, rowsFor('veterans', fixtures, fixtures.slice(0, 20).map((_, index) => index)), {
                total_rows: VIEW_SAFETY_LIMIT,
                offset: 0,
                has_more: true
            });
            expect(allDocsCall()).to.not.equal(undefined);
            expect(JSON.parse(allDocsCall().args[1].body).keys).to.have.length(20);
        });

        it('keeps the response page capped at 101 when the caller asks for more', async () => {
            const fixtures = manyVeterans(150);
            const body = await queryWaitlist('veterans', fixtures, { limit: 102 });
            const indexes = fixtures.slice(0, 101).map((_, index) => index);

            expectEnvelope(body, rowsFor('veterans', fixtures, indexes), {
                total_rows: 150,
                offset: 0,
                has_more: true
            });
            assertFullViewRead('waitlist_veterans');
            expect(JSON.parse(allDocsCall().args[1].body).keys).to.have.length(101);
            expect(warn.called).to.equal(false);
        });
    });
});
