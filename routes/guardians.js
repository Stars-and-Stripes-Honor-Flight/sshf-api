import {
    Guardian,
    applyStoredCrewOnUpdate,
    MAX_PAIRING_CHANGES_PER_SAVE,
    PAIRING_CHANGE_LIMIT_ERROR
} from '../models/guardian.js';
import { Veteran } from '../models/veteran.js';
import { VALID_BUSES } from '../models/flight_detail.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { buildCouchDocumentUrl, buildCouchDocumentUrlOrRespond } from '../utils/document_id.js';
import { trimIfString } from '../utils/trim_strings.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;
const dbBase = `${dbUrl}/${dbName}`;

/**
 * @swagger
 * /guardians:
 *   post:
 *     summary: Create a new guardian record
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Guardian'
 *     responses:
 *       201:
 *         description: Guardian record created successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Guardian'
 *       400:
 *         description: Invalid guardian data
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
export async function createGuardian(req, res) {
    try {
        const guardian = new Guardian(req.body);
        guardian.resetHistory();
        guardian.prepareForCreate(req.user);
        guardian.validate();
        delete guardian._id;
        delete guardian._rev;

        const url = `${dbUrl}/${dbName}`;
        const response = await dbFetch(req, url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(guardian.toJSON())
        });

        if (!response.ok) {
            const data = await response.json();
            throw new Error(stableDatabaseError('Failed to create guardian document', data, response.status));
        }

        const data = await response.json();
        
        // Update the guardian with the new _id and _rev
        guardian._id = data.id;
        guardian._rev = data.rev;

        res.status(201).json(guardian.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        if (error.message.includes('Validation failed')) {
            res.status(400).json({ error: error.message });
        } else {
            console.error('Error creating guardian document:', error);
            res.status(500).json({ error: error.message });
        }
    }
}

/**
 * @swagger
 * /guardians/{id}:
 *   get:
 *     summary: Retrieve a guardian record by ID
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Guardian record ID
 *     responses:
 *       200:
 *         description: Guardian record retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Guardian'
 *       400:
 *         description: Invalid document id or document is not a guardian record
 *       404:
 *         description: Guardian not found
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
export async function retrieveGuardian(req, res) {
    try {
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }

        const response = await dbFetch(req, url);

        const data = await response.json();
        if (!response.ok) {
            if (response.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error(stableDatabaseError('Failed to get guardian', data, response.status));
        }

        // Verify this is a guardian document
        if (data.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }

        const guardian = Guardian.fromJSON(data);
        res.json(guardian.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error getting guardian:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * Constructs a full name from first and last name
 * @param {Object} name - Name object with first and last properties
 * @returns {string} Full name in format "First Last"
 */
function constructGuardianFullName(name) {
    return `${name.first} ${name.last}`.trim();
}

/**
 * Updates a veteran's guardian reference when pairing changes
 * @param {string} veteranId - ID of the veteran to update
 * @param {string} guardianId - ID of the guardian
 * @param {string} guardianName - Full name of the guardian
 * @param {string} action - 'add' or 'remove'
 * @param {Object} user - User object with firstName and lastName
 * @param {string} timestamp - Timestamp in yyyy-MM-DDThh:mm:ssZ format
 * @param {Object} req - Express request object with dbCookie
 * @returns {Promise<{success: boolean, error?: string, veteranName?: string}>}
 */
