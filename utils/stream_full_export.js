import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import yazl from 'yazl';
import { VIEW_PAGE_SIZE } from './exact_view.js';
import {
    applyFullExportDiscoveryDocument,
    buildFullExportManifest,
    buildFullExportReadme,
    buildParentCsvRow,
    collectDerivedColumnNamesFromHeaders,
    createFullExportDiscovery,
    discoveryChildCsvHeaders,
    discoveryParentCsvHeaders,
    documentExportBucket,
    extractChildRowsForDocument,
    serializeCsvDataRows
} from '../models/full_export.js';

class FullExportLoadError extends Error {
    constructor(message) {
        super(message);
        this.name = 'FullExportLoadError';
    }
}

function shouldExportDocument(row) {
    if (!row?.id || String(row.id).startsWith('_design/')) {
        return false;
    }
    const doc = row.doc;
    return Boolean(doc) && doc._deleted !== true;
}

/**
 * @param {object} req
 * @param {object} context
 */
async function* iterateAllDocs(req, context) {
    const {
        dbFetch,
        dbUrl,
        dbName,
        shouldContinue,
        getResponseErrorMessage
    } = context;
    let startkey = null;
    let pageIndex = 0;

    for (;;) {
        if (!shouldContinue()) {
            throw clientAbortError();
        }

        const params = new URLSearchParams();
        params.set('include_docs', 'true');
        params.set('limit', String(VIEW_PAGE_SIZE));
        if (startkey !== null) {
            params.set('startkey', JSON.stringify(startkey));
            params.set('skip', '1');
        }

        const response = await waitUnlessAborted(
            dbFetch(req, `${dbUrl}/${dbName}/_all_docs?${params.toString()}`),
            shouldContinue
        );
        if (!shouldContinue()) {
            throw clientAbortError();
        }
        if (!response.ok) {
            const message = await getResponseErrorMessage(response, 'Failed to load documents for full export');
            throw new FullExportLoadError(message);
        }

        pageIndex += 1;
        const data = await response.json();
        if (!shouldContinue()) {
            throw clientAbortError();
        }
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        for (const row of rows) {
            if (!shouldContinue()) {
                throw clientAbortError();
            }
            if (!shouldExportDocument(row)) {
                continue;
            }
            yield row.doc;
        }

        if (rows.length < VIEW_PAGE_SIZE) {
            break;
        }
        startkey = rows[rows.length - 1].id;
        if (pageIndex > 1) {
            for (let pause = 0; pause < 3; pause += 1) {
                if (!shouldContinue()) {
                    throw clientAbortError();
                }
                await new Promise((resolve) => setImmediate(resolve));
            }
        }
    }
}

async function writeZipBufferEntry(zipfile, metadataPath, body) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    return new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        zipfile.on('error', onError);
        zipfile.addBuffer(buf, metadataPath);
        queueMicrotask(() => {
            zipfile.removeListener('error', onError);
            resolve({
                path: metadataPath,
                bytes: buf.length,
                sha256: createHash('sha256').update(buf).digest('hex'),
                records: metadataPath === 'README.txt' ? 0 : undefined
            });
        });
    });
}

async function writeZipStringEntry(zipfile, metadataPath, text) {
    return writeZipBufferEntry(zipfile, metadataPath, Buffer.from(text, 'utf8'));
}

async function writeZipGeneratorEntry(zipfile, metadataPath, generatorFactory, shouldContinue) {
    const hash = createHash('sha256');
    let bytes = 0;
    const entryStream = new PassThrough();

    const readable = Readable.from((async function* () {
        for await (const chunk of generatorFactory()) {
            if (!shouldContinue()) {
                throw clientAbortError();
            }
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            hash.update(buf);
            bytes += buf.length;
            yield buf;
        }
    })());

    readable.pipe(entryStream);

    return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
            zipfile.removeListener('error', onZipError);
        };
        const finish = (error, result) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            readable.destroy();
            if (error) {
                entryStream.destroy();
                reject(error);
            } else {
                resolve(result);
            }
        };

        const onZipError = (err) => finish(err);
        zipfile.once('error', onZipError);
        readable.on('error', finish);
        entryStream.on('error', finish);
        zipfile.addReadStream(entryStream, metadataPath);
        entryStream.on('end', () => {
            finish(null, {
                path: metadataPath,
                bytes,
                sha256: hash.digest('hex')
            });
        });
    });
}

