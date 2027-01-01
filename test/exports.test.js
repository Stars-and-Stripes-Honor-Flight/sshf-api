/**
 * Export routes stay GET /exports/flight, /exports/callcenterfollowup, and
 * /exports/tourlead. Handlers resolve flightName against the flights view,
 * read the view (include_docs) in pages, and send the CSV from
 * models/export_csv.js. They do not call a CouchDB _list.
 *   formatFlightCsv(rows)               active_by_flight
 *   formatCallCenterFollowupCsv(rows)   active_by_flight
 *   formatTourLeadCsv(rows)             flight_pairings
 * rows is the view rows array. Each row includes doc.
 *
 * POST /exports/full (#85) is covered at the bottom of this file. Those
 * tests fail until routes/exports.js exports exportFullData and index.js
 * mounts the route. ZIP entries are read with Node zlib, with no extra
 * dependency.
 */
import http from 'node:http';
import { inflateRawSync } from 'node:zlib';
import express from 'express';
import { expect } from 'chai';
import sinon from 'sinon';
import { sampleExportRows } from './fixtures/export-csv-rows.js';
import {
    exportFlightCsv,
    exportCallCenterFollowUpCsv,
    exportTourLeadCsv
} from '../routes/exports.js';
import { app } from '../index.js';
import { dbSession } from '../utils/db.js';
import { permissionsForRoles } from '../utils/permissions.js';
import { VIEW_PAGE_SIZE } from '../utils/exact_view.js';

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

const FULL_EXPORT_USER = Object.freeze({
    email: 'alex.admin@example.org',
    firstName: 'Alex',
    lastName: 'Admin',
    permissions: ['exports:admin']
});

const ROLE_ENV = {
    AUTHZ_ROLE_READ_GROUPS: 'sshf_app_dev_read_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_WRITE_GROUPS: 'sshf_app_dev_write_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_FULL_GROUPS: 'sshf_app_dev_full_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_MEDICAL_GROUPS: 'sshf_app_dev_medical_access@starsandstripeshonorflight.org',
    AUTHZ_ROLE_REVIEW_GROUPS: 'sshf_app_dev_review_access@starsandstripeshonorflight.org'
};

async function loadExportFullData() {
    const mod = await import('../routes/exports.js');
    expect(mod.exportFullData, 'routes/exports.js must export exportFullData(req, res)').to.be.a('function');
    return mod.exportFullData;
}

async function loadExportAudit() {
    try {
        const mod = await import('../utils/export_audit.js');
        expect(mod.registerExportAuditSink, 'registerExportAuditSink').to.be.a('function');
        expect(mod.clearExportAuditSinks, 'clearExportAuditSinks').to.be.a('function');
        return mod;
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            expect.fail('Missing utils/export_audit.js for POST /exports/full audit coverage.');
        }
        throw error;
    }
}

function routeByKey(key) {
    for (const layer of app._router.stack) {
        if (!layer.route) {
            continue;
        }
        const methods = Object.keys(layer.route.methods).filter((method) => layer.route.methods[method]);
        for (const method of methods) {
            if (`${method.toUpperCase()} ${layer.route.path}` === key) {
                return layer.route;
            }
        }
    }
    return null;
}

function isRateLimitHandle(handle) {
    return Boolean(
        handle
        && typeof handle.resetKey === 'function'
        && typeof handle.getKey === 'function'
    );
}

function allDocsResponse(rows) {
    return {
        ok: true,
        status: 200,
        json: async () => ({ total_rows: rows.length, offset: 0, rows }),
        text: async () => JSON.stringify({ rows })
    };
}

function allDocsRow(id, doc) {
    return { id, key: id, value: { rev: doc?._rev || '1-x' }, doc };
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
        server.on('error', reject);
    });
}

function closeServer(server) {
    return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    });
}

function requestBinary(port, { method = 'POST', path = '/exports/full', body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : Buffer.from(body);
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            method,
            path,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
                ...headers
            }
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    buf: Buffer.concat(chunks)
                });
            });
        });
        req.on('error', reject);
        if (payload) {
            req.write(payload);
        }
        req.end();
        resolve.request = req;
    });
}