async function updateVeteranGuardianReference(veteranId, guardianId, guardianName, action, user, timestamp, req) {
    try {
        const veteranBuilt = buildCouchDocumentUrl(dbBase, veteranId);
        if (veteranBuilt.error) {
            return { success: false, error: veteranBuilt.error };
        }
        const veteranUrl = veteranBuilt.url;

        // Fetch the current veteran document
        const getVeteranResponse = await dbFetch(req, veteranUrl);

        if (!getVeteranResponse.ok) {
            if (getVeteranResponse.status === 404) {
                return { success: false, error: `Veteran ${veteranId} not found` };
            }
            const errorData = await getVeteranResponse.json();
            return { success: false, error: stableDatabaseError('Failed to get veteran', errorData, getVeteranResponse.status) };
        }

        const currentVeteranDoc = await getVeteranResponse.json();
        
        // Verify this is a veteran document
        if (currentVeteranDoc.type !== 'Veteran') {
            return { success: false, error: `Document ${veteranId} is not a veteran record` };
        }

        const currentVeteran = Veteran.fromJSON(currentVeteranDoc);
        const veteranName = `${currentVeteran.name.first} ${currentVeteran.name.last}`.trim();

        // Create updated veteran object
        const updatedVeteran = new Veteran({
            ...currentVeteranDoc,
            _id: veteranId,
            _rev: currentVeteranDoc._rev
        });

        // Preserve server-controlled fields
        updatedVeteran.type = 'Veteran';
        updatedVeteran.metadata.created_at = currentVeteran.metadata.created_at;
        updatedVeteran.metadata.created_by = currentVeteran.metadata.created_by;
        
        // Preserve history arrays from current document
        updatedVeteran.flight.history = currentVeteran.flight.history;
        updatedVeteran.call.history = currentVeteran.call.history;
        updatedVeteran.guardian.history = currentVeteran.guardian.history;
        updatedVeteran.guardian.pref_notes = currentVeteran.guardian.pref_notes;

        // Update guardian reference based on action
        const userName = `${user.firstName} ${user.lastName}`;
        if (action === 'add') {
            updatedVeteran.guardian.id = guardianId;
            updatedVeteran.guardian.name = guardianName;
            updatedVeteran.guardian.history.push({
                id: timestamp,
                change: `paired to: ${guardianName} by: ${userName}`
            });
        } else if (action === 'remove') {
            updatedVeteran.guardian.id = '';
            updatedVeteran.guardian.name = '';
            updatedVeteran.guardian.history.push({
                id: timestamp,
                change: `unpaired from: ${guardianName} by: ${userName}`
            });
        }

        updatedVeteran.prepareForSave(user);
        updatedVeteran.validate();

        // Update the veteran document
        const updateVeteranResponse = await dbFetch(req, veteranUrl, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(updatedVeteran.toJSON())
        });

        if (!updateVeteranResponse.ok) {
            const errorData = await updateVeteranResponse.json();
            return { success: false, error: stableDatabaseError('Failed to update veteran', errorData, updateVeteranResponse.status) };
        }

        return { success: true, veteranName };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

/**
 * @swagger
 * /guardians/{id}:
 *   put:
 *     summary: Update a guardian record
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Guardian record ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Guardian'
 *     responses:
 *       200:
 *         description: Guardian record updated successfully. When veteran.pairings array is modified, the affected veteran records are automatically updated to reflect the pairing changes. History entries are added to both guardian and veteran records. One save may add or remove at most 10 veteran pairings in total (repeated ids count once per entry).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Guardian'
 *       400:
 *         description: Invalid document id, invalid guardian data, document is not a guardian record, or the save would add or remove more than 10 veteran pairings ("A guardian save may add or remove at most 10 veteran pairings"). No veteran or guardian record is written when the pairing limit is exceeded.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       404:
 *         description: Guardian not found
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
 *     x-code-samples:
 *       - lang: 'JavaScript'
 *         label: 'Example: Adding a veteran pairing'
 *         source: |
 *           // When updating veteran.pairings, the system automatically:
 *           // 1. Updates the veteran's guardian.id and guardian.name
 *           // 2. Adds history entries to both guardian and veteran records
 *           const response = await fetch('/guardians/guardian-id', {
 *             method: 'PUT',
 *             body: JSON.stringify({
 *               veteran: {
 *                 pairings: [{ id: 'veteran-id', name: 'Veteran Name' }]
 *               }
 *             })
 *           });
 */
export async function updateGuardian(req, res) {
    try {
        const docId = req.params.id;
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, docId);
        if (url === null) {
            return;
        }

        // First, get the current document
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error('Failed to get guardian for update');
        }

        const currentDoc = await getResponse.json();
        
        // Verify this is a guardian document
        if (currentDoc.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }
        const currentGuardian = Guardian.fromJSON(currentDoc);

        // Create updated guardian object
        const updatedGuardian = new Guardian({
            ...req.body,
            _id: docId,
            _rev: currentDoc._rev
        });
        
        // Preserve server-controlled fields
        updatedGuardian.type = 'Guardian'; // Force type to remain "Guardian"
        
        // Preserve metadata creation fields from current document
        updatedGuardian.metadata.created_at = currentGuardian.metadata.created_at;
        updatedGuardian.metadata.created_by = currentGuardian.metadata.created_by;
        
        // Preserve history arrays from current document
        updatedGuardian.flight.history = currentGuardian.flight.history;
        updatedGuardian.veteran.history = currentGuardian.veteran.history;
        updatedGuardian.call.history = currentGuardian.call.history;

        applyStoredCrewOnUpdate(updatedGuardian, currentGuardian, req.body);
        
        // Validate the guardian data BEFORE making any database changes
        // This prevents leaving veteran records in an inconsistent state if validation fails
        updatedGuardian.updateHistory(currentGuardian, req.user);
        updatedGuardian.prepareForSave(req.user);
        updatedGuardian.validate();
        
        // Handle veteran pairing changes (only after validation succeeds)
        const currentPairings = Array.isArray(currentGuardian.veteran.pairings)
            ? currentGuardian.veteran.pairings.filter((pairing) => pairing && typeof pairing === 'object')
            : [];
        const newPairings = updatedGuardian.veteran.pairings;
        
        // Extract IDs for comparison
        const currentPairingIds = new Set(currentPairings.map(p => p.id));
        const newPairingIds = new Set(newPairings.map(p => p.id));
        
        // Identify added and removed veterans
        const addedVeterans = newPairings.filter(p => !currentPairingIds.has(p.id));
        const removedVeterans = currentPairings.filter(p => !newPairingIds.has(p.id));

        // Each entry (duplicates included) costs one veteran read and one write below.
        if (addedVeterans.length + removedVeterans.length > MAX_PAIRING_CHANGES_PER_SAVE) {
            return res.status(400).json({ error: PAIRING_CHANGE_LIMIT_ERROR });
        }
        
        // Generate timestamp for history entries
        const now = new Date();
        const timestamp = now.toISOString().split('.')[0] + 'Z';
        const guardianName = constructGuardianFullName(updatedGuardian.name);
        const userName = `${req.user.firstName} ${req.user.lastName}`;
        const errors = [];
        
        // Process added veterans
        for (const pairing of addedVeterans) {
            const result = await updateVeteranGuardianReference(
                pairing.id,
                docId,
                guardianName,
                'add',
                req.user,
                timestamp,
                req
            );
            
            if (result.success) {
                // Add history entry to guardian
                updatedGuardian.veteran.history.push({
                    id: timestamp,
                    change: `paired to: ${result.veteranName} by: ${userName}`
                });
            } else {
                errors.push(`Failed to add pairing for veteran ${pairing.id}: ${result.error}`);
                console.warn(`Guardian pairing sync warning: ${result.error}`);
            }
        }
        
        // Process removed veterans
        for (const pairing of removedVeterans) {
            const result = await updateVeteranGuardianReference(
                pairing.id,
                docId,
                guardianName,
                'remove',
                req.user,
                timestamp,
                req
            );
            
            if (result.success) {
                // Add history entry to guardian
                updatedGuardian.veteran.history.push({
                    id: timestamp,
                    change: `unpaired from: ${result.veteranName} by: ${userName}`
                });
            } else {
                errors.push(`Failed to remove pairing for veteran ${pairing.id}: ${result.error}`);
                console.warn(`Guardian pairing sync warning: ${result.error}`);
            }
        }
        
        // Log any errors but don't fail the entire update
        if (errors.length > 0) {
            console.error('Guardian pairing synchronization errors:', errors);
        }

        // Update the document
        const updateResponse = await dbFetch(req, url, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(updatedGuardian.toJSON())
        });

        if (!updateResponse.ok) {
            const data = await updateResponse.json();
            throw new Error(stableDatabaseError('Failed to update guardian', data, updateResponse.status));
        }

        const data = await updateResponse.json();

        // Update the revision
        updatedGuardian._rev = data.rev;
        res.json(updatedGuardian.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        if (error.message.includes('Validation failed')) {
            res.status(400).json({ error: error.message });
        } else {
            console.error('Error updating guardian:', error);
            res.status(500).json({ error: error.message });
        }
    }
}

