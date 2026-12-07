/**
 * GET /search/catalog and POST /search/structured route contract (issues #172, #211).
 *
 * routes/search-structured.js exports getSearchCatalog and postStructuredSearch.
 * POST runs a Mango _find through dbFetch and shapes rows like GET /search plus
 * id, nickname, and a color bus label. There is no href. CouchDB warning is not
 * echoed. bookmark is null unless the page is full and Couch returned a
 * non-empty bookmark other than "nil".
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { app } from '../index.js';
import { postQuery } from '../routes/query.js';
import { getSearch } from '../routes/search.js';

const VETERAN_DOC = {
    _id: 'vet-1',
    type: 'Veteran',
    name: { first: 'Pat', last: 'Sample', nickname: 'Skip' },
    address: {
        city: 'Town',
        state: 'WI',
        phone_day: '262-555-0100'
    },
    app_date: '2024-03-10',
    flight: { id: 'SSHF-Nov2026', status: 'Active', bus: 'Alpha4' },
    guardian: { id: 'grd-1', name: 'Alex Example' }
};

const VETERAN_ROW = {
    id: 'vet-1',
    type: 'Veteran',
    name: 'Pat Sample',
    nickname: 'Skip',
    phone: '262-555-0100',
    city: 'Town, WI',
    appdate: '2024-03-10',
    flight: 'SSHF-Nov2026',
    status: 'Active',
    bus: 'Alpha Green',
    pairing: 'Alex Example',
    pairingId: 'grd-1'
};

function createRes() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy()
    };
}

function createReq(body) {
    return {
        body,
        dbCookie: 'auth-cookie'
    };
}

async function loadHandlers() {
    let routes;
    try {
        routes = await import('../routes/search-structured.js');
    } catch (error) {
        expect.fail(`routes/search-structured.js is not implemented (${error.message})`);
    }
    expect(routes.getSearchCatalog, 'getSearchCatalog').to.be.a('function');
    expect(routes.postStructuredSearch, 'postStructuredSearch').to.be.a('function');
    return routes;
}

function stubCouch(status, body, ok = status >= 200 && status < 300) {
    global.fetch = sinon.stub().resolves({
        ok,
        status,
        json: async () => body
    });
}

function sentBody() {
    const options = global.fetch.firstCall.args[1];
    return JSON.parse(options.body);
}

function jsonBody(res) {
    expect(res.json.calledOnce).to.equal(true);
    return res.json.firstCall.args[0];
}

describe('Structured search routes', () => {
    afterEach(() => {
        sinon.restore();
    });

    describe('getSearchCatalog', () => {
        it('returns the catalog and does not call the database', async () => {
            const { getSearchCatalog } = await loadHandlers();
            global.fetch = sinon.stub();
            const res = createRes();

            await getSearchCatalog(createReq({}), res, sinon.spy());

            expect(global.fetch.called).to.equal(false);
            const body = jsonBody(res);
            if (res.status.called) {
                expect(res.status.firstCall.args[0]).to.equal(200);
            }
            expect(body.version).to.match(/^[0-9a-f]{64}$/);
            expect(body.operatorsByType).to.be.an('object');
            expect(body.fields).to.be.an('array').that.is.not.empty;
        });
    });

    describe('postStructuredSearch', () => {
        it('posts _find with fields, limit, and update true, and returns shaped rows', async () => {
            const { postStructuredSearch } = await loadHandlers();
            stubCouch(200, {
                docs: [VETERAN_DOC],
                bookmark: 'g1AAAAG3eJzLYWBg4M',
                warning: 'no matching index found, so a full scan was used'
            });
            const res = createRes();

            await postStructuredSearch(createReq({
                text: 'sample',
                conditions: [{ field: 'address.city', op: 'equals', value: 'Town' }]
            }), res, sinon.spy());

            expect(global.fetch.calledOnce).to.equal(true);
            const url = global.fetch.firstCall.args[0];
            const options = global.fetch.firstCall.args[1];
            expect(url).to.include('/_find');
            expect(options.method).to.equal('POST');
            expect(options.headers['Content-Type'] || options.headers['content-type'])
                .to.equal('application/json');

            const posted = sentBody();
            expect(posted.update).to.equal(true);
            expect(posted.limit).to.equal(25);
            expect(posted.fields).to.be.an('array').that.includes('_id');
            expect(posted.fields.every((field) => !String(field).includes('history'))).to.equal(true);
            expect(posted).to.not.have.property('skip');
            expect(posted).to.not.have.property('sort');

            const body = jsonBody(res);
            if (res.status.called) {
                expect(res.status.firstCall.args[0]).to.equal(200);
            }
            expect(body.rows).to.deep.equal([VETERAN_ROW]);
            expect(body.rows[0]).to.not.have.property('href');
            expect(body.selector).to.deep.equal(posted.selector);
            expect(body.catalogVersion).to.match(/^[0-9a-f]{64}$/);
            expect(body.bookmark).to.equal(null);
            expect(body).to.not.have.property('warning');
            expect(body).to.not.have.property('docs');
            expect(JSON.stringify(body)).to.not.include('no matching index');
        });

        it('uses the first guardian pairing and veteran guardian name, with all_by_name fallbacks', async () => {
            const { postStructuredSearch } = await loadHandlers();
            stubCouch(200, {
                docs: [
                    {
                        _id: 'grd-1',
                        type: 'Guardian',
                        name: { first: 'Alex', last: 'Example' },
                        address: { city: 'Town', state: 'WI', phone_day: '262-555-0199' },
                        app_date: '2024-04-01',
                        flight: { id: 'SSHF-Nov2026', status: 'Active', bus: 'None' },
                        veteran: {
                            pairings: [
                                { id: 'vet-1', name: 'Pat Sample' },
                                { id: 'vet-2', name: 'Other Person' }
                            ]
                        }
                    },
                    {
                        _id: 'vet-2',
                        type: 'Veteran',
                        name: { first: 'Pat', last: 'Sample' },
                        address: { city: 'Town', state: 'WI' },
                        app_date: '',
                        flight: { bus: 'None' },
                        guardian: {}
                    },
                    {
                        _id: 'grd-2',
                        type: 'Guardian',
                        name: { first: 'Alex', last: 'Example' },
                        address: { city: 'Town', state: 'WI' },
                        app_date: '',
                        veteran: { pairings: [{ id: 'vet-9', name: '' }] }
                    }
                ],
                bookmark: 'g1AAAAG3eJzLYWBg4M'
            });
            const res = createRes();

            await postStructuredSearch(createReq({ limit: 25 }), res, sinon.spy());

            const body = jsonBody(res);
            expect(body.rows).to.deep.equal([
                {
                    id: 'grd-1',
                    type: 'Guardian',
                    name: 'Alex Example',
                    nickname: '',
                    phone: '262-555-0199',
                    city: 'Town, WI',
                    appdate: '2024-04-01',
                    flight: 'SSHF-Nov2026',
                    status: 'Active',
                    bus: '',
                    pairing: 'Pat Sample',
                    pairingId: 'vet-1'
                },
                {
                    id: 'vet-2',
                    type: 'Veteran',
                    name: 'Pat Sample',
                    nickname: '',
                    phone: '-',
                    city: 'Town, WI',
                    appdate: '',
                    flight: '-',
                    status: '-',
                    bus: '',
                    pairing: 'None',
                    pairingId: ''
                },
                {
                    id: 'grd-2',
                    type: 'Guardian',
                    name: 'Alex Example',
                    nickname: '',
                    phone: '-',
                    city: 'Town, WI',
                    appdate: '',
                    flight: '-',
                    status: '-',
                    bus: '',
                    pairing: 'None',
                    pairingId: 'vet-9'
                }
            ]);
            expect(body.bookmark).to.equal(null);
            expect(body.rows.every((row) => !Object.prototype.hasOwnProperty.call(row, 'href'))).to.equal(true);
        });

        it('returns the bookmark only when the page is full and the bookmark is usable', async () => {
            const { postStructuredSearch } = await loadHandlers();
            const cases = [
                { label: 'nil', couchBookmark: 'nil', expected: null },
                { label: 'empty', couchBookmark: '', expected: null },
                { label: 'full page', couchBookmark: 'g1AAAAG3eJzLYWBg4M', expected: 'g1AAAAG3eJzLYWBg4M' }
            ];

            for (const item of cases) {
                sinon.restore();
                stubCouch(200, {
                    docs: [VETERAN_DOC],
                    bookmark: item.couchBookmark,
                    warning: 'no matching index found'
                });
                const res = createRes();
                await postStructuredSearch(createReq({ limit: 1 }), res, sinon.spy());
                const body = jsonBody(res);
                expect(body.rows, item.label).to.have.length(1);
                expect(body.bookmark, item.label).to.equal(item.expected);
                expect(body, item.label).to.not.have.property('warning');
                expect(sentBody().limit, item.label).to.equal(1);
                expect(sentBody().update, item.label).to.equal(true);
            }
        });

        it('returns 400 with the CouchDB reason and does not fetch after a validation error', async () => {
            const { postStructuredSearch } = await loadHandlers();
            stubCouch(400, {
                error: 'invalid_bookmark',
                reason: 'Invalid bookmark value'
            }, false);
            const badCouch = createRes();
            await postStructuredSearch(createReq({ bookmark: 'not-a-bookmark' }), badCouch, sinon.spy());
            expect(badCouch.status.calledWith(400)).to.equal(true);
            expect(jsonBody(badCouch).error).to.include('Invalid bookmark value');
            expect(JSON.stringify(jsonBody(badCouch))).to.not.include('invalid_bookmark');

            sinon.restore();
            global.fetch = sinon.stub();
            const invalid = createRes();
            await postStructuredSearch(createReq({
                conditions: [{ field: 'not.a.field', op: 'equals', value: 'x' }]
            }), invalid, sinon.spy());
            expect(invalid.status.calledWith(400)).to.equal(true);
            expect(jsonBody(invalid).error).to.match(/^Validation failed:/);
            expect(global.fetch.called).to.equal(false);
        });

        it('hides CouchDB details on 500 and returns 503 when the session cannot be established', async () => {
            const { postStructuredSearch } = await loadHandlers();
            stubCouch(500, {
                error: 'internal_server_error',
                reason: 'Internal server error'
            }, false);
            const failed = createRes();
            await postStructuredSearch(createReq({}), failed, sinon.spy());
            expect(failed.status.calledWith(500)).to.equal(true);
            expect(jsonBody(failed).error).to.equal('Database error');
            expect(JSON.stringify(jsonBody(failed))).to.not.include('Internal server error');
            expect(JSON.stringify(jsonBody(failed))).to.not.include('internal_server_error');

            sinon.restore();
            global.fetch = sinon.stub().rejects(new Error('Database error'));
            const session = createRes();
            await postStructuredSearch(createReq({}), session, sinon.spy());
            expect(session.status.calledWith(503)).to.equal(true);
            expect(jsonBody(session).error).to.include('Database session could not be established');
        });

        it('handles non-JSON upstream error bodies safely without leaking parse errors', async () => {
            const { postStructuredSearch } = await loadHandlers();

            global.fetch = sinon.stub().resolves({
                ok: false,
                status: 502,
                json: async () => {
                    throw new SyntaxError('Unexpected token < in JSON');
                }
            });
            const gatewayErr = createRes();
            await postStructuredSearch(createReq({}), gatewayErr, sinon.spy());
            expect(gatewayErr.status.calledWith(500)).to.equal(true);
            expect(jsonBody(gatewayErr).error).to.equal('Database error');

            sinon.restore();
            global.fetch = sinon.stub().resolves({
                ok: false,
                status: 400,
                json: async () => {
                    throw new SyntaxError('Unexpected token < in JSON');
                }
            });
            const badReq = createRes();
            await postStructuredSearch(createReq({}), badReq, sinon.spy());
            expect(badReq.status.calledWith(400)).to.equal(true);
            expect(jsonBody(badReq).error).to.equal('Invalid query');
        });

        it('handles null guardian pairing entries and projects only the 15 row fields', async () => {
            const { postStructuredSearch } = await loadHandlers();
            stubCouch(200, {
                docs: [
                    {
                        _id: 'grd-null-pair',
                        type: 'Guardian',
                        name: { first: 'Alex', last: 'Example' },
                        address: { city: 'Town', state: 'WI' },
                        veteran: { pairings: [null] }
                    }
                ],
                bookmark: 'nil'
            });
            const res = createRes();
            await postStructuredSearch(createReq({}), res, sinon.spy());

            const posted = sentBody();
            expect(posted.fields).to.have.length(15);
            expect(posted.fields).to.not.include('medical.limitations');
            expect(posted.fields).to.not.include('veteran.pairings.id');

            const body = jsonBody(res);
            expect(body.rows).to.have.length(1);
            expect(body.rows[0].pairing).to.equal('None');
            expect(body.rows[0].pairingId).to.equal('');
        });
    });

    describe('existing search routes', () => {
        it('leaves GET /search and POST /query on their current handlers', () => {
            function mounted(method, path) {
                const layer = app._router.stack.find((entry) => (
                    entry.route
                    && entry.route.path === path
                    && entry.route.methods[method]
                ));
                return layer ? layer.route.stack.map((item) => item.handle) : [];
            }

            expect(mounted('get', '/search').at(-1)).to.equal(getSearch);
            expect(mounted('post', '/query').at(-1)).to.equal(postQuery);
        });
    });
});
