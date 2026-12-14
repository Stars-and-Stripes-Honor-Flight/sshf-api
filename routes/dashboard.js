import { DatabaseSessionError } from '../utils/db.js';
import { getDashboardPayload } from '../models/dashboard.js';

/**
 * @swagger
 * /dashboard:
 *   get:
 *     summary: Home page dashboard aggregates
 *     description: |
 *       Returns waitlist veteran counts by stored vet_type and readiness
 *       summaries for every flight that is not marked completed. Waitlist
 *       counts use the existing waitlist_veterans view with include_docs.
 *       Per-flight people counts use flight_pairings with include_docs.
 *       Confirmed and seated read non-empty strings on the person document.
 *       Mail received, training complete, and medical form read boolean true only.
 *       Responses are cached in process for 60 seconds per Cloud Run instance.
 *     tags: [Dashboard]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     responses:
 *       200:
 *         description: Dashboard payload retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Dashboard'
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
export async function getDashboard(req, res) {
    try {
        const body = await getDashboardPayload(req);
        res.json(body);
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error retrieving dashboard:', error);
        res.status(500).json({ error: error.message });
    }
}