import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearSessionCache, dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { readExactView, readViewRange, VIEW_PAGE_SIZE } from '../utils/exact_view.js';
import { UNASSIGNED_FLIGHT_NAME } from '../models/flight.js';
import {
    formatFlightCsv,
    formatCallCenterFollowupCsv,
    formatTourLeadCsv
} from '../models/export_csv.js';
import { FullExportLoadError, streamFullExportZip } from '../utils/stream_full_export.js';
import {
    finishFullDataExportAudit,
    startFullDataExportAudit
} from '../utils/export_audit.js';

const exportPackage = JSON.parse(readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'),
    'utf8'
));
const EXPORTER_VERSION = typeof exportPackage.version === 'string' ? exportPackage.version : '2.3.0';

const FULL_EXPORT_IN_PROGRESS_ERROR = 'A full data export is already in progress. Please try again shortly.';
const SINGLE_FLIGHT_RETRY_AFTER_SECONDS = 60;

let fullExportLockToken = 0;
let nextFullExportLockToken = 1;
const fullExportIdleWaiters = [];

function acquireFullExportLock() {
    if (fullExportLockToken !== 0) {
        return 0;
    }
    const token = nextFullExportLockToken;
    nextFullExportLockToken += 1;
    fullExportLockToken = token;
    return token;
}

function releaseFullExportLock(token) {
    if (token === 0 || fullExportLockToken !== token) {
        return;
    }
    fullExportLockToken = 0;
    const waiters = fullExportIdleWaiters.splice(0, fullExportIdleWaiters.length);
    for (const resolve of waiters) {
        resolve();
    }
}

/**
 * Resolves when no full export currently holds the single-flight lock.
 * Tests use this to wait for abort or error teardown without timers.
 * @returns {Promise<void>}
 */
export function waitUntilFullExportIdle() {
    if (fullExportLockToken === 0) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        fullExportIdleWaiters.push(resolve);
    });
}

function destroyStreamingResponse(res) {
    if (res.headersSent && !res.destroyed) {
        res.destroy();
    }
}

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

const FLIGHT_FILTER_RANGES = {
    All: { typeStart: 'a', typeEnd: 'Z' },
    Veterans: { typeStart: 'Veteran', typeEnd: 'Veteran' },
    Guardians: { typeStart: 'Guardian', typeEnd: 'Guardian' }
};

function getFlightName(query) {
    const flightName = query.flightName;
    if (typeof flightName !== 'string') {
        return '';
    }
    return flightName.trim();
}

async function getResponseErrorMessage(response, fallbackMessage) {
    try {
        const data = await response.json();
        return stableDatabaseError(fallbackMessage, data, response.status);
    } catch (error) {
        return fallbackMessage;
    }
}

function sendCsv(res, fileName, csv) {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csv);
}

function sendExportError(res, fileName, error) {
    if (error instanceof DatabaseSessionError) {
        console.error('Database session error:', error.message);
        return res.status(503).json({ error: error.message });
    }

    console.error(`Error retrieving ${fileName} export:`, error);
    return res.status(500).json({ error: error.message });
}

/**
 * Return the stored name of the flight whose name equals flightName exactly,
 * or null when no flight has that name. Reads the flights view (one small row
 * per flight, no documents) in pages.
 */
async function findFlightName(req, flightName, fallbackErrorMessage) {
    if (flightName === UNASSIGNED_FLIGHT_NAME) {
        return null;
    }

    let startkey = null;
    let startkeyDocId = null;

    for (;;) {
        const params = new URLSearchParams();
        params.set('limit', String(VIEW_PAGE_SIZE));
        if (startkey !== null) {
            params.set('startkey', JSON.stringify(startkey));
            params.set('startkey_docid', startkeyDocId);
            params.set('skip', '1');
        }

        const response = await dbFetch(req, `${dbUrl}/${dbName}/_design/basic/_view/flights?${params.toString()}`);
        if (!response.ok) {
            const message = await getResponseErrorMessage(response, fallbackErrorMessage);
            throw new Error(message);
        }

        const data = await response.json();
        const page = Array.isArray(data?.rows) ? data.rows : [];
        const match = page.find((row) => Array.isArray(row?.key) && row.key[1] === flightName);
        if (match) {
            return match.key[1];
        }
        if (page.length < VIEW_PAGE_SIZE) {
            return null;
        }
        const last = page[page.length - 1];
        startkey = last.key;
        startkeyDocId = last.id;
    }
}

/**
 * Export the rows of a [flight name, type] view for one existing flight. The
 * flight is resolved before any person document is read, and only rows whose
 * first key element is that stored name are read, in pages of VIEW_PAGE_SIZE.
 */
