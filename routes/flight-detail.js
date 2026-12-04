import { FlightDetailResult } from '../models/flight_detail.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { buildCouchDocumentUrlOrRespond } from '../utils/document_id.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;
const dbBase = `${dbUrl}/${dbName}`;

/**
 * @swagger
 * /flights/{id}/detail:
 *   get:
 *     summary: Retrieve flight detail data with seat and bus assignments
 *     description: |
 *       Retrieves detailed seat and bus assignment data for a specified flight including:
 *       - Flight metadata (name, capacity, date)
 *       - Statistics:
 *         - Bus counts (None, Alpha1-5, Bravo1-5)
 *         - Tour counts (Alpha, Bravo, None)
 *         - Flight counts (excludes nofly entries)
 *         - byType: the same bus, tour, and flight keys with Veteran, Guardian,
 *           Crew, and Other counts per key (each group sums to the matching total)
 *       - List of veteran-guardian pairs with seat/bus assignments
 *       - Per-person call-center fields such as fm_number and assigned_to when present
 *       - Per-person form fields used by gt-checkin, medical, and other flight forms
 *       - Guardian training as the training type only. A trailing medical-level
 *         suffix (` [A]` through ` [D]`) from the flight_pairings view is removed
 *         here. medical_level remains a separate field. The Couch view is unchanged.
 *       
 *       Each pair includes mismatch flags:
 *       - busMismatch: true if people in the pair have different bus assignments
 *       - missingPairedPerson: true if a paired person is not on this flight
 *       
 *       Guardians paired with multiple veterans are deduplicated within each pair.
 *     tags: [Flight Detail]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Flight document ID
 *     responses:
 *       200:
 *         description: Flight detail data retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/FlightDetailResult'
 *       400:
 *         description: Invalid document id or document is not a flight record
 *       404:
 *         description: Flight not found
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       500:
 *         description: Server error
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
export async function getFlightDetail(req, res) {
    try {
        const flightUrl = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (flightUrl === null) {
            return;
        }
        const flightResponse = await dbFetch(req, flightUrl);

        const flightData = await flightResponse.json();
        if (!flightResponse.ok) {
            if (flightResponse.status === 404) {
                return res.status(404).json({ error: 'Flight not found' });
            }
            throw new Error(stableDatabaseError('Failed to get flight', flightData, flightResponse.status));
        }

        // Verify this is a flight document
        if (flightData.type !== 'Flight') {
            return res.status(400).json({ error: 'Document is not a flight record' });
        }

        // Create the flight detail result from the flight document
        const flightDetail = FlightDetailResult.fromFlightDoc(flightData);

        // Query the flight_pairings view to get veterans and guardians assigned to this flight
        const viewUrl = `${dbUrl}/${dbName}/_design/basic/_view/flight_pairings?` +
            `startkey=${encodeURIComponent(JSON.stringify([flightData.name]))}` +
            `&endkey=${encodeURIComponent(JSON.stringify([flightData.name + '\ufff0']))}` +
            `&descending=false` +
            `&include_docs=true`;

        const viewResponse = await dbFetch(req, viewUrl, {
            headers: {
                'Content-Type': 'application/json'
            }
        });

        if (!viewResponse.ok) {
            const viewData = await viewResponse.json();
            throw new Error(stableDatabaseError('Failed to retrieve flight detail', viewData, viewResponse.status));
        }

        const viewData = await viewResponse.json();

        // Build pairs from view results (includes deduplication and mismatch detection)
        flightDetail.pairs = FlightDetailResult.buildPairsFromViewResults(viewData.rows);

        // Calculate statistics
        flightDetail.calculateStats();

        res.json(flightDetail.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error retrieving flight detail:', error);
        res.status(500).json({ error: error.message });
    }
}