/**
 * @swagger
 * /guardians/{id}:
 *   delete:
 *     summary: Delete a guardian record
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:delete
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Guardian record ID
 *     responses:
 *       200:
 *         description: Guardian record deleted successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok:
 *                   type: boolean
 *                 id:
 *                   type: string
 *                 rev:
 *                   type: string
 *       400:
 *         description: Invalid document id or document is not a guardian record
 *       404:
 *         description: Guardian not found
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
export async function deleteGuardian(req, res) {
    try {
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }

        // First, get the current document
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error('Failed to get guardian for deletion');
        }

        const currentDoc = await getResponse.json();
        
        // Verify this is a guardian document
        if (currentDoc.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }

        const deleteUrl = `${url}?rev=${encodeURIComponent(currentDoc._rev)}`;

        const deleteResponse = await dbFetch(req, deleteUrl, {
            method: 'DELETE'
        });

        const data = await deleteResponse.json();
        if (!deleteResponse.ok) {
            throw new Error(stableDatabaseError('Failed to delete guardian', data, deleteResponse.status));
        }

        res.json(data);
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error deleting guardian:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /guardians/{id}/seat:
 *   patch:
 *     summary: Update a guardian's seat assignment
 *     description: |
 *       Quickly updates only the seat assignment for a guardian without loading the full model.
 *       Adds a history entry for the change.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Guardian record ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - value
 *             properties:
 *               value:
 *                 type: string
 *                 description: New seat assignment (e.g., "14A")
 *     responses:
 *       200:
 *         description: Seat updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok:
 *                   type: boolean
 *                 id:
 *                   type: string
 *                 rev:
 *                   type: string
 *                 seat:
 *                   type: string
 *       400:
 *         description: Invalid document id, invalid request, or document is not a guardian record
 *       404:
 *         description: Guardian not found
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
export async function updateGuardianSeat(req, res) {
    try {
        const docId = req.params.id;
        const { value } = req.body;

        // Validate request body
        if (value === undefined || value === null) {
            return res.status(400).json({ error: 'value is required' });
        }

        const newSeat = trimIfString(String(value));

        // Get the current document
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error('Failed to get guardian for update');
        }

        const doc = await getResponse.json();

        // Verify this is a guardian document
        if (doc.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }

        // Get current seat value
        const oldSeat = doc.flight?.seat || '';

        // Update seat
        if (!doc.flight) {
            doc.flight = {};
        }
        doc.flight.seat = newSeat;

        // Add history entry
        if (!doc.flight.history) {
            doc.flight.history = [];
        }
        const userName = req.user.firstName + ' ' + req.user.lastName;
        const timestamp = new Date().toISOString().split('.')[0] + 'Z';
        doc.flight.history.push({
            id: timestamp,
            change: `changed seat from: ${oldSeat} to: ${newSeat} by: ${userName}`
        });

        // Update metadata
        if (!doc.metadata) {
            doc.metadata = {};
        }
        doc.metadata.updated_at = timestamp;
        doc.metadata.updated_by = userName;

        // Save the document
        const updateResponse = await dbFetch(req, url, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(doc)
        });

        if (!updateResponse.ok) {
            const data = await updateResponse.json();
            throw new Error(stableDatabaseError('Failed to update guardian seat', data, updateResponse.status));
        }

        const data = await updateResponse.json();
        res.json({
            ok: true,
            id: data.id,
            rev: data.rev,
            seat: newSeat
        });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error updating guardian seat:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /guardians/{id}/bus:
 *   patch:
 *     summary: Update a guardian's bus assignment
 *     description: |
 *       Quickly updates only the bus assignment for a guardian without loading the full model.
 *       Adds a history entry for the change.
 *       Bus must be one of: None, Alpha1, Alpha2, Alpha3, Alpha4, Alpha5, Bravo1, Bravo2, Bravo3, Bravo4, Bravo5
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Guardian record ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - value
 *             properties:
 *               value:
 *                 type: string
 *                 enum: [None, Alpha1, Alpha2, Alpha3, Alpha4, Alpha5, Bravo1, Bravo2, Bravo3, Bravo4, Bravo5]
 *                 description: New bus assignment
 *     responses:
 *       200:
 *         description: Bus updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok:
 *                   type: boolean
 *                 id:
 *                   type: string
 *                 rev:
 *                   type: string
 *                 bus:
 *                   type: string
 *       400:
 *         description: Invalid document id, invalid request, invalid bus value, or document is not a guardian record
 *       404:
 *         description: Guardian not found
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
export async function updateGuardianBus(req, res) {
    try {
        const docId = req.params.id;
        const { value } = req.body;

        // Validate request body
        if (value === undefined || value === null) {
            return res.status(400).json({ error: 'value is required' });
        }

        const newBus = trimIfString(String(value));

        // Validate bus value
        if (!VALID_BUSES.includes(newBus)) {
            return res.status(400).json({ 
                error: `Invalid bus value. Must be one of: ${VALID_BUSES.join(', ')}` 
            });
        }

        // Get the current document
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error('Failed to get guardian for update');
        }

        const doc = await getResponse.json();

        // Verify this is a guardian document
        if (doc.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }

        // Get current bus value
        const oldBus = doc.flight?.bus || 'None';

        // Update bus
        if (!doc.flight) {
            doc.flight = {};
        }
        doc.flight.bus = newBus;

        // Add history entry
        if (!doc.flight.history) {
            doc.flight.history = [];
        }
        const userName = req.user.firstName + ' ' + req.user.lastName;
        const timestamp = new Date().toISOString().split('.')[0] + 'Z';
        doc.flight.history.push({
            id: timestamp,
            change: `changed bus from: ${oldBus} to: ${newBus} by: ${userName}`
        });

        // Update metadata
        if (!doc.metadata) {
            doc.metadata = {};
        }
        doc.metadata.updated_at = timestamp;
        doc.metadata.updated_by = userName;

        // Save the document
        const updateResponse = await dbFetch(req, url, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(doc)
        });

        if (!updateResponse.ok) {
            const data = await updateResponse.json();
            throw new Error(stableDatabaseError('Failed to update guardian bus', data, updateResponse.status));
        }

        const data = await updateResponse.json();
        res.json({
            ok: true,
            id: data.id,
            rev: data.rev,
            bus: newBus
        });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error updating guardian bus:', error);
        res.status(500).json({ error: error.message });
    }
}

const VALID_GUARDIAN_APPAREL_SHIRT_SIZES = [
    'None', 'WXS', 'WS', 'WM', 'WL', 'WXL', 'W2XL', 'W3XL', 'W4XL', 'W5XL',
    'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'
];
const VALID_GUARDIAN_APPAREL_JACKET_SIZES = ['None', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];

function getNestedValue(obj, path) {
    return path.split('.').reduce((acc, key) => (acc && key in acc ? acc[key] : undefined), obj);
}

function ensureNestedObject(obj, pathParts) {
    let current = obj;
    for (const part of pathParts) {
        if (!current[part] || typeof current[part] !== 'object') {
            current[part] = {};
        }
        current = current[part];
    }
}

function setNestedValue(obj, path, value) {
    const parts = path.split('.');
    const leaf = parts.pop();
    ensureNestedObject(obj, parts);
    let current = obj;
    for (const part of parts) {
        current = current[part];
    }
    current[leaf] = value;
}

async function patchGuardianField(req, res, config) {
    try {
        const docId = req.params.id;
        let { value } = req.body;
        if (value === undefined || value === null) {
            return res.status(400).json({ error: 'value is required' });
        }
        value = trimIfString(value);
        if (config.validate && !config.validate(value)) {
            return res.status(400).json({ error: config.validationMessage });
        }

        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }
        const getResponse = await dbFetch(req, url);
        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Guardian not found' });
            }
            throw new Error('Failed to get guardian for update');
        }
        const doc = await getResponse.json();
        if (doc.type !== 'Guardian') {
            return res.status(400).json({ error: 'Document is not a guardian record' });
        }

        const oldValue = getNestedValue(doc, config.docPath);
        setNestedValue(doc, config.docPath, value);

        const userName = req.user.firstName + ' ' + req.user.lastName;
        const timestamp = new Date().toISOString().split('.')[0] + 'Z';
        const historyPath = 'flight.history';
        const history = getNestedValue(doc, historyPath);
        if (!Array.isArray(history)) {
            setNestedValue(doc, historyPath, []);
        }
        getNestedValue(doc, historyPath).push({
            id: timestamp,
            change: `changed ${config.historyLabel} from: ${oldValue ?? ''} to: ${value} by: ${userName}`
        });

        if (!doc.metadata || typeof doc.metadata !== 'object') {
            doc.metadata = {};
        }
        doc.metadata.updated_at = timestamp;
        doc.metadata.updated_by = userName;

        const updateResponse = await dbFetch(req, url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(doc)
        });
        if (!updateResponse.ok) {
            const data = await updateResponse.json();
            throw new Error(stableDatabaseError(config.saveError, data, updateResponse.status));
        }

        const data = await updateResponse.json();
        return res.json({
            ok: true,
            id: data.id,
            rev: data.rev,
            [config.responseField]: value
        });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error(`Error updating guardian ${config.errorLabel}:`, error);
        return res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /guardians/{id}/training-notes:
 *   patch:
 *     summary: Update guardian training notes
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: string
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianTrainingNotes(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.training_notes',
        responseField: 'training_notes',
        historyLabel: 'training notes',
        validate: (value) => typeof value === 'string',
        validationMessage: 'value must be a string',
        saveError: 'Failed to update guardian training notes',
        errorLabel: 'training notes'
    });
}

/**
 * @swagger
 * /guardians/{id}/training-complete:
 *   patch:
 *     summary: Update the guardian training-complete indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianTrainingComplete(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.training_complete',
        responseField: 'training_complete',
        historyLabel: 'training complete',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian training complete',
        errorLabel: 'training complete'
    });
}

/**
 * @swagger
 * /guardians/{id}/waiver:
 *   patch:
 *     summary: Update the guardian waiver-received indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianWaiver(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.waiver',
        responseField: 'waiver',
        historyLabel: 'flight waiver received',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian waiver',
        errorLabel: 'waiver'
    });
}

/**
 * @swagger
 * /guardians/{id}/training-see-doc:
 *   patch:
 *     summary: Update the guardian training-see-doctor indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianTrainingSeeDoc(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.training_see_doc',
        responseField: 'training_see_doc',
        historyLabel: 'training see doctor',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian training see doc',
        errorLabel: 'training see doc'
    });
}

/**
 * @swagger
 * /guardians/{id}/vaccinated:
 *   patch:
 *     summary: Update the guardian vaccinated indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianVaccinated(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.vaccinated',
        responseField: 'vaccinated',
        historyLabel: 'vaccinated',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian vaccinated',
        errorLabel: 'vaccinated'
    });
}

/**
 * @swagger
 * /guardians/{id}/medical-form:
 *   patch:
 *     summary: Update the guardian medical-form-received indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianMedicalForm(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'medical.form',
        responseField: 'medical_form',
        historyLabel: 'medical form received',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian medical form',
        errorLabel: 'medical form'
    });
}

/**
 * @swagger
 * /guardians/{id}/paid:
 *   patch:
 *     summary: Update the guardian paid indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianPaid(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.paid',
        responseField: 'paid',
        historyLabel: 'paid',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update guardian paid',
        errorLabel: 'paid'
    });
}

/**
 * @swagger
 * /guardians/{id}/books-ordered:
 *   patch:
 *     summary: Update how many books were ordered for a guardian
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: integer
 *                 minimum: 0
 *                 maximum: 9
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianBooksOrdered(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'flight.booksOrdered',
        responseField: 'books_ordered',
        historyLabel: 'books ordered',
        validate: (value) => Number.isInteger(value) && value >= 0 && value <= 9,
        validationMessage: 'value must be an integer between 0 and 9',
        saveError: 'Failed to update guardian books ordered',
        errorLabel: 'books ordered'
    });
}

/**
 * @swagger
 * /guardians/{id}/apparel-shirt-size:
 *   patch:
 *     summary: Update a guardian apparel shirt size
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: string
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianApparelShirtSize(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'apparel.shirt_size',
        responseField: 'apparel_shirt_size',
        historyLabel: 'apparel shirt size',
        validate: (value) => typeof value === 'string' && VALID_GUARDIAN_APPAREL_SHIRT_SIZES.includes(value),
        validationMessage: 'invalid apparel shirt size',
        saveError: 'Failed to update guardian apparel shirt size',
        errorLabel: 'apparel shirt size'
    });
}

/**
 * @swagger
 * /guardians/{id}/apparel-jacket-size:
 *   patch:
 *     summary: Update a guardian apparel jacket size
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: string
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianApparelJacketSize(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'apparel.jacket_size',
        responseField: 'apparel_jacket_size',
        historyLabel: 'apparel jacket size',
        validate: (value) => typeof value === 'string' && VALID_GUARDIAN_APPAREL_JACKET_SIZES.includes(value),
        validationMessage: 'invalid apparel jacket size',
        saveError: 'Failed to update guardian apparel jacket size',
        errorLabel: 'apparel jacket size'
    });
}

/**
 * @swagger
 * /guardians/{id}/apparel-notes:
 *   patch:
 *     summary: Update guardian apparel notes
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Guardians]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Record id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [value]
 *             properties:
 *               value:
 *                 type: string
 *     responses:
 *       200:
 *         description: Field updated
 *       400:
 *         description: Invalid id or value
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - missing required permission
 *       404:
 *         description: Guardian not found
 *       503:
 *         description: Database session error
 */
export async function updateGuardianApparelNotes(req, res) {
    return patchGuardianField(req, res, {
        docPath: 'apparel.notes',
        responseField: 'apparel_notes',
        historyLabel: 'apparel notes',
        validate: (value) => typeof value === 'string',
        validationMessage: 'value must be a string',
        saveError: 'Failed to update guardian apparel notes',
        errorLabel: 'apparel notes'
    });
}