function parseJsonBody(buf) {
    const text = buf.toString('utf8');
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function readZipEntries(buffer) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    let eocd = -1;
    for (let i = buf.length - 22; i >= 0; i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    expect(eocd, 'ZIP end of central directory').to.be.at.least(0);
    const count = buf.readUInt16LE(eocd + 10);
    let offset = buf.readUInt32LE(eocd + 16);
    const entries = {};
    for (let n = 0; n < count; n += 1) {
        expect(buf.readUInt32LE(offset), 'central directory signature').to.equal(0x02014b50);
        const method = buf.readUInt16LE(offset + 10);
        const compSize = buf.readUInt32LE(offset + 20);
        const nameLen = buf.readUInt16LE(offset + 28);
        const extraLen = buf.readUInt16LE(offset + 30);
        const commentLen = buf.readUInt16LE(offset + 32);
        const localOffset = buf.readUInt32LE(offset + 42);
        const name = buf.slice(offset + 46, offset + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
        const localNameLen = buf.readUInt16LE(localOffset + 26);
        const localExtraLen = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const compressed = buf.slice(dataStart, dataStart + compSize);
        let data;
        if (method === 0) {
            data = compressed;
        } else if (method === 8) {
            data = inflateRawSync(compressed);
        } else {
            expect.fail(`unsupported ZIP compression method ${method} for ${name}`);
        }
        entries[name] = data;
        offset += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
}

function fixtureDocs() {
    return {
        veteran: {
            _id: 'vet-fixture-1',
            _rev: '1-aaa',
            type: 'Veteran',
            name: { first: 'Pat', last: 'Rivera' },
            flight: { id: 'SSHF-Fixture', status: 'Active' }
        },
        guardian: {
            _id: 'grd-fixture-1',
            _rev: '1-bbb',
            type: 'Guardian',
            name: { first: 'Sam', last: 'Nguyen' }
        },
        flight: {
            _id: 'flt-fixture-1',
            _rev: '1-ccc',
            type: 'Flight',
            name: 'SSHF-Fixture'
        }
    };
}

async function withFullExportServer(run) {
    const exportFullData = await loadExportFullData();
    const exportApp = express();
    exportApp.use(express.json());
    exportApp.post('/exports/full', (req, res, next) => {
        req.user = { ...FULL_EXPORT_USER };
        req.dbCookie = 'AuthSession=test-cookie';
        Promise.resolve(exportFullData(req, res)).catch(next);
    });
    const server = http.createServer(exportApp);
    const port = await listen(server);
    try {
        await run(port);
    } finally {
        await closeServer(server);
    }
}

describe('POST /exports/full', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        delete process.env.K_SERVICE;
        Object.assign(process.env, ROLE_ENV);
        global.fetch = sinon.stub();
    });

    afterEach(async () => {
        for (const key of Object.keys(process.env)) {
            if (!(key in originalEnv)) {
                delete process.env[key];
            }
        }
        for (const [key, value] of Object.entries(originalEnv)) {
            process.env[key] = value;
        }
        try {
            const audit = await import('../utils/export_audit.js');
            if (typeof audit.clearExportAuditSinks === 'function') {
                audit.clearExportAuditSinks();
            }
        } catch {
            // Module is absent until Phase 2.
        }
    });

    it('mounts authenticate, exports:admin, a rate limiter, dbSession, and exportFullData', async () => {
        const exportFullData = await loadExportFullData();
        const route = routeByKey('POST /exports/full');
        expect(route, 'POST /exports/full is mounted').to.not.equal(null);
        const names = route.stack.map((layer) => layer.handle.name);
        expect(names[0]).to.equal('authenticate');
        expect(names[1]).to.equal('requirePermission');
        expect(route.stack[1].handle.requiredPermissions).to.deep.equal(['exports:admin']);
        expect(isRateLimitHandle(route.stack[2].handle), 'full export rate limiter').to.equal(true);
        expect(route.stack[3].handle).to.equal(dbSession);
        expect(route.stack[4].handle).to.equal(exportFullData);
        expect(route.stack[4].handle.name).to.equal('exportFullData');
    });

    it('returns 401 when the request has no bearer token', async () => {
        const server = http.createServer(app);
        const port = await listen(server);
        try {
            const response = await requestBinary(port, { body: '{}' });
            expect(response.status).to.equal(401);
            const body = parseJsonBody(response.buf);
            expect(body.message).to.match(/Unauthorized/);
            expect(global.fetch.called).to.equal(false);
        } finally {
            await closeServer(server);
        }
    });

    it('forbids READ, WRITE, REVIEW, and MEDICAL and allows FULL', () => {
        const route = routeByKey('POST /exports/full');
        expect(route, 'POST /exports/full is mounted').to.not.equal(null);
        const gate = route.stack[1].handle;

        for (const role of ['READ', 'WRITE', 'REVIEW', 'MEDICAL']) {
            const res = {
                statusCode: null,
                body: null,
                status(code) {
                    this.statusCode = code;
                    return this;
                },
                json(payload) {
                    this.body = payload;
                    return this;
                }
            };
            let nextCalled = false;
            gate({ user: { permissions: permissionsForRoles([role]) } }, res, () => {
                nextCalled = true;
            });
            expect(nextCalled, role).to.equal(false);
            expect(res.statusCode, role).to.equal(403);
            expect(res.body, role).to.deep.equal({
                message: 'Forbidden: requires permission exports:admin',
                requiredPermission: 'exports:admin'
            });
        }

        const allowed = {
            statusCode: null,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json() {
                return this;
            }
        };
        let fullNext = false;
        gate({ user: { permissions: permissionsForRoles(['FULL']) } }, allowed, () => {
            fullNext = true;
        });
        expect(fullNext).to.equal(true);
        expect(allowed.statusCode).to.equal(null);
    });

    it('pages _all_docs, skips design and deleted docs, and returns a ZIP with the export headers', async () => {
        const docs = fixtureDocs();
        const firstPage = [];
        for (let i = 0; i < VIEW_PAGE_SIZE; i += 1) {
            const id = `vet-page-${String(i).padStart(3, '0')}`;
            firstPage.push(allDocsRow(id, {
                _id: id,
                _rev: '1-p',
                type: 'Veteran',
                name: { first: 'Pat', last: `Row${i}` }
            }));
        }
        firstPage[0] = allDocsRow('_design/basic', {
            _id: '_design/basic',
            _rev: '1-d',
            views: {}
        });
        firstPage[1] = allDocsRow('vet-deleted', {
            _id: 'vet-deleted',
            _rev: '2-x',
            _deleted: true,
            type: 'Veteran'
        });
        const lastFirstId = firstPage[firstPage.length - 1].id;
        const secondPage = [
            allDocsRow(docs.veteran._id, docs.veteran),
            allDocsRow(docs.guardian._id, docs.guardian),
            allDocsRow(docs.flight._id, docs.flight)
        ];

        global.fetch.callsFake(async (url) => {
            const href = String(url);
            expect(href).to.include('/_all_docs');
            expect(href).to.not.include('review');
            const params = new URLSearchParams(href.split('?')[1] || '');
            expect(params.get('include_docs')).to.equal('true');
            expect(params.get('limit')).to.equal(String(VIEW_PAGE_SIZE));
            if (!params.get('startkey')) {
                return allDocsResponse(firstPage);
            }
            expect(params.get('startkey')).to.equal(JSON.stringify(lastFirstId));
            expect(params.get('skip')).to.equal('1');
            return allDocsResponse(secondPage);
        });

        await withFullExportServer(async (port) => {
            const response = await requestBinary(port, {
                body: JSON.stringify({ reason: '  Phase 1 dry run  ' })
            });
            expect(response.status).to.equal(200);
            expect(response.headers['content-type']).to.match(/application\/zip/);
            expect(response.headers['cache-control']).to.equal('no-store');
            expect(response.headers['content-disposition']).to.match(
                /^attachment; filename="sshf-data-export-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.zip"$/
            );
            expect(response.headers['x-export-id']).to.match(
                /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
            );

            const entries = readZipEntries(response.buf);
            for (const path of [
                'manifest.json',
                'README.txt',
                'json/veterans.json',
                'json/guardians.json',
                'json/flights.json',
                'csv/veterans.csv',
                'csv/guardians.csv',
                'csv/flights.csv',
                'csv/veteran_history.csv',
                'csv/guardian_history.csv',
                'csv/guardian_pairings.csv'
            ]) {
                expect(entries[path], path).to.be.instanceOf(Buffer);
            }
            expect(entries).to.not.have.property('json/other.json');
            expect(entries).to.not.have.property('csv/other.csv');

            const veterans = JSON.parse(entries['json/veterans.json'].toString('utf8'));
            expect(veterans.some((doc) => doc._id === 'vet-fixture-1')).to.equal(true);
            expect(veterans.some((doc) => doc._id === '_design/basic')).to.equal(false);
            expect(veterans.some((doc) => doc._id === 'vet-deleted')).to.equal(false);
            expect(veterans).to.have.length(VIEW_PAGE_SIZE - 2 + 1);

            const manifest = JSON.parse(entries['manifest.json'].toString('utf8'));
            expect(manifest.exportId).to.equal(response.headers['x-export-id']);
            expect(manifest.actor).to.deep.equal({
                email: 'alex.admin@example.org',
                name: 'Alex Admin'
            });
            expect(manifest.reason).to.equal('Phase 1 dry run');
            expect(JSON.stringify(manifest)).to.not.match(/DB_URL|DB_PASS|AuthSession=test-cookie/);
        });

        const allDocsCalls = global.fetch.getCalls()
            .filter((call) => String(call.args[0]).includes('/_all_docs'));
        expect(allDocsCalls.length).to.equal(20);
    });

    it('returns 400 for a non-object body, a non-string reason, and a reason longer than 500 characters', async () => {
        await withFullExportServer(async (port) => {
            const cases = [
                { body: JSON.stringify(['nope']), label: 'array body' },
                { body: JSON.stringify({ reason: 12 }), label: 'non-string reason' },
                { body: JSON.stringify({ reason: 'x'.repeat(501) }), label: 'overlong reason' }
            ];
            for (const item of cases) {
                const response = await requestBinary(port, { body: item.body });
                expect(response.status, item.label).to.equal(400);
                const body = parseJsonBody(response.buf);
                expect(body, item.label).to.be.an('object');
                expect(body.error, item.label).to.be.a('string').and.not.empty;
            }
            expect(global.fetch.called).to.equal(false);
        });
    });

    it('accepts a missing body and an empty object', async () => {
        const docs = fixtureDocs();
        global.fetch.resolves(allDocsResponse([
            allDocsRow(docs.veteran._id, docs.veteran)
        ]));

        await withFullExportServer(async (port) => {
            const emptyObject = await requestBinary(port, { body: '{}' });
            expect(emptyObject.status).to.equal(200);
            const missing = await requestBinary(port, {});
            expect(missing.status).to.equal(200);
        });
    });

    it('returns 429 with Retry-After while another export is in flight and releases the lock after success', async () => {
        const docs = fixtureDocs();
        let releaseFirst;
        const firstGate = new Promise((resolve) => {
            releaseFirst = resolve;
        });
        let firstStarted;
        const firstStartedGate = new Promise((resolve) => {
            firstStarted = resolve;
        });

        global.fetch.callsFake(async () => {
            firstStarted();
            await firstGate;
            return allDocsResponse([allDocsRow(docs.veteran._id, docs.veteran)]);
        });

        await withFullExportServer(async (port) => {
            const firstPromise = requestBinary(port, { body: '{}' });
            await firstStartedGate;
            const blocked = await requestBinary(port, { body: '{}' });
            expect(blocked.status).to.equal(429);
            expect(parseJsonBody(blocked.buf)).to.deep.equal({
                error: 'A full data export is already in progress. Please try again shortly.'
            });
            expect(blocked.headers['retry-after']).to.match(/^[1-9]\d*$/);
            releaseFirst();
            const first = await firstPromise;
            expect(first.status).to.equal(200);

            global.fetch.callsFake(async () => allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]));
            const after = await requestBinary(port, { body: '{}' });
            expect(after.status).to.equal(200);
        });
    });

    it('releases the single-flight lock after a CouchDB error', async () => {
        global.fetch.resolves({
            ok: false,
            status: 500,
            json: async () => ({ error: 'server_error', reason: 'boom' })
        });

        await withFullExportServer(async (port) => {
            const failed = await requestBinary(port, { body: '{}' });
            expect(failed.status).to.equal(500);
            expect(parseJsonBody(failed.buf).error).to.be.a('string').and.not.empty;

            const docs = fixtureDocs();
            global.fetch.resolves(allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]));
            const recovered = await requestBinary(port, { body: '{}' });
            expect(recovered.status).to.equal(200);
        });
    });

    it('releases the single-flight lock after the client aborts', async () => {
        const docs = fixtureDocs();
        let releaseFirst;
        const firstGate = new Promise((resolve) => {
            releaseFirst = resolve;
        });
        let firstStarted;
        const firstStartedGate = new Promise((resolve) => {
            firstStarted = resolve;
        });

        global.fetch.callsFake(async () => {
            firstStarted();
            await firstGate;
            return allDocsResponse([allDocsRow(docs.veteran._id, docs.veteran)]);
        });

        await withFullExportServer(async (port) => {
            await new Promise((resolve, reject) => {
                const req = http.request({
                    hostname: '127.0.0.1',
                    port,
                    method: 'POST',
                    path: '/exports/full',
                    headers: { 'Content-Type': 'application/json' }
                });
                req.on('error', () => resolve());
                req.write('{}');
                req.end();
                firstStartedGate.then(() => {
                    req.destroy();
                    resolve();
                }).catch(reject);
            });
            releaseFirst();
            const exportMod = await import('../routes/exports.js');
            expect(exportMod.waitUntilFullExportIdle, 'waitUntilFullExportIdle').to.be.a('function');
            await exportMod.waitUntilFullExportIdle();

            global.fetch.callsFake(async () => allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]));

            const recovered = await requestBinary(port, { body: '{}' });
            expect(recovered.status).to.equal(200);
        });
    });

    it('returns 500 when CouchDB fails before streaming', async () => {
        global.fetch.resolves({
            ok: false,
            status: 500,
            json: async () => ({ error: 'server_error' })
        });

        await withFullExportServer(async (port) => {
            const response = await requestBinary(port, { body: '{}' });
            expect(response.status).to.equal(500);
            expect(response.headers['content-type']).to.match(/application\/json/);
            expect(parseJsonBody(response.buf).error).to.be.a('string').and.not.empty;
        });
    });

    it('returns 500 and does not read CouchDB when a fail-closed audit sink throws on start', async () => {
        const audit = await loadExportAudit();
        audit.registerExportAuditSink({
            name: 'broken-sink',
            async recordStart() {
                throw new Error('sink unavailable');
            },
            async recordFinish() {}
        });

        await withFullExportServer(async (port) => {
            const response = await requestBinary(port, { body: '{}' });
            expect(response.status).to.equal(500);
            expect(parseJsonBody(response.buf).error).to.be.a('string').and.not.empty;
            expect(global.fetch.called).to.equal(false);
        });
    });

    it('returns 503 when the CouchDB session cannot be established', async () => {
        global.fetch.rejects(new Error('connect ECONNREFUSED'));

        await withFullExportServer(async (port) => {
            const response = await requestBinary(port, { body: '{}' });
            expect(response.status).to.equal(503);
            expect(parseJsonBody(response.buf).error).to.be.a('string').and.not.empty;
        });
    });

    it('returns 429 from the full-export rate limiter after the configured max', async () => {
        const route = routeByKey('POST /exports/full');
        expect(route, 'POST /exports/full is mounted').to.not.equal(null);
        expect(isRateLimitHandle(route.stack[2].handle), 'full export rate limiter').to.equal(true);

        const docs = fixtureDocs();
        global.fetch.resolves(allDocsResponse([
            allDocsRow(docs.veteran._id, docs.veteran)
        ]));

        const exportFullData = await loadExportFullData();
        const limiter = route.stack[2].handle;
        const exportApp = express();
        exportApp.use(express.json());
        exportApp.post('/exports/full', (req, _res, next) => {
            req.user = { ...FULL_EXPORT_USER };
            req.dbCookie = 'AuthSession=test-cookie';
            next();
        }, limiter, (req, res, next) => {
            Promise.resolve(exportFullData(req, res)).catch(next);
        });
        const server = http.createServer(exportApp);
        const port = await listen(server);
        try {
            const first = await requestBinary(port, { body: '{}' });
            const second = await requestBinary(port, { body: '{}' });
            const third = await requestBinary(port, { body: '{}' });
            expect(first.status).to.equal(200);
            expect(second.status).to.equal(200);
            expect(third.status).to.equal(429);
            expect(parseJsonBody(third.buf)).to.deep.equal({
                message: 'Too many requests. Please wait and try again.'
            });
        } finally {
            await closeServer(server);
        }
    });
});
