import { buildSearchCatalog } from '../models/search_catalog.js';
import { StructuredSearchRequest } from '../models/structured_search_request.js';
import { shapeStructuredSearchRow } from '../models/structured_search_result.js';
import { isAiInterpretEnabled } from './search-ai.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

function resolveBookmark(rows, limit, couchBookmark) {
    if (rows.length !== limit || !couchBookmark || couchBookmark === 'nil') {
        return null;
    }
    return couchBookmark;
}

/**
 * @swagger
 * /search/catalog:
 *   get:
 *     summary: Field catalog for structured search
 *     description: |
 *       Returns the searchable field catalog for Veteran and Guardian records,
 *       including operators, enum values, and a version hash for drift detection.
 *       This endpoint does not access the database.
 *     tags: [Search]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     responses:
 *       200:
 *         description: Search catalog
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SearchCatalog'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - insufficient permissions
 *       503:
 *         description: Service unavailable
 */
export async function getSearchCatalog(req, res) {
    res.json({
        ...buildSearchCatalog(),
        features: {
            interpret: isAiInterpretEnabled()
        }
    });
}

/**
 * @swagger
 * /search/structured:
 *   post:
 *     summary: Structured Mango search for veterans and guardians
 *     description: |
 *       Compiles typed conditions and optional free text into a read-only Mango
 *       _find query. Results are shaped like GET /search rows with id, nickname,
 *       and a color bus label.
 *     tags: [Search]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/StructuredSearchRequest'
 *     responses:
 *       200:
 *         description: Search results
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StructuredSearchResults'
 *       400:
 *         description: Validation error or invalid query
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - insufficient permissions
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
export async function postStructuredSearch(req, res) {
    try {
        const searchRequest = new StructuredSearchRequest(req.body);
        const compiled = searchRequest.compile();
        const requestBody = searchRequest.toRequestBody();

        const url = `${dbUrl}/${dbName}/_find`;
        const response = await dbFetch(req, url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(requestBody)
        });

        if (response.status === 400) {
            const errorData = await response.json().catch(() => ({}));
            const errorMessage = errorData.reason || errorData.error || 'Invalid query';
            return res.status(400).json({ error: errorMessage });
        }

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            return res.status(500).json({
                error: stableDatabaseError('Database error', errorData, response.status)
            });
        }

        const data = await response.json();
        const docs = data.docs || [];
        const rows = docs.map(shapeStructuredSearchRow);
        const bookmark = resolveBookmark(rows, compiled.limit, data.bookmark);

        res.json({
            rows,
            bookmark,
            selector: compiled.selector,
            catalogVersion: compiled.catalogVersion
        });
    } catch (error) {
        if (error.message && error.message.includes('Validation failed')) {
            return res.status(400).json({ error: error.message });
        }
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error executing structured search:', error);
        res.status(500).json({ error: error.message });
    }
}