function serializeCsvHeaderLine(headers) {
    return headers.map((header) => {
        const value = String(header);
        if (/[",\n\r\t]/.test(value)) {
            return `"${value.replace(/"/g, '""')}"`;
        }
        return value;
    }).join(',');
}

function alignChildRow(row, headers, fixedHeaders, warnings, csvPath) {
    const aligned = {};
    for (const header of headers) {
        aligned[header] = row[header] ?? '';
    }
    for (const key of Object.keys(row)) {
        if (headers.includes(key) || fixedHeaders.includes(key)) {
            continue;
        }
        warnings.push(
            `${csvPath} omitted column ${key} discovered after header discovery`
        );
    }
    return aligned;
}

function clientAbortError() {
    const err = new Error('client_aborted');
    err.code = 'CLIENT_ABORTED';
    return err;
}

async function waitUnlessAborted(promise, shouldContinue) {
    let timer;
    const aborted = new Promise((_, reject) => {
        const tick = () => {
            if (!shouldContinue()) {
                reject(clientAbortError());
                return;
            }
            timer = setImmediate(tick);
        };
        timer = setImmediate(tick);
    });
    try {
        return await Promise.race([promise, aborted]);
    } finally {
        clearImmediate(timer);
    }
}

/**
 * @param {object} options
 * @returns {Promise<{ manifest: object, bytesSent: number }>}
 */
export async function streamFullExportZip({
    req,
    res,
    dbFetch,
    dbUrl,
    dbName,
    shouldContinue,
    getResponseErrorMessage,
    exportId,
    exportedAt,
    exporterVersion,
    actor,
    reason,
    database,
    onStreamStart,
    onRegisterAbort
}) {
    const discovery = createFullExportDiscovery();
    const iterContext = {
        dbFetch,
        dbUrl,
        dbName,
        shouldContinue,
        getResponseErrorMessage
    };

    for await (const doc of iterateAllDocs(req, iterContext)) {
        applyFullExportDiscoveryDocument(doc, discovery);
    }

    if (!shouldContinue()) {
        throw clientAbortError();
    }

    if (typeof onStreamStart === 'function') {
        onStreamStart();
    }

    const zipfile = new yazl.ZipFile();
    let bytesSent = 0;
    let pipedToResponse = false;
    zipfile.outputStream.on('data', (chunk) => {
        bytesSent += chunk.length;
    });
    zipfile.outputStream.pipe(res);
    pipedToResponse = true;

    const abortZip = () => {
        if (!pipedToResponse) {
            return;
        }
        pipedToResponse = false;
        try {
            zipfile.outputStream.unpipe(res);
        } catch {
            // Response may already be torn down.
        }
        try {
            zipfile.end();
        } catch {
            // Zip may already be ended.
        }
        zipfile.outputStream.destroy();
    };
    if (typeof onRegisterAbort === 'function') {
        onRegisterAbort(abortZip);
    }

    const warnings = [];
    const writtenCounts = {
        veterans: 0,
        guardians: 0,
        flights: 0,
        other: 0,
        veteranHistoryRows: 0,
        guardianHistoryRows: 0,
        guardianPairingRows: 0
    };
    const fileEntries = [];

    async function* jsonArrayChunks(filterBucket) {
        yield Buffer.from('[');
        let first = true;
        for await (const doc of iterateAllDocs(req, iterContext)) {
            const bucket = documentExportBucket(doc);
            if (filterBucket === 'other') {
                if (bucket !== 'other') {
                    continue;
                }
                if (!discovery.hasOther) {
                    warnings.push(
                        `json/other.json skipped non-standard document ${doc._id} discovered after header discovery`
                    );
                    continue;
                }
                writtenCounts.other += 1;
            } else if (bucket !== filterBucket) {
                continue;
            } else {
                writtenCounts[bucket] += 1;
            }
            if (!first) {
                yield Buffer.from(',');
            }
            first = false;
            yield Buffer.from(JSON.stringify(doc));
        }
        yield Buffer.from(']\n');
    }

    async function* csvParentChunks(bucket, csvPath, docType) {
        const headers = discoveryParentCsvHeaders(discovery, bucket);
        yield Buffer.from(`${serializeCsvHeaderLine(headers)}\n`);
        for await (const doc of iterateAllDocs(req, iterContext)) {
            if (documentExportBucket(doc) !== bucket) {
                continue;
            }
            const row = buildParentCsvRow(doc, docType, headers, warnings, csvPath);
            yield Buffer.from(serializeCsvDataRows(headers, [row]));
        }
    }

    async function* csvChildChunks(docType, filterBucket, fixedHeaders, extraSet, csvPath, countKey, rowKind) {
        const headers = discoveryChildCsvHeaders(fixedHeaders, extraSet);
        yield Buffer.from(`${serializeCsvHeaderLine(headers)}\n`);
        for await (const doc of iterateAllDocs(req, iterContext)) {
            if (documentExportBucket(doc) !== filterBucket) {
                continue;
            }
            const extracted = extractChildRowsForDocument(doc, docType);
            const list = rowKind === 'pairings' ? extracted.pairingRows : extracted.historyRows;
            for (const row of list) {
                writtenCounts[countKey] += 1;
                const aligned = alignChildRow(row, headers, fixedHeaders, warnings, csvPath);
                yield Buffer.from(serializeCsvDataRows(headers, [aligned]));
            }
        }
    }

    async function ensureContinue() {
        if (!shouldContinue()) {
            throw clientAbortError();
        }
    }

    try {
        for (const [path, bucket] of [
            ['json/veterans.json', 'veterans'],
            ['json/guardians.json', 'guardians'],
            ['json/flights.json', 'flights']
        ]) {
            await ensureContinue();
            const entry = await writeZipGeneratorEntry(
                zipfile,
                path,
                () => jsonArrayChunks(bucket),
                shouldContinue
            );
            entry.records = writtenCounts[bucket];
            fileEntries.push(entry);
        }

        if (discovery.hasOther) {
            await ensureContinue();
            const otherJson = await writeZipGeneratorEntry(
                zipfile,
                'json/other.json',
                () => jsonArrayChunks('other'),
                shouldContinue
            );
            otherJson.records = writtenCounts.other;
            fileEntries.push(otherJson);

            await ensureContinue();
            const otherCsv = await writeZipGeneratorEntry(
                zipfile,
                'csv/other.csv',
                () => csvParentChunks('other', 'csv/other.csv', 'Other'),
                shouldContinue
            );
            otherCsv.records = writtenCounts.other;
            fileEntries.push(otherCsv);
        }

        for (const [path, bucket, docType] of [
            ['csv/veterans.csv', 'veterans', 'Veteran'],
            ['csv/guardians.csv', 'guardians', 'Guardian'],
            ['csv/flights.csv', 'flights', 'Flight']
        ]) {
            await ensureContinue();
            const entry = await writeZipGeneratorEntry(
                zipfile,
                path,
                () => csvParentChunks(bucket, path, docType),
                shouldContinue
            );
            entry.records = writtenCounts[bucket];
            fileEntries.push(entry);
        }

        await ensureContinue();
        const veteranHistoryEntry = await writeZipGeneratorEntry(
            zipfile,
            'csv/veteran_history.csv',
            () => csvChildChunks(
                'Veteran',
                'veterans',
                ['parent_id', 'history_source', 'entry_index'],
                discovery.veteranHistoryExtras,
                'csv/veteran_history.csv',
                'veteranHistoryRows',
                'history'
            ),
            shouldContinue
        );
        veteranHistoryEntry.records = writtenCounts.veteranHistoryRows;
        fileEntries.push(veteranHistoryEntry);

        await ensureContinue();
        const guardianHistoryEntry = await writeZipGeneratorEntry(
            zipfile,
            'csv/guardian_history.csv',
            () => csvChildChunks(
                'Guardian',
                'guardians',
                ['parent_id', 'history_source', 'entry_index'],
                discovery.guardianHistoryExtras,
                'csv/guardian_history.csv',
                'guardianHistoryRows',
                'history'
            ),
            shouldContinue
        );
        guardianHistoryEntry.records = writtenCounts.guardianHistoryRows;
        fileEntries.push(guardianHistoryEntry);

        await ensureContinue();
        const pairingsEntry = await writeZipGeneratorEntry(
            zipfile,
            'csv/guardian_pairings.csv',
            () => csvChildChunks(
                'Guardian',
                'guardians',
                ['guardian_id', 'pairing_index'],
                discovery.guardianPairingExtras,
                'csv/guardian_pairings.csv',
                'guardianPairingRows',
                'pairings'
            ),
            shouldContinue
        );
        pairingsEntry.records = writtenCounts.guardianPairingRows;
        fileEntries.push(pairingsEntry);

        fileEntries.push(await writeZipStringEntry(zipfile, 'README.txt', buildFullExportReadme()));

        const parentHeaderMap = {
            'csv/veterans.csv': discoveryParentCsvHeaders(discovery, 'veterans'),
            'csv/guardians.csv': discoveryParentCsvHeaders(discovery, 'guardians'),
            'csv/flights.csv': discoveryParentCsvHeaders(discovery, 'flights')
        };
        if (discovery.hasOther) {
            parentHeaderMap['csv/other.csv'] = discoveryParentCsvHeaders(discovery, 'other');
        }
        const derivedColumns = collectDerivedColumnNamesFromHeaders(parentHeaderMap);

        const manifest = buildFullExportManifest({
            exportId,
            exportedAt,
            exporterVersion,
            actor,
            reason,
            database,
            counts: { ...writtenCounts },
            derivedColumns,
            fileEntries,
            warnings
        });
        const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`;
        await writeZipStringEntry(zipfile, 'manifest.json', manifestBody);

        const outputFinished = finished(zipfile.outputStream);
        zipfile.end();
        await outputFinished;
        return { manifest, bytesSent };
    } catch (error) {
        abortZip();
        throw error;
    }
}

export { FullExportLoadError };