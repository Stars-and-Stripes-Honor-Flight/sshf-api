import { Veteran } from '../models/veteran.js';
import { Guardian } from '../models/guardian.js';
import { WaitlistRequest } from '../models/waitlist_request.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;

/**
 * @swagger
 * /waitlist:
 *   get:
 *     summary: Retrieve waitlist entries for veterans or guardians
 *     description: |
 *       Retrieves paginated waitlist entries from the database.
 *       The veteran waitlist shows veterans waiting to be assigned to a flight,
 *       ordered as WWII, then Korea, then Vietnam, then all other conflicts by
 *       application date as defined by the database views.
 *       The guardian waitlist shows unpaired guardians waiting to be matched with a veteran.
 *       Guardian results are returned in waitlist order as defined by the database views.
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
 *         description: Zero-based offset for pagination (number of records to skip). Values above 10000 are clamped to 10000. Non-numeric or negative values default to 0.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 20
 *         description: Maximum number of results to return. Values above 100 are clamped to 100. Non-numeric or values below 1 use the default.
 *     responses:
 *       200:
 *         description: Waitlist entries retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 oneOf:
 *                   - $ref: '#/components/schemas/Veteran'
 *                   - $ref: '#/components/schemas/Guardian'
 *             examples:
 *               veterans:
 *                 summary: Veteran waitlist response
 *                 value:
 *                   - _id: "vet123"
 *                     type: "Veteran"
 *                     name:
 *                       first: "John"
 *                       last: "Smith"
 *                     address:
 *                       city: "Chicago"
 *                       state: "IL"
 *               guardians:
 *                 summary: Guardian waitlist response
 *                 value:
 *                   - _id: "guard456"
 *                     type: "Guardian"
 *                     name:
 *                       first: "Jane"
 *                       last: "Doe"
 *                     address:
 *                       city: "Springfield"
 *                       state: "IL"
 *       400:
 *         description: Invalid or missing type parameter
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
export async function getWaitlist(req, res) {
    try {
        const waitlistRequest = new WaitlistRequest(req.query);
        
        // Validate the request
        const validation = waitlistRequest.validate();
        if (!validation.valid) {
            return res.status(400).json({ error: validation.error });
        }
        
        const viewName = waitlistRequest.getViewName();
        const queryParams = waitlistRequest.toQueryParams();
        const url = `${dbUrl}/${dbName}/_design/basic/_view/${viewName}?${queryParams}`;
        
        const response = await dbFetch(req, url, {
            headers: {
                'Content-Type': 'application/json'
            }
        });
        
        const data = await response.json();
        if (!response.ok) {
            throw new Error(stableDatabaseError('Failed to retrieve waitlist', data, response.status));
        }
        
        // Map rows to appropriate model based on type
        let results;
        if (waitlistRequest.type === 'veterans') {
            results = data.rows.map(row => {
                const veteran = Veteran.fromJSON(row.doc);
                return veteran.toJSON();
            });
        } else {
            results = data.rows.map(row => {
                const guardian = Guardian.fromJSON(row.doc);
                return guardian.toJSON();
            });
        }
        
        res.json(results);
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error retrieving waitlist:', error);
        res.status(500).json({ error: error.message });
    }
}

