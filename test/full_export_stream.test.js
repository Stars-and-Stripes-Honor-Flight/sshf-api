/**
 * Streaming full-data export (issue #85, memory rewrite).
 *
 * Pins two-pass (or more) `_all_docs` streaming for POST /exports/full:
 * discovery without retaining documents, sequential ZIP entries piped to
 * the response, manifest.json last, pass-to-pass drift, mid-stream
 * failure, and client abort. Fixtures use fictional names and ids only.
 *
 * These tests fail until routes/exports.js streams the archive instead of
 * buffering the whole database, every output file, and the ZIP Buffer.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import { inflateRawSync } from 'node:zlib';
import express from 'express';
import { expect } from 'chai';
import sinon from 'sinon';
import { VIEW_PAGE_SIZE } from '../utils/exact_view.js';
import { buildFullExportFiles } from '../models/full_export.js';

const FULL_EXPORT_USER = Object.freeze({
    email: 'alex.admin@example.org',
    firstName: 'Alex',
    lastName: 'Admin',
    permissions: ['exports:admin']
});

const PAGE_COUNT = 5;

async function loadExportFullData() {
    const mod = await import('../routes/exports.js');
    expect(mod.exportFullData, 'routes/exports.js must export exportFullData(req, res)').to.be.a('function');
    return mod.exportFullData;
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

function parseJsonBody(buf) {
    const text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function sha256Hex(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

function findEocd(buf) {
    for (let i = buf.length - 22; i >= 0; i -= 1) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            return i;
        }
    }
    return -1;
}

function isCompleteZip(buffer) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    return buf.length >= 22 && findEocd(buf) >= 0;
}

function readZipDirectory(buffer) {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const eocd = findEocd(buf);
    expect(eocd, 'ZIP end of central directory').to.be.at.least(0);
    const count = buf.readUInt16LE(eocd + 10);
    let offset = buf.readUInt32LE(eocd + 16);
    const entries = {};
    const order = [];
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
        order.push(name);
        offset += 46 + nameLen + extraLen + commentLen;
    }
    return { entries, order };
}

function veteranDoc(id, overrides = {}) {
    return {
        _id: id,
        _rev: '1-aaa',
        type: 'Veteran',
        name: { first: 'Pat', last: 'Rivera' },
        flight: { id: 'SSHF-Fixture', status: 'Active' },
        ...overrides
    };
}

function fixtureDocs() {
    return {
        veteran: {
            _id: 'vet-fixture-1',
            _rev: '1-aaa',
            type: 'Veteran',
            name: { first: 'Pat', last: 'Rivera' },
            flight: {
                id: 'SSHF-Fixture',
                status: 'Active',
                history: [{ id: 'SSHF-Old', change: 'assigned' }]
            }
        },
        guardian: {
            _id: 'grd-fixture-1',
            _rev: '1-bbb',
            type: 'Guardian',
            name: { first: 'Sam', last: 'Nguyen' },
            veteran: {
                pairings: [
                    { id: 'vet-fixture-1', name: 'Pat Rivera' },
                    { id: 'vet-fixture-2', name: 'Jordan Hale' }
                ]
            }
        },
        flight: {
            _id: 'flt-fixture-1',
            _rev: '1-ccc',
            type: 'Flight',
            name: 'SSHF-Fixture',
            capacity: -5
        },
        volunteer: {
            _id: 'vol-fixture-1',
            _rev: '1-ddd',
            type: 'Volunteer',
            name: { first: 'Casey', last: 'Volunteer' }
        }
    };
}

function multiPageRows({ pageCount = PAGE_COUNT, extras = [] } = {}) {
    const pages = [];
    for (let page = 0; page < pageCount; page += 1) {
        const rows = [];
        const size = page === pageCount - 1 ? 3 : VIEW_PAGE_SIZE;
        for (let i = 0; i < size; i += 1) {
            const id = `vet-p${page}-${String(i).padStart(4, '0')}`;
            rows.push(allDocsRow(id, veteranDoc(id, {
                name: { first: 'Pat', last: `Row${page}${i}` }
            })));
        }
        pages.push(rows);
    }
    pages[0][0] = allDocsRow('_design/basic', {
        _id: '_design/basic',
        _rev: '1-d',
        views: {}
    });
    pages[0][1] = allDocsRow('vet-deleted', {
        _id: 'vet-deleted',
        _rev: '2-x',
        _deleted: true,
        type: 'Veteran'
    });
    if (extras.length > 0) {
        pages[pages.length - 1].push(...extras);
        if (pages[pages.length - 1].length >= VIEW_PAGE_SIZE) {
            throw new Error('fixture extras overflow the last _all_docs page');
        }
    }
    return pages;
}

function pageIndexForUrl(url, pages) {
    const href = String(url);
    const params = new URLSearchParams(href.split('?')[1] || '');
    expect(href).to.include('/_all_docs');
    expect(params.get('include_docs')).to.equal('true');
    expect(params.get('limit')).to.equal(String(VIEW_PAGE_SIZE));
    const startkey = params.get('startkey');
    if (!startkey) {
        return 0;
    }
    expect(params.get('skip')).to.equal('1');
    const lastId = JSON.parse(startkey);
    for (let i = 0; i < pages.length - 1; i += 1) {
        if (pages[i][pages[i].length - 1].id === lastId) {
            return i + 1;
        }
    }
    expect.fail(`unexpected _all_docs startkey ${startkey}`);
    return -1;
}

function allDocsCalls() {
    return global.fetch.getCalls().filter((call) => String(call.args[0]).includes('/_all_docs'));
}

function scanStartCount(calls = allDocsCalls()) {
    return calls.filter((call) => {
        const params = new URLSearchParams(String(call.args[0]).split('?')[1] || '');
        return !params.get('startkey');
    }).length;
}

function parseAuditEvents(logSpy) {
    const events = [];
    for (const call of logSpy.getCalls()) {
        const line = call.args[0];
        if (typeof line !== 'string' || !line.startsWith('{')) {
            continue;
        }
        try {
            const parsed = JSON.parse(line);
            if (typeof parsed.event === 'string' && parsed.event.startsWith('full_data_export_')) {
                events.push(parsed);
            }
        } catch {
            // Ignore non-JSON console lines from other code.
        }
    }
    return events;
}

function requestExport(port, {
    body = '{}',
    onFirstByte,
    abortAfterFirstByte = false
} = {}) {
    return new Promise((resolve, reject) => {
        const payload = Buffer.from(body);
        const chunks = [];
        let settled = false;
        const finish = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(result);
        };
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            method: 'POST',
            path: '/exports/full',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': payload.length
            }
        }, (res) => {
            res.on('data', (chunk) => {
                chunks.push(chunk);
                if (typeof onFirstByte === 'function') {
                    onFirstByte();
                }
                if (abortAfterFirstByte) {
                    req.destroy();
                }
            });
            res.on('end', () => {
                finish({
                    status: res.statusCode,
                    headers: res.headers,
                    buf: Buffer.concat(chunks),
                    ended: true
                });
            });
            res.on('aborted', () => {
                finish({
                    status: res.statusCode,
                    headers: res.headers,
                    buf: Buffer.concat(chunks),
                    ended: false,
                    aborted: true
                });
            });
            res.on('error', () => {
                finish({
                    status: res.statusCode,
                    headers: res.headers,
                    buf: Buffer.concat(chunks),
                    ended: false,
                    error: true
                });
            });
        });
        req.on('error', (error) => {
            if (abortAfterFirstByte || chunks.length > 0) {
                finish({
                    status: null,
                    headers: {},
                    buf: Buffer.concat(chunks),
                    ended: false,
                    error: true
                });
                return;
            }
            reject(error);
        });
        req.write(payload);
        req.end();
        finish.request = req;
    });
}

async function withFullExportServer(run, { wrapResponse } = {}) {
    const exportFullData = await loadExportFullData();
    const exportApp = express();
    exportApp.use(express.json());
    exportApp.post('/exports/full', (req, res, next) => {
        req.user = { ...FULL_EXPORT_USER };
        req.dbCookie = 'AuthSession=test-cookie';
        if (typeof wrapResponse === 'function') {
            wrapResponse(res);
        }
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

function stubPagedFetch(pages, { onFetch } = {}) {
    global.fetch.callsFake(async (url) => {
        const index = pageIndexForUrl(url, pages);
        if (typeof onFetch === 'function') {
            await onFetch({ url, index, callNumber: allDocsCalls().length });
        }
        return allDocsResponse(pages[index]);
    });
}

describe('POST /exports/full streaming', function () {
    this.timeout(15000);

    const originalEnv = { ...process.env };

    beforeEach(() => {
        delete process.env.K_SERVICE;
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
            // Audit module is present on main after PR #257.
        }
    });

    it('writes ZIP bytes before the last write-pass page is fetched and does not res.send a full Buffer', async () => {
        const pages = multiPageRows();
        let fetchCount = 0;
        let firstByteAtFetch = null;
        const sendBodies = [];

        stubPagedFetch(pages, {
            onFetch: async () => {
                fetchCount += 1;
                await new Promise((resolve) => {
                    setImmediate(resolve);
                });
            }
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port, {
                onFirstByte: () => {
                    if (firstByteAtFetch === null) {
                        firstByteAtFetch = fetchCount;
                    }
                }
            });
            expect(response.status).to.equal(200);
            expect(isCompleteZip(response.buf), 'successful export is a complete ZIP').to.equal(true);
        }, {
            wrapResponse: (res) => {
                const originalSend = res.send.bind(res);
                res.send = (body) => {
                    sendBodies.push(body);
                    return originalSend(body);
                };
            }
        });

        expect(fetchCount, 'multi-page export reads every page at least once').to.be.at.least(PAGE_COUNT);
        expect(firstByteAtFetch, 'response started before the export finished reading').to.be.a('number');
        expect(
            firstByteAtFetch,
            'ZIP bytes must arrive before the last _all_docs page fetch (still buffering the whole archive)'
        ).to.be.below(fetchCount);

        const sentFullBuffer = sendBodies.some((body) => Buffer.isBuffer(body) && isCompleteZip(body));
        expect(sentFullBuffer, 'handler must not res.send a complete ZIP Buffer').to.equal(false);
    });

    it('pages _all_docs in a discovery pass and again while writing, skipping design and deleted docs', async () => {
        const pages = multiPageRows({ pageCount: 2 });
        stubPagedFetch(pages);

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status).to.equal(200);
            const { entries } = readZipDirectory(response.buf);
            const veterans = JSON.parse(entries['json/veterans.json'].toString('utf8'));
            expect(veterans.some((doc) => doc._id === '_design/basic')).to.equal(false);
            expect(veterans.some((doc) => doc._id === 'vet-deleted')).to.equal(false);
            expect(veterans.length).to.equal((VIEW_PAGE_SIZE - 2) + 3);
        });

        const calls = allDocsCalls();
        expect(scanStartCount(calls), 'discovery pass plus at least one write pass').to.be.at.least(2);
        expect(calls.length).to.be.at.least(4);

        const startkeys = calls.map((call) => {
            const params = new URLSearchParams(String(call.args[0]).split('?')[1] || '');
            return params.get('startkey');
        });
        expect(startkeys.filter((value) => value === null).length).to.be.at.least(2);
        expect(startkeys.some((value) => value === JSON.stringify(pages[0][pages[0].length - 1].id))).to.equal(true);
    });

    it('matches v2.3.0 entry names and contents, with manifest.json last and matching checksums', async () => {
        const docs = fixtureDocs();
        const documents = [docs.veteran, docs.guardian, docs.flight, docs.volunteer];
        global.fetch.callsFake(async (url) => {
            const href = String(url);
            expect(href).to.include('/_all_docs');
            return allDocsResponse(documents.map((doc) => allDocsRow(doc._id, doc)));
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port, {
                body: JSON.stringify({ reason: 'Phase 1 stream fixture' })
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

            const { entries, order } = readZipDirectory(response.buf);
            expect(order[order.length - 1], 'manifest.json is the last ZIP entry').to.equal('manifest.json');

            const manifest = JSON.parse(entries['manifest.json'].toString('utf8'));
            const expected = buildFullExportFiles({
                documents,
                exportId: manifest.exportId,
                exportedAt: manifest.exportedAt,
                exporterVersion: manifest.exporterVersion,
                actor: manifest.actor,
                reason: 'Phase 1 stream fixture',
                database: manifest.database
            });

            const expectedNames = Object.keys(expected.files).sort();
            expect(Object.keys(entries).sort()).to.deep.equal(expectedNames);

            for (const name of expectedNames) {
                if (name === 'manifest.json') {
                    continue;
                }
                expect(entries[name].equals(Buffer.from(expected.files[name], 'utf8')), name).to.equal(true);
            }

            expect(manifest.counts).to.deep.equal(expected.manifest.counts);
            expect(manifest.busColorLegend).to.deep.equal(expected.manifest.busColorLegend);
            expect(manifest.derivedColumns).to.deep.equal(expected.manifest.derivedColumns);
            expect(manifest.files).to.be.an('array').that.is.not.empty;
            for (const file of manifest.files) {
                const body = entries[file.path];
                expect(body, file.path).to.be.instanceOf(Buffer);
                expect(file.bytes, file.path).to.equal(body.length);
                expect(file.sha256, file.path).to.equal(sha256Hex(body));
            }
        });
    });

    it('ignores a CSV column discovered only after header discovery and counts what was written', async () => {
        const pass1 = veteranDoc('vet-fixture-1');
        const pass2 = veteranDoc('vet-fixture-1', { late_only_field: 'appeared-later' });
        let scan = 0;

        global.fetch.callsFake(async (url) => {
            const params = new URLSearchParams(String(url).split('?')[1] || '');
            expect(String(url)).to.include('/_all_docs');
            if (!params.get('startkey')) {
                scan += 1;
            }
            const doc = scan <= 1 ? pass1 : pass2;
            return allDocsResponse([allDocsRow(doc._id, doc)]);
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status, 'pass-2 drift must not crash the export').to.equal(200);
            const { entries } = readZipDirectory(response.buf);
            const veteransJson = JSON.parse(entries['json/veterans.json'].toString('utf8'));
            expect(veteransJson).to.have.length(1);
            expect(veteransJson[0].late_only_field).to.equal('appeared-later');

            const csv = entries['csv/veterans.csv'].toString('utf8');
            const header = csv.split('\n')[0];
            expect(header.split(',')).to.not.include('late_only_field');

            const manifest = JSON.parse(entries['manifest.json'].toString('utf8'));
            expect(manifest.counts.veterans).to.equal(veteransJson.length);
            expect(manifest.warnings, 'omitted late CSV columns are recorded').to.be.an('array').that.is.not.empty;
            expect(manifest.warnings.join('\n')).to.match(/late_only_field/);
            expect(manifest.warnings.join('\n')).to.match(/csv\/veterans\.csv/);
        });
    });

    it('returns JSON 500 with no ZIP bytes when discovery fails', async () => {
        global.fetch.resolves({
            ok: false,
            status: 500,
            json: async () => ({ error: 'server_error', reason: 'discovery failed' })
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status).to.equal(500);
            expect(response.headers['content-type']).to.match(/application\/json/);
            expect(parseJsonBody(response.buf).error).to.be.a('string').and.not.empty;
            expect(response.buf.includes(Buffer.from('PK'))).to.equal(false);
            expect(isCompleteZip(response.buf)).to.equal(false);
        });
    });

    it('returns JSON 503 with no ZIP bytes when the session fails during discovery', async () => {
        global.fetch.rejects(new Error('connect ECONNREFUSED'));

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status).to.equal(503);
            expect(parseJsonBody(response.buf).error).to.be.a('string').and.not.empty;
            expect(isCompleteZip(response.buf)).to.equal(false);
        });
    });

    it('destroys the response, releases the lock, and logs abort/fail when CouchDB fails after streaming starts', async () => {
        const pages = multiPageRows({ pageCount: 2 });
        let scan = 0;
        const logSpy = sinon.spy(console, 'log');

        global.fetch.callsFake(async (url) => {
            const params = new URLSearchParams(String(url).split('?')[1] || '');
            if (!params.get('startkey')) {
                scan += 1;
            }
            if (scan >= 2) {
                return {
                    ok: false,
                    status: 500,
                    json: async () => ({ error: 'server_error', reason: 'write pass failed' })
                };
            }
            const index = pageIndexForUrl(url, pages);
            return allDocsResponse(pages[index]);
        });

        await withFullExportServer(async (port) => {
            const failed = await requestExport(port);
            expect(failed.status, 'headers may already be 200 once streaming starts').to.be.oneOf([200, null]);
            expect(isCompleteZip(failed.buf), 'must not emit a valid-looking truncated ZIP').to.equal(false);

            const events = parseAuditEvents(logSpy).map((entry) => entry.event);
            expect(events).to.include('full_data_export_started');
            expect(
                events.includes('full_data_export_aborted') || events.includes('full_data_export_failed'),
                'logs full_data_export_aborted or full_data_export_failed'
            ).to.equal(true);

            scan = 0;
            global.fetch.callsFake(async (url) => {
                const index = pageIndexForUrl(url, pages);
                return allDocsResponse(pages[index]);
            });
            const recovered = await requestExport(port);
            expect(recovered.status).to.equal(200);
            expect(isCompleteZip(recovered.buf)).to.equal(true);
        });
    });

    it('destroys the response and releases the lock when the session fails after streaming starts', async () => {
        const docs = fixtureDocs();
        let scan = 0;
        const logSpy = sinon.spy(console, 'log');

        global.fetch.callsFake(async (url) => {
            const href = String(url);
            if (href.includes('/_session')) {
                throw new Error('connect ECONNREFUSED');
            }
            const params = new URLSearchParams(href.split('?')[1] || '');
            if (!params.get('startkey')) {
                scan += 1;
            }
            if (scan >= 2) {
                throw new Error('connect ECONNREFUSED');
            }
            return allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]);
        });

        await withFullExportServer(async (port) => {
            const failed = await requestExport(port);
            expect(isCompleteZip(failed.buf), 'session error after headers must not finish a ZIP').to.equal(false);

            const events = parseAuditEvents(logSpy).map((entry) => entry.event);
            expect(
                events.includes('full_data_export_aborted') || events.includes('full_data_export_failed')
            ).to.equal(true);

            scan = 0;
            global.fetch.callsFake(async () => allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]));
            const recovered = await requestExport(port);
            expect(recovered.status).to.equal(200);
        });
    });

    it('stops further page fetches and releases the lock when the client aborts mid-stream', async () => {
        const pages = multiPageRows();
        let releaseStall;
        const stall = new Promise((resolve) => {
            releaseStall = resolve;
        });
        let stalled = false;
        let fetchesAfterAbort = null;

        stubPagedFetch(pages, {
            onFetch: async ({ callNumber }) => {
                // Stall a write-pass page so a buffered implementation cannot
                // finish reading before the client would have seen ZIP bytes.
                if (callNumber === PAGE_COUNT + 2) {
                    stalled = true;
                    await stall;
                }
            }
        });

        await withFullExportServer(async (port) => {
            try {
                let firstByteSeen = false;
                const firstByte = new Promise((resolve, reject) => {
                    const timer = setTimeout(() => {
                        reject(new Error(
                            'ZIP bytes did not arrive while a later _all_docs page was stalled; export is still buffering'
                        ));
                    }, 4000);
                    requestExport(port, {
                        abortAfterFirstByte: true,
                        onFirstByte: () => {
                            firstByteSeen = true;
                            clearTimeout(timer);
                            resolve();
                        }
                    }).catch(reject);
                });

                await firstByte;
                expect(firstByteSeen).to.equal(true);
                expect(
                    stalled,
                    'write pass reached the stalled page (buffered export finishes every _all_docs read before sending ZIP bytes)'
                ).to.equal(true);

                const fetchesAtAbort = allDocsCalls().length;
                releaseStall();
                const exportMod = await import('../routes/exports.js');
                expect(exportMod.waitUntilFullExportIdle, 'waitUntilFullExportIdle').to.be.a('function');
                await exportMod.waitUntilFullExportIdle();
                fetchesAfterAbort = allDocsCalls().length;
                expect(
                    fetchesAfterAbort,
                    'client abort must stop further _all_docs page fetches'
                ).to.equal(fetchesAtAbort);

                stubPagedFetch(pages);
                const recovered = await requestExport(port);
                expect(recovered.status).to.equal(200);
                expect(isCompleteZip(recovered.buf)).to.equal(true);
            } finally {
                releaseStall();
            }
        });
    });

    it('destroys the client connection after a mid-stream CouchDB error instead of finishing HTTP 200', async () => {
        const pages = multiPageRows({ pageCount: 2 });
        let scan = 0;

        global.fetch.callsFake(async (url) => {
            const params = new URLSearchParams(String(url).split('?')[1] || '');
            if (!params.get('startkey')) {
                scan += 1;
            }
            if (scan >= 2) {
                return {
                    ok: false,
                    status: 500,
                    json: async () => ({ error: 'server_error', reason: 'write pass failed' })
                };
            }
            const index = pageIndexForUrl(url, pages);
            return allDocsResponse(pages[index]);
        });

        await withFullExportServer(async (port) => {
            const failed = await requestExport(port);
            expect(failed.ended, 'must not complete the HTTP response after a partial ZIP').to.equal(false);
            expect(
                failed.aborted || failed.error || failed.status === null,
                'client must see a connection abort or error, not a finished 200'
            ).to.equal(true);
            expect(isCompleteZip(failed.buf), 'must not emit a valid-looking truncated ZIP').to.equal(false);
        });
    });

    it('records per-file manifest records from the pass that wrote each file', async () => {
        let scan = 0;
        const first = veteranDoc('vet-fixture-1');
        const second = veteranDoc('vet-fixture-2');

        global.fetch.callsFake(async (url) => {
            const params = new URLSearchParams(String(url).split('?')[1] || '');
            expect(String(url)).to.include('/_all_docs');
            if (!params.get('startkey')) {
                scan += 1;
            }
            // Scan 1 discovery and scan 2 json/veterans.json see one veteran.
            // Later CSV scans see two veterans.
            const docs = scan <= 2 ? [first] : [first, second];
            return allDocsResponse(docs.map((doc) => allDocsRow(doc._id, doc)));
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status).to.equal(200);
            const { entries } = readZipDirectory(response.buf);
            const veteransJson = JSON.parse(entries['json/veterans.json'].toString('utf8'));
            const csvRows = entries['csv/veterans.csv'].toString('utf8').trimEnd().split('\n').length - 1;
            const manifest = JSON.parse(entries['manifest.json'].toString('utf8'));
            const jsonFile = manifest.files.find((file) => file.path === 'json/veterans.json');
            const csvFile = manifest.files.find((file) => file.path === 'csv/veterans.csv');

            expect(veteransJson).to.have.length(1);
            expect(csvRows).to.equal(2);
            expect(manifest.counts.veterans).to.equal(veteransJson.length);
            expect(jsonFile.records).to.equal(veteransJson.length);
            expect(csvFile.records).to.equal(csvRows);
        });
    });

    it('records each omitted drift column once per CSV file', async () => {
        const pass1 = [
            veteranDoc('vet-fixture-1'),
            veteranDoc('vet-fixture-2')
        ];
        const pass2 = [
            veteranDoc('vet-fixture-1', { late_only_field: 'appeared-later' }),
            veteranDoc('vet-fixture-2', { late_only_field: 'appeared-later' })
        ];
        let scan = 0;

        global.fetch.callsFake(async (url) => {
            const params = new URLSearchParams(String(url).split('?')[1] || '');
            if (!params.get('startkey')) {
                scan += 1;
            }
            const docs = scan <= 1 ? pass1 : pass2;
            return allDocsResponse(docs.map((doc) => allDocsRow(doc._id, doc)));
        });

        await withFullExportServer(async (port) => {
            const response = await requestExport(port);
            expect(response.status).to.equal(200);
            const { entries } = readZipDirectory(response.buf);
            const manifest = JSON.parse(entries['manifest.json'].toString('utf8'));
            const lateWarnings = manifest.warnings.filter((warning) => (
                warning.includes('csv/veterans.csv') && warning.includes('late_only_field')
            ));
            expect(lateWarnings).to.have.length(1);
        });
    });

    it('holds the single-flight lock until abort teardown finishes', async () => {
        const docs = fixtureDocs();
        let releaseFirstFetch;
        const firstFetchGate = new Promise((resolve) => {
            releaseFirstFetch = resolve;
        });
        let firstFetchStarted;
        const firstFetchStartedGate = new Promise((resolve) => {
            firstFetchStarted = resolve;
        });
        let releaseFinish;
        const finishGate = new Promise((resolve) => {
            releaseFinish = resolve;
        });
        let finishStarted;
        const finishStartedGate = new Promise((resolve) => {
            finishStarted = resolve;
        });
        const audit = await import('../utils/export_audit.js');
        audit.registerExportAuditSink({
            name: 'hold-finish',
            async recordStart() {},
            async recordFinish() {
                finishStarted();
                await finishGate;
            }
        });

        let firstFetch = true;
        global.fetch.callsFake(async () => {
            if (firstFetch) {
                firstFetch = false;
                firstFetchStarted();
                await firstFetchGate;
            }
            return allDocsResponse([
                allDocsRow(docs.veteran._id, docs.veteran)
            ]);
        });

        await withFullExportServer(async (port) => {
            try {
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
                    firstFetchStartedGate.then(() => {
                        req.destroy();
                        resolve();
                    }).catch(reject);
                });
                await finishStartedGate;

                const blocked = await requestExport(port);
                expect(blocked.status, 'retry must wait until abort teardown releases the lock').to.equal(429);
                expect(parseJsonBody(blocked.buf)).to.deep.equal({
                    error: 'A full data export is already in progress. Please try again shortly.'
                });

                releaseFinish();
                releaseFirstFetch();
                const exportMod = await import('../routes/exports.js');
                expect(exportMod.waitUntilFullExportIdle, 'waitUntilFullExportIdle').to.be.a('function');
                await exportMod.waitUntilFullExportIdle();

                const recovered = await requestExport(port);
                expect(recovered.status).to.equal(200);
                expect(isCompleteZip(recovered.buf)).to.equal(true);
            } finally {
                releaseFirstFetch();
                releaseFinish();
            }
        });
    });
});
