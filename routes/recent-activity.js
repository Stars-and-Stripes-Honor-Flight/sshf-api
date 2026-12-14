import {
    RecentActivityRequest,
    ACTIVITY_FETCH_LIMIT
} from '../models/recent_activity_request.js';
import { RecentActivityEntry } from '../models/recent_activity_entry.js';
import { lastNamePrefixMatch, pageFromArray } from '../models/paged_response.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

const RETRIEVE_ERROR = 'Failed to retrieve recent activity';

function viewUrl(viewName, pairs) {
    const params = new URLSearchParams();
    for (const [key, value] of pairs) {
        if (value !== null && value !== undefined) {
            params.append(key, value);
        }
    }
    return `${dbUrl}/${dbName}/_design/basic/_view/${viewName}?${params.toString()}`;
}

function matchesFilters(viewRow, activityRequest, filters) {
    if (filters.lastnameKey) {
        if (!lastNamePrefixMatch(viewRow.value?.last, activityRequest.lastname)) {
            return false;
        }
    }
    if (filters.recby) {
        const haystack = String(viewRow.value?.recby ?? '').toLowerCase();
        if (!haystack.includes(filters.recby)) {
            return false;
        }
    }
    return true;
}

/**
 * @swagger
 * /recent-activity:
 *   get:
 *     summary: Retrieve recent activity entries
 *     description: |
 *       Retrieves paginated recent activity entries from the database.
 *       Shows various categories of recent changes from most recent to oldest.
 *       The type parameter determines which category of changes to retrieve.
 *       Without lastname, recby, from, or to filters the handler pages directly
 *       in the CouchDB view. With any filter it reads up to 10,000 matching keys,
 *       applies last-name prefix and recorded-by contains filters in the API, then
 *       pages in memory.
 *     tags: [Recent Activity]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: query
 *         name: type
 *         required: true
 *         schema:
 *           type: string
 *           enum: ['modified', 'added', 'call', 'flight', 'pairing']
 *         description: |
 *           Type of recent activity to retrieve:
 *           - modified: Recently modified records
 *           - added: Recently added records
 *           - call: Recent call changes
 *           - flight: Recent flight changes
 *           - pairing: Recent pairing changes
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 10000
 *           default: 0
 *         description: Zero-based offset for pagination (number of records to skip). Values above 10000 are clamped to 10000. Non-numeric or negative values default to 0.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 101
 *           default: 20
 *         description: Maximum number of results to return. Values above 101 are clamped to 101. Non-numeric or values below 1 use the default.
 *       - in: query
 *         name: lastname
 *         schema:
 *           type: string
 *         description: |
 *           Case-insensitive last-name starts-with filter. Apostrophes ('), periods (.),
 *           and spaces in both the filter and stored names are ignored for matching.
 *       - in: query
 *         name: recby
 *         schema:
 *           type: string
 *         description: |
 *           Case-insensitive contains filter on the recorded-by name from the history entry.
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *         description: |
 *           Inclusive lower UTC bound on activity recdate. Accepts YYYY-MM-DD (whole UTC day)
 *           or a UTC timestamp YYYY-MM-DDThh:mm:ss[.sss]Z.
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *         description: |
 *           Inclusive upper UTC bound on activity recdate. Accepts YYYY-MM-DD (whole UTC day)
 *           or a UTC timestamp YYYY-MM-DDThh:mm:ss[.sss]Z.
 *     responses:
 *       200:
 *         description: Recent activity entries retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RecentActivityList'
 *             example:
 *               rows:
 *                 - id: "doc-sampleton-01"
 *                   type: "Veteran"
 *                   name: "Rae Sampleton"
 *                   city: "Faketown, WI"
 *                   appdate: "2024-03-15"
 *                   recdate: "2026-06-02T10:00:00Z"
 *                   recby: "Quinn Editor"
 *                   change: "changed flight from: Alpha1 to: Bravo1"
 *               total_rows: 42
 *               offset: 0
 *               has_more: true
 *       400:
 *         description: Invalid or missing type parameter, invalid from or to bounds, or from later than to
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *             example:
 *               error: "type parameter is required"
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
export async function getRecentActivity(req, res) {
    try {
        const activityRequest = new RecentActivityRequest(req.query);

        const validation = activityRequest.validate();
        if (!validation.valid) {
            return res.status(400).json({ error: validation.error });
        }

        const plan = activityRequest.plan();
        const queryParams = activityRequest.toQueryParams();
        const url = `${dbUrl}/${dbName}/_design/basic/_view/${plan.view}?${queryParams}`;

        const response = await dbFetch(req, url, {
            headers: {
                'Content-Type': 'application/json'
            }
        });

        const data = await response.json();
        if (!response.ok) {
            throw new Error(stableDatabaseError(RETRIEVE_ERROR, data, response.status));
        }

        if (plan.path === 'A') {
            const rows = (data.rows || []).map((row) => RecentActivityEntry.fromRow(row).toJSON());
            const total_rows = data.total_rows ?? rows.length;
            const has_more = plan.offset + rows.length < total_rows;
            return res.json({
                rows,
                total_rows,
                offset: plan.offset,
                has_more
            });
        }

        const sourceRows = data.rows || [];
        if (sourceRows.length >= ACTIVITY_FETCH_LIMIT) {
            console.warn(
                `GET /recent-activity read ${ACTIVITY_FETCH_LIMIT} rows from ${plan.view}; results may be truncated`
            );
        }

        const filtered = sourceRows.filter((row) => matchesFilters(row, activityRequest, plan.filters));
        const paged = pageFromArray(filtered, plan.offset, plan.limit);
        const rows = paged.rows.map((row) => RecentActivityEntry.fromRow(row).toJSON());

        return res.json({
            rows,
            total_rows: paged.total_rows,
            offset: paged.offset,
            has_more: paged.has_more
        });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error retrieving recent activity:', error);
        const message = error.message === RETRIEVE_ERROR || error.message?.startsWith(RETRIEVE_ERROR)
            ? RETRIEVE_ERROR
            : error.message;
        res.status(500).json({ error: message });
    }
}