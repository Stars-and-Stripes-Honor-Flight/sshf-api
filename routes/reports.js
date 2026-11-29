import { Flight } from '../models/flight.js';
import { buildFlightPacket } from '../reports/flight_packet.js';
import {
    REPORT_DEFINITIONS,
    canRunReport,
    getReport,
    visibleReports
} from '../reports/registry.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { buildCouchDocumentUrlOrRespond } from '../utils/document_id.js';

const VIEW_PAGE_SIZE = 500;

function databaseBase() {
    return `${process.env.DB_URL}/${process.env.DB_NAME}`;
}

function reportDefinitions(req) {
    return Array.isArray(req.reportDefinitions) && req.reportDefinitions.length > 0
        ? req.reportDefinitions
        : REPORT_DEFINITIONS;
}

async function readFlightPairings(req, flightName) {
    const rows = [];
    let startkey = [flightName];
    let startkeyDocId = null;
    const endkey = JSON.stringify([flightName, {}]);

    for (;;) {
        const params = new URLSearchParams();
        params.set('startkey', JSON.stringify(startkey));
        params.set('endkey', endkey);
        params.set('include_docs', 'true');
        params.set('limit', String(VIEW_PAGE_SIZE));
        if (startkeyDocId !== null) {
            params.set('startkey_docid', startkeyDocId);
            params.set('skip', '1');
        }

        const response = await dbFetch(
            req,
            `${databaseBase()}/_design/basic/_view/flight_pairings?${params.toString()}`
        );
        if (!response.ok) {
            let data = {};
            try {
                data = await response.json();
            } catch {
                data = {};
            }
            throw new Error(stableDatabaseError('Failed to read flight pairings', data, response.status));
        }

        const data = await response.json();
        const page = Array.isArray(data?.rows) ? data.rows : [];
        rows.push(...page);
        if (page.length < VIEW_PAGE_SIZE) {
            return rows;
        }
        const last = page[page.length - 1];
        startkey = last.key;
        startkeyDocId = last.id;
    }
}

/**
 * @swagger
 * /reports:
 *   get:
 *     summary: List reports available to the caller
 *     tags: [Reports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:read
 *     responses:
 *       200:
 *         description: Report catalog
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReportCatalog'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 */
export async function listReports(req, res) {
    const definitions = reportDefinitions(req);
    const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
    res.json({ reports: visibleReports(permissions, definitions) });
}

/**
 * @swagger
 * /reports/{id}:
 *   get:
 *     summary: Run a registered report
 *     description: |
 *       Runs one report by id. For flight-packet, pass flightId as the flight
 *       document _id (the same id as GET /flights/{id}), not the flight name.
 *     tags: [Reports]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: exports:read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Report id
 *       - in: query
 *         name: flightId
 *         required: true
 *         schema:
 *           type: string
 *         description: Flight document id for flight-packet
 *     responses:
 *       200:
 *         description: Report result
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReportResult'
 *       400:
 *         description: Invalid report parameters or document id
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Report or flight not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: Database session error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
export async function runReport(req, res) {
    const definitions = reportDefinitions(req);
    const report = getReport(req.params.id, definitions);
    if (!report) {
        return res.status(404).json({ error: 'Report not found' });
    }

    const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
    if (!canRunReport(permissions, report)) {
        return res.status(403).json({
            message: `Forbidden: requires permission ${report.permission}`,
            requiredPermission: report.permission
        });
    }

    if (report.id === 'flight-packet') {
        const flightId = req.query.flightId;
        if (typeof flightId !== 'string' || flightId.trim() === '') {
            return res.status(400).json({ error: 'flightId must be a non-empty string' });
        }

        const url = buildCouchDocumentUrlOrRespond(res, databaseBase(), flightId.trim());
        if (url === null) {
            return;
        }

        try {
            const flightResponse = await dbFetch(req, url);
            const flightData = await flightResponse.json();
            if (!flightResponse.ok) {
                if (flightResponse.status === 404) {
                    return res.status(404).json({ error: 'Flight not found' });
                }
                throw new Error(stableDatabaseError('Failed to get flight', flightData, flightResponse.status));
            }
            if (flightData.type !== 'Flight') {
                return res.status(400).json({ error: 'Document is not a flight record' });
            }

            const rows = await readFlightPairings(req, flightData.name);
            const body = buildFlightPacket(
                { ...flightData, _id: flightId.trim() },
                rows
            );
            return res.json(body);
        } catch (error) {
            if (error instanceof DatabaseSessionError) {
                console.error('Database session error:', error.message);
                return res.status(503).json({ error: error.message });
            }
            console.error('Error running report:', error);
            return res.status(500).json({ error: error.message });
        }
    }

    return res.status(404).json({ error: 'Report not found' });
}