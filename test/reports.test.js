import { expect } from 'chai';
import sinon from 'sinon';

// routes/reports.js exports listReports and runReport.
// reports/registry.js exports visibleReports(permissions, definitions) and
// getReport(id, definitions). The optional definitions list is how a test
// passes a definition without registering a second report. runReport reads
// req.reportDefinitions when that array is set. Express does not.
const reportsModule = await loadOptional('../routes/reports.js', 'routes/reports.js is not implemented');
const registryModule = await loadOptional('../reports/registry.js', 'reports/registry.js is not implemented');

const FLIGHT_ID = 'flight-doc-1';
const FLIGHT_NAME = 'SSHF-Test-2026';

async function loadOptional(specifier, message) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error(message) };
        }
        throw error;
    }
}

function handlers() {
    const missing = [reportsModule.error, registryModule.error].filter(Boolean);
    if (missing.length > 0) {
        throw new Error(missing.map((error) => error.message).join('; '));
    }
    for (const name of ['listReports', 'runReport']) {
        if (typeof reportsModule[name] !== 'function') {
            throw new Error(`routes/reports.js must export ${name}`);
        }
    }
    for (const name of ['visibleReports', 'getReport']) {
        if (typeof registryModule[name] !== 'function') {
            throw new Error(`reports/registry.js must export ${name}`);
        }
    }
    return {
        listReports: reportsModule.listReports,
        runReport: reportsModule.runReport,
        visibleReports: registryModule.visibleReports,
        getReport: registryModule.getReport
    };
}

function statusOf(res) {
    return res.status.called ? res.status.firstCall.args[0] : 200;
}

function paramsOf(href) {
    const query = String(href).split('?')[1] || '';
    return new URLSearchParams(query);
}

function flightDocument(overrides = {}) {
    return {
        _id: FLIGHT_ID,
        _rev: '1-test',
        type: 'Flight',
        name: FLIGHT_NAME,
        flight_date: '2026-11-07',
        capacity: 40,
        completed: false,
        stops: { alpha: [], bravo: [] },
        ...overrides
    };
}

function veteran(fields) {
    return {
        _id: fields.id,
        type: 'Veteran',
        name: { first: fields.first, last: fields.last, nickname: '' },
        vet_type: 'Vietnam',
        service: { branch: 'Army' },
        medical: { level: '1' },
        flight: {
            id: fields.flightId || FLIGHT_NAME,
            bus: fields.bus || 'Alpha1',
            seat: '1',
            status: 'Active',
            nofly: false
        },
        guardian: { id: fields.guardianId || '' }
    };
}

function guardian(fields) {
    return {
        _id: fields.id,
        type: 'Guardian',
        name: { first: fields.first, last: fields.last },
        address: { phone_mbl: '', phone_day: '555-0198', phone_eve: '555-0199' },
        medical: {},
        flight: {
            id: FLIGHT_NAME,
            bus: fields.bus || 'Alpha1',
            seat: '2',
            status: 'Active',
            nofly: false
        },
        crew: { crew_position: '', comms_username: '' }
    };
}

function viewRow(doc) {
    return {
        id: doc._id,
        key: [doc.flight.id, doc._id, 0],
        value: { bus: 'Bravo5', name_last: 'FromView' },
        doc
    };
}

const CATALOG = {
    reports: [
        {
            id: 'flight-packet',
            title: 'Flight packet',
            params: [{ name: 'flightId', type: 'string', required: true }]
        }
    ]
};

