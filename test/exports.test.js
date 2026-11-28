/**
 * Export routes stay GET /exports/flight, /exports/callcenterfollowup, and
 * /exports/tourlead. Handlers read the view (include_docs) and send the
 * CSV from models/export_csv.js. They do not call a CouchDB _list.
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
            global.fetch.resolves(viewResponse(rows));

            await exportFlightCsv(req, res);

            expect(global.fetch.calledOnce).to.be.true;
            const url = global.fetch.firstCall.args[0];
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Apr2026%22%2C%22a%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Apr2026%22%2C%22Z%22%5D');
            expect(url).to.include('include_docs=true');

            const options = global.fetch.firstCall.args[1];
            expect(options.headers.Accept).to.equal('application/json');
            expect(options.headers.Cookie).to.equal('AuthSession=test-cookie');

            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="FlightInfo.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatFlightCsv');
        });

        it('exports CSV with Veterans filter', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'Veteran']);
            global.fetch.resolves(viewResponse(rows));
            req.query.filter = 'Veterans';

            await exportFlightCsv(req, res);

            const url = global.fetch.firstCall.args[0];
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
            global.fetch.resolves(viewResponse(rows));
            req.query.filter = 'Guardians';

            await exportFlightCsv(req, res);

            const url = global.fetch.firstCall.args[0];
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
            global.fetch.resolves(viewResponse(rows));

            await exportCallCenterFollowUpCsv(req, res);

            const url = global.fetch.firstCall.args[0];
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/active_by_flight?');
            expect(url).to.include('startkey=%5B%22SSHF-Test01%22%2C%22a%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Test01%22%2C%22Z%22%5D');
            expect(url).to.include('include_docs=true');
            expect(global.fetch.firstCall.args[1].headers.Accept).to.equal('application/json');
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

        it('exports CSV with flight_pairings params and descending=false', async () => {
            const rows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'vet-1', 0]);
            global.fetch.resolves(viewResponse(rows));

            await exportTourLeadCsv(req, res);

            const url = global.fetch.firstCall.args[0];
            expect(url).to.not.include('/_list/');
            expect(url).to.include('/_design/basic/_view/flight_pairings?');
            expect(url).to.include('startkey=%5B%22SSHF-Apr2026%22%5D');
            expect(url).to.include('endkey=%5B%22SSHF-Apr2026Z%22%5D');
            expect(url).to.include('include_docs=true');
            expect(url).to.include('descending=false');
            expect(global.fetch.firstCall.args[1].headers.Accept).to.equal('application/json');
            expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.be.true;
            expect(res.setHeader.calledWith('Content-Disposition', 'attachment; filename="TourLead.csv"')).to.be.true;
            await expectFormatterCsv(res, rows, 'formatTourLeadCsv');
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