async function flightViewCsvExport(req, res, options) {
    const {
        viewName,
        flightName,
        typeStart,
        typeEnd,
        fileName,
        fallbackErrorMessage,
        formatRows
    } = options;

    try {
        const storedName = await findFlightName(req, flightName, fallbackErrorMessage);
        if (storedName === null) {
            return res.status(404).json({ error: 'Flight not found' });
        }

        const rows = await readViewRange(
            req,
            viewName,
            [storedName, typeStart],
            [storedName, typeEnd],
            { errorMessage: fallbackErrorMessage, exactFirstKey: true }
        );
        sendCsv(res, fileName, formatRows(rows));
    } catch (error) {
        return sendExportError(res, fileName, error);
    }
}

/**
 * @swagger
 * /exports/flight:
 *   get:
 *     summary: Export flight roster data as CSV
 *     description: |
 *       Returns a flight roster CSV for the selected flight and optional role filter.
 *       flightName must equal the name of an existing flight exactly (after
 *       trimming); prefixes and `None` (people not on a flight) are not matched.
 *       Only people on that flight are read, in pages of 500 rows.
 *       The response is served as a downloadable CSV attachment. Text cells escape
 *       embedded double quotes (RFC 4180) and prefix leading spreadsheet formula
 *       characters (`=`, `+`, `-`, `@`) with a single quote.
 *     tags: [Exports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:read
 *     parameters:
 *       - in: query
 *         name: flightName
 *         required: false
 *         schema:
 *           type: string
 *         description: Exact name of an existing flight to export.
 *       - in: query
 *         name: filter
 *         required: false
 *         schema:
 *           type: string
 *           enum: [All, Veterans, Guardians]
 *           default: All
 *         description: Optional role-based filter for the flight export.
 *     responses:
 *       200:
 *         description: CSV export generated successfully
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Missing or invalid query parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: No flight has the given name
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Failed to retrieve export data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Database session could not be established
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
export async function exportFlightCsv(req, res) {
    const flightName = getFlightName(req.query);
    if (!flightName) {
        return res.status(400).json({ error: 'flightName parameter is required' });
    }

    const filter = req.query.filter || 'All';
    if (!Object.prototype.hasOwnProperty.call(FLIGHT_FILTER_RANGES, filter)) {
        return res.status(400).json({ error: 'filter must be one of: All, Veterans, Guardians' });
    }

    const range = FLIGHT_FILTER_RANGES[filter];
    return flightViewCsvExport(req, res, {
        viewName: 'active_by_flight',
        flightName,
        typeStart: range.typeStart,
        typeEnd: range.typeEnd,
        fileName: 'FlightInfo.csv',
        fallbackErrorMessage: 'Failed to retrieve flight export',
        formatRows: formatFlightCsv
    });
}

/**
 * @swagger
 * /exports/callcenterfollowup:
 *   get:
 *     summary: Export call center follow-up list as CSV
 *     description: |
 *       Returns a call center follow-up CSV for the selected flight. flightName
 *       must equal the name of an existing flight exactly (after trimming);
 *       prefixes and `None` (people not on a flight) are not matched. Only
 *       people on that flight are read, in pages of 500 rows. Text cells
 *       escape embedded double quotes (RFC 4180) and prefix leading spreadsheet
 *       formula characters (`=`, `+`, `-`, `@`) with a single quote.
 *     tags: [Exports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:read
 *     parameters:
 *       - in: query
 *         name: flightName
 *         required: false
 *         schema:
 *           type: string
 *         description: Exact name of an existing flight to export.
 *     responses:
 *       200:
 *         description: CSV export generated successfully
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Missing required query parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: No flight has the given name
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Failed to retrieve export data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Database session could not be established
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
export async function exportCallCenterFollowUpCsv(req, res) {
    const flightName = getFlightName(req.query);
    if (!flightName) {
        return res.status(400).json({ error: 'flightName parameter is required' });
    }

    return flightViewCsvExport(req, res, {
        viewName: 'active_by_flight',
        flightName,
        typeStart: 'a',
        typeEnd: 'Z',
        fileName: 'CallCenterFollowUp.csv',
        fallbackErrorMessage: 'Failed to retrieve call center follow-up export',
        formatRows: formatCallCenterFollowupCsv
    });
}

/**
 * @swagger
 * /exports/tourlead:
 *   get:
 *     summary: Export tour lead data as CSV
 *     description: |
 *       Returns a tour lead CSV for the selected flight. flightName must equal
 *       the name of an existing flight exactly (after trimming); prefixes and
 *       `None` (people not on a flight) are not matched. Only people on that
 *       flight are read, in pages of 500 rows.
 *       Text cells escape embedded double quotes (RFC 4180) and prefix leading
 *       spreadsheet formula characters (`=`, `+`, `-`, `@`) with a single quote.
 *     tags: [Exports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:read
 *     parameters:
 *       - in: query
 *         name: flightName
 *         required: false
 *         schema:
 *           type: string
 *         description: Exact name of an existing flight to export.
 *     responses:
 *       200:
 *         description: CSV export generated successfully
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Missing required query parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: No flight has the given name
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Failed to retrieve export data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Database session could not be established
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
function parseFullExportBody(body) {
    if (body === undefined || body === null) {
        return { ok: true, reason: '' };
    }
    if (typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Request body must be a JSON object' };
    }
    if (body.reason === undefined) {
        return { ok: true, reason: '' };
    }
    if (typeof body.reason !== 'string') {
        return { ok: false, error: 'reason must be a string' };
    }
    const reason = body.reason.trim();
    if (reason.length > 500) {
        return { ok: false, error: 'reason must be at most 500 characters' };
    }
    return { ok: true, reason };
}

function fullExportActor(req) {
    const email = typeof req.user?.email === 'string' ? req.user.email : '';
    const firstName = typeof req.user?.firstName === 'string' ? req.user.firstName.trim() : '';
    const lastName = typeof req.user?.lastName === 'string' ? req.user.lastName.trim() : '';
    const name = [firstName, lastName].filter(Boolean).join(' ');
    return { email, name };
}

function fullExportZipFileName(date = new Date()) {
    const stamp = date.toISOString().replace(/:/g, '-').replace(/\.\d{3}Z$/, 'Z');
    return `sshf-data-export-${stamp}.zip`;
}

/**
 * @swagger
 * /exports/full:
 *   post:
 *     summary: Export the full logistics database as a ZIP archive
 *     description: |
 *       Streams a ZIP containing JSON snapshots, flattened CSV tables, history and
 *       pairing child CSVs, manifest.json, and README.txt. Requires exports:admin
 *       (FULL role). Rate-limited per user. Only one export may run at a time per
 *       process. Optional request body may include a trimmed reason (max 500 chars).
 *     tags: [Exports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:admin
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *                 maxLength: 500
 *     responses:
 *       200:
 *         description: ZIP export generated successfully
 *         headers:
 *           Content-Disposition:
 *             description: attachment filename for the ZIP
 *             schema:
 *               type: string
 *           X-Export-Id:
 *             description: UUID for this export run
 *             schema:
 *               type: string
 *               format: uuid
 *           Cache-Control:
 *             description: no-store
 *             schema:
 *               type: string
 *         content:
 *           application/zip:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Invalid request body
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       429:
 *         description: Single-flight or rate limit
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/Error'
 *                 - $ref: '#/components/schemas/Message'
 *       500:
 *         description: Failed to build export
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Database session could not be established
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
export async function exportFullData(req, res) {
    const parsedBody = parseFullExportBody(req.body);
    if (!parsedBody.ok) {
        return res.status(400).json({ error: parsedBody.error });
    }

    const lockToken = acquireFullExportLock();
    if (lockToken === 0) {
        res.setHeader('Retry-After', String(SINGLE_FLIGHT_RETRY_AFTER_SECONDS));
        return res.status(429).json({ error: FULL_EXPORT_IN_PROGRESS_ERROR });
    }

    const startedAt = Date.now();
    const exportId = randomUUID();
    const actor = fullExportActor(req);
    const database = typeof dbName === 'string' ? dbName : '';
    const auditBase = { exportId, actor, reason: parsedBody.reason, database };
    const abortController = new AbortController();
    let clientAborted = false;

    let abortZipStream = () => {};
    const markClientAborted = () => {
        if (clientAborted) {
            return;
        }
        clientAborted = true;
        if (!abortController.signal.aborted) {
            abortController.abort();
        }
        abortZipStream();
        destroyStreamingResponse(res);
    };
    const onClientDisconnect = () => {
        if (!res.writableFinished) {
            markClientAborted();
        }
    };
    req.once('aborted', markClientAborted);
    res.once('close', onClientDisconnect);
    res.once('error', onClientDisconnect);
    const socket = req.socket ?? res.socket;
    if (socket) {
        socket.once('end', onClientDisconnect);
        socket.once('close', onClientDisconnect);
        socket.once('error', onClientDisconnect);
    }

    try {
        await startFullDataExportAudit(auditBase);

        const exportedAt = new Date().toISOString();
        const fileName = fullExportZipFileName(new Date(exportedAt));

        const { manifest, bytesSent } = await streamFullExportZip({
            req,
            res,
            dbFetch,
            dbUrl,
            dbName,
            abortSignal: abortController.signal,
            shouldContinue: () => {
                if (clientAborted || abortController.signal.aborted || req.aborted) {
                    markClientAborted();
                    return false;
                }
                const currentSocket = req.socket ?? res.socket;
                if ((currentSocket?.destroyed || res.destroyed) && !res.writableFinished) {
                    markClientAborted();
                    return false;
                }
                return true;
            },
            getResponseErrorMessage,
            exportId,
            exportedAt,
            exporterVersion: EXPORTER_VERSION,
            actor,
            reason: parsedBody.reason,
            database,
            onStreamStart: () => {
                res.setHeader('Content-Type', 'application/zip');
                res.setHeader('Cache-Control', 'no-store');
                res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
                res.setHeader('X-Export-Id', exportId);
            },
            onRegisterAbort: (abortZip) => {
                abortZipStream = abortZip;
            }
        });

        if (clientAborted) {
            destroyStreamingResponse(res);
            await finishFullDataExportAudit({
                event: 'full_data_export_aborted',
                ...auditBase,
                counts: manifest.counts,
                bytesSent,
                durationMs: Date.now() - startedAt
            });
            return;
        }

        await finishFullDataExportAudit({
            event: 'full_data_export_completed',
            ...auditBase,
            counts: manifest.counts,
            bytesSent,
            durationMs: Date.now() - startedAt
        });
    } catch (error) {
        const durationMs = Date.now() - startedAt;
        const errorMessage = error instanceof Error ? error.message : String(error);

        if (error?.code === 'CLIENT_ABORTED' || clientAborted) {
            destroyStreamingResponse(res);
            await finishFullDataExportAudit({
                event: 'full_data_export_aborted',
                ...auditBase,
                durationMs
            });
            return;
        }

        if (error instanceof DatabaseSessionError) {
            clearSessionCache();
            console.error('Database session error:', errorMessage);
            if (!res.headersSent) {
                await finishFullDataExportAudit({
                    event: 'full_data_export_failed',
                    ...auditBase,
                    error: errorMessage,
                    durationMs
                });
                res.status(503).json({ error: errorMessage });
            } else {
                destroyStreamingResponse(res);
                await finishFullDataExportAudit({
                    event: 'full_data_export_aborted',
                    ...auditBase,
                    error: errorMessage,
                    durationMs
                });
            }
            return;
        }

        if (error instanceof FullExportLoadError) {
            console.error('Error building full data export:', error);
            if (!res.headersSent) {
                await finishFullDataExportAudit({
                    event: 'full_data_export_failed',
                    ...auditBase,
                    error: errorMessage,
                    durationMs
                });
                res.status(500).json({ error: errorMessage });
            } else {
                destroyStreamingResponse(res);
                await finishFullDataExportAudit({
                    event: 'full_data_export_aborted',
                    ...auditBase,
                    error: errorMessage,
                    durationMs
                });
            }
            return;
        }

        console.error('Error building full data export:', error);
        if (!res.headersSent) {
            await finishFullDataExportAudit({
                event: 'full_data_export_failed',
                ...auditBase,
                error: errorMessage,
                durationMs
            });
            res.status(500).json({ error: errorMessage });
        } else {
            destroyStreamingResponse(res);
            await finishFullDataExportAudit({
                event: 'full_data_export_aborted',
                ...auditBase,
                error: errorMessage,
                durationMs
            });
        }
    } finally {
        releaseFullExportLock(lockToken);
    }
}

export async function exportTourLeadCsv(req, res) {
    const flightName = getFlightName(req.query);
    if (!flightName) {
        return res.status(400).json({ error: 'flightName parameter is required' });
    }

    const fileName = 'TourLead.csv';
    const fallbackErrorMessage = 'Failed to retrieve tour lead export';
    try {
        const storedName = await findFlightName(req, flightName, fallbackErrorMessage);
        if (storedName === null) {
            return res.status(404).json({ error: 'Flight not found' });
        }

        const rows = await readExactView(req, 'flight_pairings', storedName, {
            errorMessage: fallbackErrorMessage,
            exactFirstKey: true
        });
        sendCsv(res, fileName, formatTourLeadCsv(rows));
    } catch (error) {
        return sendExportError(res, fileName, error);
    }
}