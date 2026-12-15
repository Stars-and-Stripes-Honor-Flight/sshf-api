import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { readExactView, readViewRange, VIEW_PAGE_SIZE } from '../utils/exact_view.js';
import { UNASSIGNED_FLIGHT_NAME } from '../models/flight.js';
import {
    formatFlightCsv,
    formatCallCenterFollowupCsv,
    formatTourLeadCsv
} from '../models/export_csv.js';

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