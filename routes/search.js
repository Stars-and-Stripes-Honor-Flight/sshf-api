import { SearchRequest } from '../models/search_request.js';
import { SearchResults } from '../models/search_results.js';
import {
    pageFromArray,
    splitLimitPlusOne
} from '../models/paged_response.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

const SEARCH_ERROR = 'Failed to search';
const COUNT_ERROR = 'Failed to count search results';

const PHONE_TYPE_RANK = { day: 0, evening: 1, mobile: 2 };

function databaseBase() {
    return `${dbUrl}/${dbName}`;
}

function viewUrl(viewName, pairs) {
    const params = new URLSearchParams();
    for (const [key, value] of pairs) {
        if (value !== null && value !== undefined) {
            params.append(key, value);
        }
    }
    return `${databaseBase()}/_design/basic/_view/${viewName}?${params.toString()}`;
}

async function fetchView(req, url) {
    const response = await dbFetch(req, url, {
        headers: {
            'Content-Type': 'application/json'
        }
    });
    const data = await response.json();
    return { response, data };
}

function totalFromGroupedCount(data) {
    const rows = data?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
        return 0;
    }
    return rows[0].value ?? 0;
}

function comparePhoneRows(left, right) {
    const leftName = left.value?.name ?? '';
    const rightName = right.value?.name ?? '';
    if (leftName < rightName) {
        return -1;
    }
    if (leftName > rightName) {
        return 1;
    }
    const leftId = left.id ?? '';
    const rightId = right.id ?? '';
    if (leftId < rightId) {
        return -1;
    }
    if (leftId > rightId) {
        return 1;
    }
    return 0;
}

function winningPhoneRow(rows) {
    return rows.slice().sort((left, right) => {
        const leftRank = PHONE_TYPE_RANK[left.value?.matched_phone_type] ?? 9;
        const rightRank = PHONE_TYPE_RANK[right.value?.matched_phone_type] ?? 9;
        return leftRank - rightRank;
    })[0];
}

function mergePhoneRows(readsRows) {
    const grouped = new Map();
    for (const rows of readsRows) {
        for (const row of rows) {
            const list = grouped.get(row.id) || [];
            list.push(row);
            grouped.set(row.id, list);
        }
    }
    return [...grouped.values()].map(winningPhoneRow).sort(comparePhoneRows);
}

async function searchByName(req, plan) {
    const listPairs = [
        ['reduce', 'false'],
        ['descending', 'false'],
        ['startkey', JSON.stringify(plan.listStart)],
        ['endkey', JSON.stringify(plan.listEnd)],
        ['limit', plan.couchLimit]
    ];
    if (plan.offset > 0) {
        listPairs.push(['skip', plan.offset]);
    }
    const listUrl = viewUrl(plan.listView, listPairs);
    const { response: listResponse, data: listData } = await fetchView(req, listUrl);
    if (!listResponse.ok) {
        throw new Error(stableDatabaseError(SEARCH_ERROR, listData, listResponse.status));
    }

    const count = plan.counts[0];
    const countUrl = viewUrl(plan.countView, [
        ['reduce', 'true'],
        ['group_level', plan.countGroupLevel],
        ['startkey', JSON.stringify(count.start)],
        ['endkey', JSON.stringify(count.end)]
    ]);
    const { response: countResponse, data: countData } = await fetchView(req, countUrl);
    if (!countResponse.ok) {
        throw new Error(COUNT_ERROR);
    }

    const split = splitLimitPlusOne(listData.rows || [], plan.limit);
    return {
        total_rows: totalFromGroupedCount(countData),
        offset: plan.offset,
        has_more: split.has_more,
        rows: split.rows
    };
}

