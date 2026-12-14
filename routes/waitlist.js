import { Veteran } from '../models/veteran.js';
import { Guardian } from '../models/guardian.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { pageFromArray, lastNamePrefixMatch } from '../models/paged_response.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

const VIEW_SAFETY_LIMIT = 10000;

function databaseBase() {
    return `${dbUrl}/${dbName}`;
}

function rowMatchesFilters(value, request) {
    if (!lastNamePrefixMatch(value?.last || '', request.lastnameKey)) {
        return false;
    }
    if (request.status && value?.status !== request.status) {
        return false;
    }
    if (request.type === 'veterans') {
        if (request.group && value?.group !== request.group) {
            return false;
        }
        if (request.vet_type) {
            if (request.vet_type === 'WWII') {
                if (value?.vet_type !== 'WWII' && value?.vet_type !== '') {
                    return false;
                }
            } else if (value?.vet_type !== request.vet_type) {
                return false;
            }
        }
    }
    return true;
}

async function fetchViewRows(req, viewName) {
    const url = `${databaseBase()}/_design/basic/_view/${viewName}?limit=${VIEW_SAFETY_LIMIT}`;
    const response = await dbFetch(req, url, {
        headers: {
            'Content-Type': 'application/json'
        }
    });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(stableDatabaseError('Failed to retrieve waitlist', data, response.status));
    }
    if (Array.isArray(data.rows) && data.rows.length >= VIEW_SAFETY_LIMIT) {
        console.warn(
            `GET /waitlist read ${VIEW_SAFETY_LIMIT} rows from ${viewName}; results may be truncated`
        );
    }
    return data.rows || [];
}

async function fetchPageDocs(req, keys) {
    const response = await dbFetch(req, `${databaseBase()}/_all_docs?include_docs=true`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ keys })
    });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(stableDatabaseError('Failed to retrieve waitlist', data, response.status));
    }
    const byId = new Map();
    for (const row of data?.rows || []) {
        if (row?.doc && row.doc._id) {
            byId.set(row.doc._id, row.doc);
        }
    }
    return byId;
}

/**
 * @swagger
 * /waitlist:
 *   get:
 *     summary: Retrieve waitlist entries for veterans or guardians
 *     description: |
 *       Returns a paged envelope of waitlist entries in global waitlist order.
 *       The handler reads the full waitlist view (up to 10000 keys, without
 *       include_docs), assigns each row a global position (index + 1 in view
 *       key order), applies optional filters in the API layer, pages the
 *       filtered list, then loads full documents for the current page with
 *       POST /_all_docs?include_docs=true.
 *
 *       Veteran waitlist order is WWII, then Korea, then Vietnam, then all
 *       other conflicts by application date as defined by the database views.
 *       The guardian waitlist shows unpaired guardians in waitlist order as
 *       defined by the database views.
 *
 *       Last-name filter matches a case- and punctuation-insensitive prefix
 *       (apostrophes, periods, and spaces are ignored; hyphens are not).
 *       vet_type is an exact match; WWII also matches veterans with a blank
 *       vet_type. group is an exact, case-sensitive match. status must be one
 *       of the waitlist flight statuses when provided.
 *
 *       vet_type and group filters are not supported when type is guardians.
 *     tags: [Waitlist]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: query
 *         name: type
 *         required: true
 *         schema:
 *           type: string
 *           enum: ['veterans', 'guardians']
 *         description: Type of waitlist to retrieve
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 10000
 *           default: 0
 *         description: Zero-based offset into the filtered waitlist. Values above 10000 are clamped to 10000. Non-numeric or negative values default to 0.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *         description: Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.
 *       - in: query
 *         name: lastname
 *         schema:
 *           type: string
 *         description: Optional last-name prefix filter (case- and punctuation-insensitive; hyphens are significant)
 *       - in: query
 *         name: vet_type
 *         schema:
 *           type: string
 *         description: Optional veteran conflict filter (exact match). WWII also matches records with a blank or missing vet_type. Not valid when type is guardians.
 *       - in: query
 *         name: group
 *         schema:
 *           type: string
 *         description: Optional veteran flight group filter (exact, case-sensitive). Not valid when type is guardians.
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: ['Active', 'Future-Fall', 'Future-Spring', 'Future-PostRestriction']
 *         description: Optional waitlist flight status filter
 *     responses:
 *       200:
 *         description: Waitlist page retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/WaitlistResults'
 *       400:
 *         description: Invalid or missing type parameter, unsupported guardian filters, or invalid status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *             examples:
 *               missingType:
 *                 value:
 *                   error: "type parameter is required"
 *               guardianVetType:
 *                 summary: vet_type is not supported for guardians
 *                 value:
 *                   error: "The vet_type filter is not supported for guardians waitlist requests"
 *               invalidStatus:
 *                 summary: status must be a waitlist flight status
 *                 value:
 *                   error: "status must be one of Active, Future-Fall, Future-Spring, Future-PostRestriction"
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       500:
 *         description: Server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       503:
 *         description: Database session error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 */
export async function getWaitlist(req, res) {
    try {
        const waitlistRequest = new WaitlistRequest(req.query);

        // Validate the request
        const validation = waitlistRequest.validate();
        if (!validation.valid) {
            return res.status(400).json({ error: validation.error });
        }

        const viewName = waitlistRequest.getViewName();
        const viewRows = await fetchViewRows(req, viewName);

        const matched = [];
        for (let index = 0; index < viewRows.length; index += 1) {
            const row = viewRows[index];
            if (rowMatchesFilters(row.value, waitlistRequest)) {
                matched.push({
                    id: row.id,
                    position: index + 1
                });
            }
        }

        const paged = pageFromArray(matched, waitlistRequest.offset, waitlistRequest.limit);
        const keys = paged.rows.map((entry) => entry.id);
        const docsById = keys.length > 0 ? await fetchPageDocs(req, keys) : new Map();

        const Model = waitlistRequest.type === 'veterans' ? Veteran : Guardian;
        const rows = [];
        for (const entry of paged.rows) {
            const doc = docsById.get(entry.id);
            if (!doc) {
                continue;
            }
            rows.push({
                ...Model.fromJSON(doc).toJSON(),
                position: entry.position
            });
        }

        res.json({
            rows,
            total_rows: matched.length,
            offset: paged.offset,
            has_more: paged.has_more
        });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error retrieving waitlist:', error);
        res.status(500).json({ error: error.message });
    }
}