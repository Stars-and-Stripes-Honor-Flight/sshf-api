import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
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
    serializeCsvDataRows,
    serializeCsvHeaderLine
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

function isAbortLike(error, abortSignal) {
    return Boolean(abortSignal?.aborted)
        || error?.code === 'CLIENT_ABORTED'
        || error?.name === 'AbortError'
        || error?.code === 'ABORT_ERR';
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
        getResponseErrorMessage,
        abortSignal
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

        const fetchOptions = abortSignal ? { signal: abortSignal } : {};
        let response;
        try {
            response = await waitUnlessAborted(
                dbFetch(req, `${dbUrl}/${dbName}/_all_docs?${params.toString()}`, fetchOptions),
                abortSignal
            );
        } catch (error) {
            if (isAbortLike(error, abortSignal) || !shouldContinue()) {
                throw clientAbortError();
            }
            throw error;
        }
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
            // Yield so a client disconnect already queued on the socket can
            // run before the next _all_docs page fetch. This is not a poll.
            await yieldToEventLoop();
            await yieldToEventLoop();
            if (!shouldContinue()) {
                throw clientAbortError();
            }
        }
    }
}

function settleZipEntryWrite({
    zipfile,
    readable,
    entryStream,
    abortSignal,
    onSuccess
}) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
            zipfile.removeListener('error', onZipError);
            entryStream.removeListener('end', onEnd);
            entryStream.removeListener('close', onClose);
            if (abortSignal && onAbort) {
                abortSignal.removeEventListener('abort', onAbort);
            }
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
        const onEnd = () => finish(null, onSuccess());
        const onClose = () => {
            if (!settled) {
                finish(abortSignal?.aborted ? clientAbortError() : new Error('ZIP entry stream closed before completion'));
            }
        };
        const onAbort = () => finish(clientAbortError());

        zipfile.once('error', onZipError);
        readable.on('error', finish);
        entryStream.on('error', finish);
        entryStream.on('end', onEnd);
        entryStream.on('close', onClose);
        if (abortSignal) {
            if (abortSignal.aborted) {
                finish(clientAbortError());
                return;
            }
            abortSignal.addEventListener('abort', onAbort, { once: true });
        }
        zipfile.addReadStream(entryStream, readable.metadataPath);
    });
}

async function writeZipBufferEntry(zipfile, metadataPath, body, abortSignal) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const hash = createHash('sha256');
    let bytes = 0;
    const entryStream = new PassThrough();
    const readable = Readable.from((async function* () {
        hash.update(buf);
        bytes += buf.length;
        yield buf;
    })());
    readable.metadataPath = metadataPath;

    readable.pipe(entryStream);

    return settleZipEntryWrite({
        zipfile,
        readable,
        entryStream,
        abortSignal,
        onSuccess: () => ({
            path: metadataPath,
            bytes,
            sha256: hash.digest('hex'),
            records: metadataPath === 'README.txt' ? 0 : undefined
        })
    });
}

async function writeZipStringEntry(zipfile, metadataPath, text, abortSignal) {
    return writeZipBufferEntry(zipfile, metadataPath, Buffer.from(text, 'utf8'), abortSignal);
}

async function writeZipGeneratorEntry(zipfile, metadataPath, generatorFactory, shouldContinue, abortSignal) {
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
    readable.metadataPath = metadataPath;

    readable.pipe(entryStream);

    return settleZipEntryWrite({
        zipfile,
        readable,
        entryStream,
        abortSignal,
        onSuccess: () => ({
            path: metadataPath,
            bytes,
            sha256: hash.digest('hex')
        })
    });
}

function recordOmittedColumnWarning(warnings, csvPath, key) {
    const warning = `${csvPath} omitted column ${key} discovered after header discovery`;
    if (!warnings.includes(warning)) {
        warnings.push(warning);
    }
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
        recordOmittedColumnWarning(warnings, csvPath, key);
    }
    return aligned;
}

function clientAbortError() {
    const err = new Error('client_aborted');
    err.code = 'CLIENT_ABORTED';
    return err;
}