async function searchByPhone(req, plan) {
    const readsRows = [];
    for (const read of plan.reads) {
        let url;
        if (read.mode === 'prefix') {
            url = viewUrl(plan.view, [
                ['startkey', JSON.stringify(read.start)],
                ['endkey', JSON.stringify(read.end)],
                ['limit', plan.fetchLimit]
            ]);
        } else {
            url = viewUrl(plan.view, [
                ['key', JSON.stringify(read.key)],
                ['limit', plan.fetchLimit]
            ]);
        }
        const { response, data } = await fetchView(req, url);
        if (!response.ok) {
            throw new Error(stableDatabaseError(SEARCH_ERROR, data, response.status));
        }
        const rows = data.rows || [];
        if (rows.length >= plan.fetchLimit) {
            console.warn(
                `GET /search read ${plan.fetchLimit} rows from ${plan.view}; results may be truncated`
            );
        }
        readsRows.push(rows);
    }

    const merged = mergePhoneRows(readsRows);
    const paged = pageFromArray(merged, plan.offset, plan.limit);
    return {
        total_rows: paged.total_rows,
        offset: paged.offset,
        has_more: paged.has_more,
        rows: paged.rows
    };
}

/**
 * @swagger
 * /search:
 *   get:
 *     summary: Search for veterans and guardians
 *     description: |
 *       Searches for veterans and guardians based on provided criteria.
 *       Name searches use a case-insensitive last-name prefix on type-aware
 *       CouchDB views with exact totals and offset paging. Phone searches
 *       query scoped phone indexes (up to 1000 rows per view read), merge
 *       matches in the API, and page in memory. If status is not All, any
 *       flight filter is ignored.
 *     tags: [Search]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 25
 *         description: Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 10000
 *           default: 0
 *         description: Number of matching rows to skip before returning results (0-10000).
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: ['Veteran', 'Guardian']
 *         description: Optional person type filter. Omit to search both veterans and guardians.
 *       - in: query
 *         name: lastname
 *         schema:
 *           type: string
 *         description: Last name prefix that starts with this term. Apostrophes, periods, and whitespace are removed and matching is case-insensitive. Hyphens are kept. Ignored when phone_num is provided.
 *       - in: query
 *         name: phone_num
 *         schema:
 *           type: string
 *         description: Phone number search term. Non-digits are ignored; requires at least 3 numeric digits.
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: ['All', 'Active', 'Flown', 'Deceased', 'Removed', 'Future-Spring', 'Future-Fall', 'Future-PostRestriction']
 *           default: 'Active'
 *         description: Status filter for the search
 *       - in: query
 *         name: flight
 *         schema:
 *           type: string
 *           default: 'All'
 *         description: Flight ID filter for the search (ignored if status is not All)
 *     responses:
 *       200:
 *         description: Search completed successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SearchResults'
 *             example:
 *               total_rows: 2
 *               offset: 0
 *               has_more: false
 *               rows:
 *                 - id: "doc1"
 *                   key: ["Active", "*", "smith"]
 *                   value:
 *                     type: "Veteran"
 *                     name: "John Smith"
 *                     phone: "312-555-1234"
 *                     city: "Chicago"
 *                     appdate: "2024-01-15"
 *                     flight: "F23"
 *                     status: "Active"
 *                     pairing: "Jane Doe"
 *                     pairingId: "guard1"
 *       400:
 *         description: Validation error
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

export async function getSearch(req, res, next) {
    try {
        const searchRequest = new SearchRequest(req.query);
        const plan = searchRequest.plan();
        const dbResult = plan.path === 'phone'
            ? await searchByPhone(req, plan)
            : await searchByName(req, plan);
        const searchResults = new SearchResults(dbResult);
        res.json(searchResults.toJSON());
    } catch (error) {
        if (error.message && error.message.includes('Validation failed')) {
            return res.status(400).json({ error: error.message });
        }
        if (error.message === COUNT_ERROR) {
            return res.status(500).json({ error: COUNT_ERROR });
        }
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        if (error.message && (error.message === SEARCH_ERROR || error.message.startsWith(SEARCH_ERROR))) {
            return res.status(500).json({ error: SEARCH_ERROR });
        }
        console.error('Error searching:', error);
        res.status(500).json({ error: error.message });
    }
}