describe('Reports route handlers', () => {
    let req;
    let res;
    const originalEnv = {};

    beforeEach(() => {
        originalEnv.DB_URL = process.env.DB_URL;
        originalEnv.DB_NAME = process.env.DB_NAME;
        originalEnv.DB_USER = process.env.DB_USER;
        originalEnv.DB_PASS = process.env.DB_PASS;
        process.env.DB_URL = 'http://couch.test';
        process.env.DB_NAME = 'sshf';
        process.env.DB_USER = 'tester';
        process.env.DB_PASS = 'tester-pass';
        req = {
            params: { id: 'flight-packet' },
            query: { flightId: FLIGHT_ID },
            user: { permissions: ['exports:read'], firstName: 'Ada', lastName: 'Lovelace' },
            dbCookie: 'AuthSession=test-cookie'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    it('lists flight-packet for a caller who holds exports:read and does not fetch', async () => {
        const { listReports } = handlers();
        await listReports(req, res);

        expect(global.fetch.called).to.equal(false);
        expect(statusOf(res)).to.equal(200);
        expect(res.json.firstCall.args[0]).to.deep.equal(CATALOG);
    });

    it('lists every report when permissions are empty or missing and does not fetch', async () => {
        const { listReports } = handlers();
        for (const user of [{ permissions: [] }, {}]) {
            res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
            global.fetch = sinon.stub();
            await listReports({ ...req, user }, res);
            expect(global.fetch.called, JSON.stringify(user)).to.equal(false);
            expect(statusOf(res), JSON.stringify(user)).to.equal(200);
            expect(res.json.firstCall.args[0], JSON.stringify(user)).to.deep.equal(CATALOG);
        }
    });

    it('omits a report whose permission is not held from the list', async () => {
        const { listReports } = handlers();
        await listReports({ ...req, user: { permissions: ['records:read'] } }, res);

        expect(global.fetch.called).to.equal(false);
        expect(statusOf(res)).to.equal(200);
        expect(res.json.firstCall.args[0]).to.deep.equal({ reports: [] });
    });

    it('reads the flight-packet definition from the registry and filters a passed-in definition', () => {
        const { visibleReports, getReport } = handlers();
        const report = getReport('flight-packet');
        expect(report).to.deep.include({
            id: 'flight-packet',
            title: 'Flight packet',
            permission: 'exports:read',
            params: [{ name: 'flightId', type: 'string', required: true }],
            source: { design: 'basic', view: 'flight_pairings', includeDocs: true }
        });
        expect(report.sections).to.be.an('array');
        expect(getReport('no-such') == null).to.equal(true);

        const admin = {
            id: 'admin-packet',
            title: 'Admin packet',
            permission: 'documents:admin',
            params: [{ name: 'flightId', type: 'string', required: true }],
            source: { design: 'basic', view: 'flight_pairings', includeDocs: true },
            sections: []
        };
        const packet = {
            id: 'flight-packet',
            title: 'Flight packet',
            permission: 'exports:read',
            params: [{ name: 'flightId', type: 'string', required: true }],
            source: { design: 'basic', view: 'flight_pairings', includeDocs: true },
            sections: []
        };
        expect(getReport('admin-packet') == null).to.equal(true);
        expect(getReport('admin-packet', [admin])).to.deep.include({
            id: 'admin-packet',
            permission: 'documents:admin'
        });
        expect(visibleReports(['exports:read'], [admin, packet]).map((item) => item.id))
            .to.deep.equal(['flight-packet']);
        expect(visibleReports(['documents:admin'], [admin, packet]).map((item) => item.id))
            .to.deep.equal(['admin-packet']);
        expect(visibleReports(['records:read'], [admin, packet])).to.deep.equal([]);
    });

    it('returns 404 for an unknown report and does not fetch', async () => {
        const { runReport } = handlers();
        req.params.id = 'no-such';
        req.user = { permissions: ['records:read'] };
        req.query = {};
        await runReport(req, res);

        expect(global.fetch.called).to.equal(false);
        expect(res.status.calledWith(404)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Report not found' });
    });

    it('returns 400 for a missing, blank, or repeated flightId and does not fetch', async () => {
        const { runReport } = handlers();
        const queries = [{}, { flightId: '' }, { flightId: ['flight-doc-1', 'flight-doc-2'] }];
        for (const query of queries) {
            res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
            global.fetch = sinon.stub();
            await runReport({ ...req, query }, res);
            expect(global.fetch.called, JSON.stringify(query)).to.equal(false);
            expect(res.status.calledWith(400), JSON.stringify(query)).to.equal(true);
            expect(res.json.firstCall.args[0], JSON.stringify(query)).to.deep.equal({
                error: 'flightId must be a non-empty string'
            });
        }
    });

    it('returns 400 for an unsafe flightId and does not fetch', async () => {
        const { runReport } = handlers();
        for (const flightId of ['_design/basic', 'a/b', '..', 'a\\b']) {
            res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
            global.fetch = sinon.stub();
            await runReport({ ...req, query: { flightId } }, res);
            expect(global.fetch.called, flightId).to.equal(false);
            expect(res.status.calledWith(400), flightId).to.equal(true);
            expect(res.json.firstCall.args[0], flightId).to.deep.equal({ error: 'Invalid document id' });
        }
    });

    it('uses the flight detail messages when the document is missing or not a flight', async () => {
        const { runReport } = handlers();
        global.fetch.resolves({
            ok: false,
            status: 404,
            json: async () => ({ error: 'not_found', reason: 'missing' })
        });
        await runReport(req, res);
        expect(res.status.calledWith(404)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Flight not found' });
        expect(String(global.fetch.firstCall.args[0])).to.not.include('/_view/');
        expect(global.fetch.callCount).to.equal(1);

        res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        global.fetch = sinon.stub().resolves({
            ok: true,
            json: async () => ({ _id: FLIGHT_ID, type: 'Veteran', name: FLIGHT_NAME })
        });
        await runReport(req, res);
        expect(res.status.calledWith(400)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Document is not a flight record' });
        expect(global.fetch.callCount).to.equal(1);
        expect(String(global.fetch.firstCall.args[0])).to.not.include('/_view/');
    });

    it('reads only the flight document and one flight_pairings page, ignoring extra query keys', async () => {
        const { runReport } = handlers();
        const flight = flightDocument({ completed: true });
        const onFlight = veteran({ id: 'vet-1', first: 'VetFirst', last: 'VetLast', bus: 'Alpha4' });
        const otherFlight = veteran({
            id: 'vet-other',
            first: 'Ott',
            last: 'OtherFlight',
            flightId: `${FLIGHT_NAME}-B`
        });
        global.fetch.onFirstCall().resolves({
            ok: true,
            json: async () => flight
        });
        global.fetch.onSecondCall().callsFake(async (url) => {
            const href = String(url);
            expect(href).to.not.include('_find');
            expect(href).to.not.include('\ufff0');
            expect(href).to.include('/_design/basic/_view/flight_pairings');
            expect(href).to.not.include('flight_assignment');
            expect(href).to.not.include('all_by_flight');
            const params = paramsOf(href);
            expect(JSON.parse(params.get('startkey'))).to.deep.equal([FLIGHT_NAME]);
            expect(JSON.parse(params.get('endkey'))).to.deep.equal([FLIGHT_NAME, {}]);
            expect(params.get('include_docs')).to.equal('true');
            expect(params.get('limit')).to.equal('500');
            expect(params.has('skip')).to.equal(false);
            expect(params.has('startkey_docid')).to.equal(false);
            return {
                ok: true,
                json: async () => ({
                    rows: [
                        viewRow(onFlight),
                        viewRow(otherFlight),
                        { id: 'no-doc', key: [FLIGHT_NAME, 'no-doc', 0], value: { name_last: 'ShouldSkip' }, doc: null }
                    ]
                })
            };
        });

        req.query = { flightId: FLIGHT_ID, format: 'pdf' };
        await runReport(req, res);

        expect(global.fetch.callCount).to.equal(2);
        expect(String(global.fetch.firstCall.args[0])).to.include(`/${FLIGHT_ID}`);
        expect(String(global.fetch.firstCall.args[0])).to.not.include('/_view/');
        expect(statusOf(res)).to.equal(200);
        const body = res.json.firstCall.args[0];
        expect(body.params).to.deep.equal({ flightId: FLIGHT_ID });
        expect(JSON.stringify(body)).to.include('VetLast');
        expect(JSON.stringify(body)).to.not.include('OtherFlight');
        expect(JSON.stringify(body)).to.not.include('ShouldSkip');
        expect(body.sections.length).to.be.greaterThan(0);
    });

    it('reads every flight_pairings page before responding', async () => {
        const { runReport } = handlers();
        const flight = flightDocument();
        const page2 = veteran({ id: 'vet-page-2', first: 'Page', last: 'Second', bus: 'Alpha1' });
        let viewCalls = 0;
        global.fetch.callsFake(async (url) => {
            const href = String(url);
            expect(href).to.not.include('_find');
            if (!href.includes('/_view/')) {
                return { ok: true, json: async () => flight };
            }
            viewCalls += 1;
            expect(href).to.include('/_design/basic/_view/flight_pairings');
            const params = paramsOf(href);
            expect(JSON.parse(params.get('endkey'))).to.deep.equal([FLIGHT_NAME, {}]);
            expect(JSON.stringify(JSON.parse(params.get('endkey')))).to.not.include('\ufff0');
            expect(params.get('include_docs')).to.equal('true');
            expect(params.get('limit')).to.equal('500');
            if (viewCalls === 1) {
                expect(params.has('skip')).to.equal(false);
                const rows = Array.from({ length: 500 }, (_, index) => ({
                    id: `page-row-${index}`,
                    key: [FLIGHT_NAME, `page-row-${index}`, 0],
                    doc: null
                }));
                return { ok: true, json: async () => ({ rows }) };
            }
            expect(res.json.called, 'response waits for both pages').to.equal(false);
            expect(params.get('skip')).to.equal('1');
            expect(params.get('startkey_docid')).to.equal('page-row-499');
            expect(JSON.parse(params.get('startkey'))).to.deep.equal([FLIGHT_NAME, 'page-row-499', 0]);
            return { ok: true, json: async () => ({ rows: [viewRow(page2)] }) };
        });

        await runReport(req, res);

        expect(viewCalls).to.equal(2);
        expect(statusOf(res)).to.equal(200);
        expect(JSON.stringify(res.json.firstCall.args[0])).to.include('Second');
    });

    it('returns 500 when the view is not ok and hides the CouchDB reason', async () => {
        const { runReport } = handlers();
        global.fetch.onFirstCall().resolves({
            ok: true,
            json: async () => flightDocument()
        });
        global.fetch.onSecondCall().resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'couch-view-down', error: 'internal_server_error' })
        });

        await runReport(req, res);

        expect(res.status.calledWith(500)).to.equal(true);
        const body = res.json.firstCall.args[0];
        expect(body).to.have.keys('error');
        expect(body.error).to.be.a('string').and.not.empty;
        expect(body.error).to.not.include('couch-view-down');
        expect(body.error).to.not.include('internal_server_error');
    });

    it('returns 503 when the database session cannot be established', async () => {
        const { runReport } = handlers();
        global.fetch.resolves({
            ok: false,
            status: 401
        });

        await runReport(req, res);

        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
    });

    it('returns 403 for a report the caller cannot run, before params and before a database call', async () => {
        const { runReport } = handlers();
        const admin = {
            id: 'admin-packet',
            title: 'Admin packet',
            permission: 'documents:admin',
            params: [{ name: 'flightId', type: 'string', required: true }],
            source: { design: 'basic', view: 'flight_pairings', includeDocs: true },
            sections: []
        };
        req.params.id = 'admin-packet';
        req.user = { permissions: ['exports:read'] };
        req.query = {};
        req.reportDefinitions = [admin];
        await runReport(req, res);

        expect(global.fetch.called).to.equal(false);
        expect(res.status.calledWith(403)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({
            message: 'Forbidden: requires permission documents:admin',
            requiredPermission: 'documents:admin'
        });

        res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        global.fetch = sinon.stub();
        await runReport({
            params: { id: 'flight-packet' },
            query: {},
            user: { permissions: ['records:read'] },
            dbCookie: req.dbCookie
        }, res);
        expect(global.fetch.called).to.equal(false);
        expect(res.status.calledWith(403)).to.equal(true);
        expect(res.json.firstCall.args[0]).to.deep.equal({
            message: 'Forbidden: requires permission exports:read',
            requiredPermission: 'exports:read'
        });
    });

    it('returns 200 with empty sections and warnings when nobody is on a colored bus', async () => {
        const { runReport } = handlers();
        global.fetch.onFirstCall().resolves({
            ok: true,
            json: async () => flightDocument()
        });
        global.fetch.onSecondCall().resolves({
            ok: true,
            json: async () => ({
                rows: [viewRow(veteran({ id: 'vet-none', first: 'Dee', last: 'Nobody', bus: 'None' }))]
            })
        });

        await runReport(req, res);

        expect(statusOf(res)).to.equal(200);
        expect(res.json.firstCall.args[0].sections).to.deep.equal([]);
        expect(res.json.firstCall.args[0].warnings).to.deep.equal([]);
    });

    it('returns 200 when a pair is on two different buses', async () => {
        const { runReport } = handlers();
        const vet = veteran({
            id: 'vet-1',
            first: 'VetFirst',
            last: 'VetLast',
            bus: 'Alpha4',
            guardianId: 'guard-1'
        });
        const guard = guardian({ id: 'guard-1', first: 'GuardFirst', last: 'GuardLast', bus: 'Bravo1' });
        global.fetch.onFirstCall().resolves({
            ok: true,
            json: async () => flightDocument()
        });
        global.fetch.onSecondCall().resolves({
            ok: true,
            json: async () => ({ rows: [viewRow(vet), viewRow(guard)] })
        });

        await runReport(req, res);

        expect(statusOf(res)).to.equal(200);
        const body = res.json.firstCall.args[0];
        expect(body.warnings).to.deep.equal([
            'VetLast is on Alpha Green but paired guardian GuardLast is on Bravo Red.'
        ]);
        expect(body.sections.map((item) => item.group)).to.include.members(['Alpha4', 'Bravo1']);
    });
});
