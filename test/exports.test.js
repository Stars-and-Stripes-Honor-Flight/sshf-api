/**
 * Export routes stay GET /exports/flight, /exports/callcenterfollowup, and
 * /exports/tourlead. Handlers resolve flightName against the flights view,
 * read the view (include_docs) in pages, and send the CSV from
 * models/export_csv.js. They do not call a CouchDB _list.
 *   formatFlightCsv(rows)               active_by_flight
 *   formatCallCenterFollowupCsv(rows)   active_by_flight
 *   formatTourLeadCsv(rows)             flight_pairings
 * rows is the view rows array. Each row includes doc.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { sampleExportRows } from './fixtures/export-csv-rows.js';
import {
    exportFlightCsv,
    exportCallCenterFollowUpCsv,
    exportTourLeadCsv
} from '../routes/exports.js';

const exportCsvHref = '../models/export_csv.js';

async function loadExportCsv() {
    try {
        const mod = await import(exportCsvHref);
        for (const name of ['formatFlightCsv', 'formatCallCenterFollowupCsv', 'formatTourLeadCsv']) {
            expect(mod[name], `models/export_csv.js must export ${name}(rows)`).to.be.a('function');
        }
        return mod;
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            expect.fail(
                'Missing models/export_csv.js. Export formatFlightCsv(rows), '
                + 'formatCallCenterFollowupCsv(rows), and formatTourLeadCsv(rows).'
            );
        }
        throw error;
    }
}

function viewResponse(rows) {
    return {
        ok: true,
        status: 200,
        json: async () => ({ total_rows: rows.length, offset: 0, rows }),
        text: async () => 'couchdb-list-body'
    };
}

function flightsViewResponse(names) {
    return viewResponse(names.map((name, index) => ({
        id: `flight-${index}`,
        key: ['2026-04-01', name],
        value: null
    })));
}

function activeByFlightUrl() {
    const call = global.fetch.getCalls()
        .find((entry) => String(entry.args[0]).includes('/_design/basic/_view/active_by_flight?'));
    return call ? String(call.args[0]) : null;
}

async function expectFormatterCsv(res, rows, formatName) {
    const mod = await loadExportCsv();
    expect(res.send.calledOnce).to.be.true;
    expect(res.send.firstCall.args[0]).to.equal(mod[formatName](structuredClone(rows)));
}

describe('Exports Route Handlers', () => {
    let req;
    let res;

    beforeEach(() => {
        req = {
            query: {
                flightName: 'SSHF-Apr2026'
            },
            dbCookie: 'AuthSession=test-cookie'
        };

        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy(),
            setHeader: sinon.spy(),
            send: sinon.spy()
        };

        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
    });

    describe('exportFlightCsv', () => {
        it('returns 400 when flightName is missing', async () => {
            req.query = {};

            await exportFlightCsv(req, res);

            expect(res.status.calledOnceWith(400)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('flightName parameter is required');
        });

        it('returns 400 when filter is invalid', async () => {
            req.query.filter = 'InvalidFilter';

            await exportFlightCsv(req, res);

            expect(res.status.calledOnceWith(400)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('filter must be one of: All, Veterans, Guardians');
        });

        it('exports CSV with default All filter', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'Veteran']);
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Apr2026']));
            global.fetch.onCall(1).resolves(viewResponse(rows));

            await exportFlightCsv(req, res);

            expect(global.fetch.calledTwice).to.be.true;
            expect(String(global.fetch.firstCall.args[0])).to.include('/_design/basic/_view/flights?');
            const url = global.fetch.secondCall.args[0];
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Apr2026%22%2C%22a%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Apr2026%22%2C%22Z%22%5D');
            expect(url).to.include('include_docs=true');
            expect(url).to.include('limit=500');

            const options = global.fetch.secondCall.args[1];
            expect(options.headers.Accept).to.equal('application/json');
            expect(options.headers.Cookie).to.equal('AuthSession=test-cookie');

            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="FlightInfo.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatFlightCsv');
        });

        it('exports CSV with Veterans filter', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'Veteran']);
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Apr2026']));
            global.fetch.onCall(1).resolves(viewResponse(rows));
            req.query.filter = 'Veterans';

            await exportFlightCsv(req, res);

            const url = activeByFlightUrl();
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Apr2026%22%2C%22Veteran%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Apr2026%22%2C%22Veteran%22%5D');
            expect(url).to.include('include_docs=true');
            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="FlightInfo.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatFlightCsv');
        });

        it('exports CSV with Guardians filter', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'Guardian']);
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Apr2026']));
            global.fetch.onCall(1).resolves(viewResponse(rows));
            req.query.filter = 'Guardians';

            await exportFlightCsv(req, res);

            const url = activeByFlightUrl();
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Apr2026%22%2C%22Guardian%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Apr2026%22%2C%22Guardian%22%5D');
            expect(url).to.include('include_docs=true');
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="FlightInfo.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatFlightCsv');
        });

        it('returns a stable message when CouchDB responds with reason', async () => {
            const errorLog = sinon.stub(console, 'error');
            global.fetch.resolves({
                ok: false,
                status: 500,
                json: async () => ({ error: 'internal_server_error', reason: 'couch failure' })
            });

            await exportFlightCsv(req, res);

            expect(res.status.calledOnceWith(500)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({
                error: 'Failed to retrieve flight export'
            });
            expect(JSON.stringify(res.json.firstCall.args[0])).to.not.include('couch failure');
            expect(JSON.stringify(errorLog.args)).to.include('couch failure');
        });

        it('returns fallback error when CouchDB error body has no reason/error', async () => {
            global.fetch.resolves({
                ok: false,
                status: 500,
                json: async () => ({})
            });

            await exportFlightCsv(req, res);

            expect(res.status.calledOnceWith(500)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve flight export');
        });

        it('returns 503 when db session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await exportFlightCsv(req, res);

            expect(res.status.calledOnceWith(503)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });
    });

    describe('exportCallCenterFollowUpCsv', () => {
        it('exports CSV when flightName is provided', async () => {
            req.query = { flightName: 'SSHF-Test01' };
            const rows = sampleExportRows('SSHF-Test01', ['SSHF-Test01', 'Veteran']);
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Test01']));
            global.fetch.onCall(1).resolves(viewResponse(rows));

            await exportCallCenterFollowUpCsv(req, res);

            const url = activeByFlightUrl();
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Test01%22%2C%22a%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Test01%22%2C%22Z%22%5D');
            expect(url).to.include('include_docs=true');
            expect(url).to.include('limit=500');
            expect(global.fetch.secondCall.args[1].headers.Accept).to.equal('application/json');
            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="CallCenterFollowUp.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatCallCenterFollowupCsv');
        });

        it('returns 400 when flightName is missing', async () => {
            req.query = {};

            await exportCallCenterFollowUpCsv(req, res);

            expect(res.status.calledOnceWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('flightName parameter is required');
        });
    });

    describe('exportTourLeadCsv', () => {
        it('returns 400 when flightName is missing', async () => {
            req.query = {};

            await exportTourLeadCsv(req, res);

            expect(res.status.calledOnceWith(400)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('flightName parameter is required');
        });

        function pairingsCalls() {
            return global.fetch.getCalls()
                .map((call) => String(call.args[0]))
                .filter((url) => url.includes('/_design/basic/_view/flight_pairings?'));
        }

        it('exports CSV for an existing flight with an exact, paged flight_pairings range', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'vet-1', 0]);
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Apr2026-Overflow', 'SSHF-Apr2026']));
            global.fetch.onCall(1).resolves(viewResponse(rows));

            await exportTourLeadCsv(req, res);

            const flightsUrl = String(global.fetch.firstCall.args[0]);
            expect(flightsUrl).to.include('/_design/basic/_view/flights?');
            expect(flightsUrl).to.not.include('include_docs=true');

            const urls = pairingsCalls();
            expect(urls).to.have.length(1);
            const url = urls[0];
            expect(url).to.not.include('/_list/');
            const params = new URLSearchParams(url.split('?')[1]);
            expect(JSON.parse(params.get('startkey'))).to.deep.equal(['SSHF-Apr2026']);
            expect(JSON.parse(params.get('endkey'))).to.deep.equal(['SSHF-Apr2026', {}]);
            expect(params.get('include_docs')).to.equal('true');
            expect(params.get('limit')).to.equal('500');
            expect(url).to.not.include('SSHF-Apr2026Z');
            expect(global.fetch.secondCall.args[1].headers.Accept).to.equal('application/json');
            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="TourLead.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatTourLeadCsv');
        });

        it('returns 404 without reading flight_pairings when flightName is only a prefix of existing flights', async () => {
            req.query = { flightName: 'S' };
            global.fetch.resolves(flightsViewResponse(['SSHF-Apr2026', 'SSHF-May2026']));

            await exportTourLeadCsv(req, res);

            expect(res.status.calledOnceWith(404)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Flight not found' });
            expect(res.send.called).to.be.false;
            expect(pairingsCalls()).to.have.length(0);
        });

        it('returns 404 for the unassigned "None" bucket when no flight has that name', async () => {
            req.query = { flightName: 'None' };
            global.fetch.resolves(flightsViewResponse(['SSHF-Apr2026']));

            await exportTourLeadCsv(req, res);

            expect(res.status.calledOnceWith(404)).to.be.true;
            expect(pairingsCalls()).to.have.length(0);
        });

        it('pages flight_pairings from the last row until a short page', async () => {
            const page = Array.from({ length: 500 }, (_unused, index) => ({
                id: `vet-${String(index).padStart(3, '0')}`,
                key: ['SSHF-Apr2026', `vet-${String(index).padStart(3, '0')}`, 0],
                value: {},
                doc: {}
            }));
            global.fetch.onCall(0).resolves(flightsViewResponse(['SSHF-Apr2026']));
            global.fetch.onCall(1).resolves(viewResponse(page));
            global.fetch.onCall(2).resolves(viewResponse([]));

            await exportTourLeadCsv(req, res);

            const urls = pairingsCalls();
            expect(urls).to.have.length(2);
            const second = new URLSearchParams(urls[1].split('?')[1]);
            expect(JSON.parse(second.get('startkey'))).to.deep.equal(['SSHF-Apr2026', 'vet-499', 0]);
            expect(second.get('startkey_docid')).to.equal('vet-499');
            expect(second.get('skip')).to.equal('1');
            expect(JSON.parse(second.get('endkey'))).to.deep.equal(['SSHF-Apr2026', {}]);
            expect(res.send.calledOnce).to.be.true;
        });

        it('returns fallback error message when non-OK response is not JSON', async () => {
            global.fetch.resolves({
                ok: false,
                status: 500,
                json: async () => {
                    throw new Error('not json');
                }
            });

            await exportTourLeadCsv(req, res);

            expect(res.status.calledOnceWith(500)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve tour lead export');
        });
    });
});