async function waitUnlessAborted(promise, abortSignal) {
    // Always observe the fetch so a raced abort cannot surface as an
    // unhandled rejection after this waiter has already settled.
    void Promise.resolve(promise).then(() => {}, () => {});

    if (abortSignal?.aborted) {
        throw clientAbortError();
    }
    if (!abortSignal) {
        return promise;
    }

    let onAbort;
    const aborted = new Promise((_, reject) => {
        onAbort = () => reject(clientAbortError());
        abortSignal.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([promise, aborted]);
    } finally {
        if (onAbort) {
            abortSignal.removeEventListener('abort', onAbort);
        }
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
    abortSignal,
    onStreamStart,
    onRegisterAbort
}) {
    const discovery = createFullExportDiscovery();
    const iterContext = {
        dbFetch,
        dbUrl,
        dbName,
        shouldContinue,
        getResponseErrorMessage,
        abortSignal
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

    async function* jsonArrayChunks(filterBucket, counter) {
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
                counter.records += 1;
            } else if (bucket !== filterBucket) {
                continue;
            } else {
                writtenCounts[bucket] += 1;
                counter.records += 1;
            }
            if (!first) {
                yield Buffer.from(',');
            }
            first = false;
            yield Buffer.from(JSON.stringify(doc));
        }
        yield Buffer.from(']\n');
    }

    async function* csvParentChunks(bucket, csvPath, docType, counter) {
        const headers = discoveryParentCsvHeaders(discovery, bucket);
        yield Buffer.from(`${serializeCsvHeaderLine(headers)}\n`);
        for await (const doc of iterateAllDocs(req, iterContext)) {
            if (documentExportBucket(doc) !== bucket) {
                continue;
            }
            const row = buildParentCsvRow(doc, docType, headers, warnings, csvPath);
            counter.records += 1;
            yield Buffer.from(serializeCsvDataRows(headers, [row]));
        }
    }

    async function* csvChildChunks(docType, filterBucket, fixedHeaders, extraSet, csvPath, countKey, rowKind, counter) {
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
                counter.records += 1;
                const aligned = alignChildRow(row, headers, fixedHeaders, warnings, csvPath);
                yield Buffer.from(serializeCsvDataRows(headers, [aligned]));
            }
        }
    }

    async function writeCountedEntry(metadataPath, generatorFactory) {
        const counter = { records: 0 };
        const entry = await writeZipGeneratorEntry(
            zipfile,
            metadataPath,
            () => generatorFactory(counter),
            shouldContinue,
            abortSignal
        );
        entry.records = counter.records;
        fileEntries.push(entry);
        return entry;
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
            await writeCountedEntry(path, (counter) => jsonArrayChunks(bucket, counter));
        }

        if (discovery.hasOther) {
            await ensureContinue();
            await writeCountedEntry(
                'json/other.json',
                (counter) => jsonArrayChunks('other', counter)
            );

            await ensureContinue();
            await writeCountedEntry(
                'csv/other.csv',
                (counter) => csvParentChunks('other', 'csv/other.csv', 'Other', counter)
            );
        }

        for (const [path, bucket, docType] of [
            ['csv/veterans.csv', 'veterans', 'Veteran'],
            ['csv/guardians.csv', 'guardians', 'Guardian'],
            ['csv/flights.csv', 'flights', 'Flight']
        ]) {
            await ensureContinue();
            await writeCountedEntry(path, (counter) => csvParentChunks(bucket, path, docType, counter));
        }

        await ensureContinue();
        await writeCountedEntry(
            'csv/veteran_history.csv',
            (counter) => csvChildChunks(
                'Veteran',
                'veterans',
                ['parent_id', 'history_source', 'entry_index'],
                discovery.veteranHistoryExtras,
                'csv/veteran_history.csv',
                'veteranHistoryRows',
                'history',
                counter
            )
        );

        await ensureContinue();
        await writeCountedEntry(
            'csv/guardian_history.csv',
            (counter) => csvChildChunks(
                'Guardian',
                'guardians',
                ['parent_id', 'history_source', 'entry_index'],
                discovery.guardianHistoryExtras,
                'csv/guardian_history.csv',
                'guardianHistoryRows',
                'history',
                counter
            )
        );

        await ensureContinue();
        await writeCountedEntry(
            'csv/guardian_pairings.csv',
            (counter) => csvChildChunks(
                'Guardian',
                'guardians',
                ['guardian_id', 'pairing_index'],
                discovery.guardianPairingExtras,
                'csv/guardian_pairings.csv',
                'guardianPairingRows',
                'pairings',
                counter
            )
        );

        fileEntries.push(await writeZipStringEntry(zipfile, 'README.txt', buildFullExportReadme(), abortSignal));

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
        await writeZipStringEntry(zipfile, 'manifest.json', manifestBody, abortSignal);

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
