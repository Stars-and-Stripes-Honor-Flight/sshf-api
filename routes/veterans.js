import { Veteran } from '../models/veteran.js';
import { UnpairedVeteranRequest } from '../models/unpaired_veteran_request.js';
import { UnpairedVeteranResults } from '../models/unpaired_veteran_results.js';
import { VALID_BUSES } from '../models/flight_detail.js';
import { dbFetch, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { buildCouchDocumentUrlOrRespond } from '../utils/document_id.js';
import { trimIfString } from '../utils/trim_strings.js';

const dbUrl = process.env.DB_URL;
const dbName = process.env.DB_NAME;
const dbBase = `${dbUrl}/${dbName}`;

/**
 * @swagger
 * /veterans:
 *   post:
 *     summary: Create a new veteran record
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Veteran'
 *     responses:
 *       201:
 *         description: Veteran record created successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Veteran'
 *       400:
 *         description: Invalid veteran data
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
export async function createVeteran(req, res) {
    try {
        const veteran = new Veteran(req.body);
        veteran.prepareForSave(req.user);
        veteran.validate();
        delete veteran._id;
        delete veteran._rev;

        const url = `${dbUrl}/${dbName}`;
        const response = await dbFetch(req, url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(veteran.toJSON())
        });

        if (!response.ok) {
            const data = await response.json();
            throw new Error(stableDatabaseError('Failed to create veteran document', data, response.status));
        }

        const data = await response.json();
        
        // Update the veteran with the new _id and _rev
        veteran._id = data.id;
        veteran._rev = data.rev;

        res.status(201).json(veteran.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        if (error.message.includes('Validation failed')) {
            res.status(400).json({ error: error.message });
        } else {
            console.error('Error creating veteran document:', error);
            res.status(500).json({ error: error.message });
        }
    }
}

/**
 * @swagger
 * /veterans/{id}:
 *   get:
 *     summary: Retrieve a veteran record by ID
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Veteran record ID
 *     responses:
 *       200:
 *         description: Veteran record retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Veteran'
 *       400:
 *         description: Invalid document id or document is not a veteran record
 *       404:
 *         description: Veteran not found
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
export async function retrieveVeteran(req, res) {
    try {
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }

        const response = await dbFetch(req, url);

        const data = await response.json();
        if (!response.ok) {
            if (response.status === 404) {
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error(stableDatabaseError('Failed to get veteran', data, response.status));
        }

        // Verify this is a veteran document
        if (data.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
        }

        const veteran = Veteran.fromJSON(data);
        res.json(veteran.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error getting veteran:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /veterans/{id}:
 *   put:
 *     summary: Update a veteran record
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Veteran record ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Veteran'
 *     responses:
 *       200:
 *         description: Veteran record updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Veteran'
 *       400:
 *         description: Invalid document id, invalid veteran data, or document is not a veteran record
 *       404:
 *         description: Veteran not found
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
export async function updateVeteran(req, res) {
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
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error('Failed to get veteran for update');
        }

        const currentDoc = await getResponse.json();
        
        // Verify this is a veteran document
        if (currentDoc.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
        }
        const currentVeteran = Veteran.fromJSON(currentDoc);

        // Create updated veteran object
        const updatedVeteran = new Veteran({
            ...req.body,
            _id: docId,
            _rev: currentDoc._rev
        });
        
        // Preserve server-controlled fields
        updatedVeteran.type = 'Veteran'; // Force type to remain "Veteran"
        
        // Preserve metadata creation fields from current document
        updatedVeteran.metadata.created_at = currentVeteran.metadata.created_at;
        updatedVeteran.metadata.created_by = currentVeteran.metadata.created_by;
        
        // Preserve history arrays from current document
        updatedVeteran.flight.history = currentVeteran.flight.history;
        updatedVeteran.guardian.history = currentVeteran.guardian.history;
        updatedVeteran.call.history = currentVeteran.call.history;
        
        updatedVeteran.updateHistory(currentVeteran, req.user);
        updatedVeteran.prepareForSave(req.user);
        updatedVeteran.validate();

        // Update the document
        const updateResponse = await dbFetch(req, url, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(updatedVeteran.toJSON())
        });

        if (!updateResponse.ok) {
            const data = await updateResponse.json();
            throw new Error(stableDatabaseError('Failed to update veteran', data, updateResponse.status));
        }

        const data = await updateResponse.json();

        // Update the revision
        updatedVeteran._rev = data.rev;
        res.json(updatedVeteran.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        if (error.message.includes('Validation failed')) {
            res.status(400).json({ error: error.message });
        } else {
            console.error('Error updating veteran:', error);
            res.status(500).json({ error: error.message });
        }
    }
}

/**
 * @swagger
 * /veterans/{id}:
 *   delete:
 *     summary: Delete a veteran record
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:delete
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Veteran record ID
 *     responses:
 *       200:
 *         description: Veteran record deleted successfully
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
 *         description: Invalid document id or document is not a veteran record
 *       404:
 *         description: Veteran not found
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
export async function deleteVeteran(req, res) {
    try {
        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }

        // First, get the current document
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error('Failed to get veteran for deletion');
        }

        const currentDoc = await getResponse.json();
        
        // Verify this is a veteran document
        if (currentDoc.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
        }

        const deleteUrl = `${url}?rev=${encodeURIComponent(currentDoc._rev)}`;

        const deleteResponse = await dbFetch(req, deleteUrl, {
            method: 'DELETE'
        });

        const data = await deleteResponse.json();
        if (!deleteResponse.ok) {
            throw new Error(stableDatabaseError('Failed to delete veteran', data, deleteResponse.status));
        }

        res.json(data);
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error deleting veteran:', error);
        res.status(500).json({ error: error.message });
    }
}

async function searchUnpaired(searchRequest, req) {
    const viewName = searchRequest.getViewName();
    const queryParams = searchRequest.toQueryParams();
    const url = `${dbUrl}/${dbName}/_design/basic/_view/${viewName}?${queryParams}&descending=false`;
    
    const response = await dbFetch(req, url, {
        headers: {
            'Content-Type': 'application/json'
        }
    });
    
    const data = await response.json();
    if (!response.ok) {
        throw new Error(stableDatabaseError('Failed to search unpaired veterans', data, response.status));
    }
    
    return data;
}

/**
 * @swagger
 * /veterans/search:
 *   get:
 *     summary: Search for unpaired veterans
 *     description: |
 *       Searches for unpaired veterans based on provided criteria.
 *       Currently only supports searching for unpaired veterans (paired=false).
 *       The search uses the unpaired_veterans_by_last_name view which filters
 *       veterans where guardian.id is empty. That view emits
 *       [flight.status, name.last.toUpperCase()] and keeps spaces and punctuation.
 *       The lastname query is uppercased to match that key. It is not passed
 *       through the /search name-index helper, which strips spaces, apostrophes,
 *       and periods and leaves case unchanged.
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:read
 *     parameters:
 *       - in: query
 *         name: paired
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Whether to search for paired veterans (currently not implemented)
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: ['Active', 'Flown', 'Deceased', 'Removed', 'Future-Spring', 'Future-Fall', 'Future-PostRestriction']
 *           default: 'Active'
 *         description: Flight status filter for the search
 *       - in: query
 *         name: lastname
 *         schema:
 *           type: string
 *         description: |
 *           Last name prefix. Uppercased to match unpaired_veterans_by_last_name.
 *           Spaces and punctuation are kept, so "Le Roy" and "le roy" share a key
 *           and "LeRoy" does not.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 25
 *         description: |
 *           Maximum number of results to return. Values above 100 are clamped to 100.
 *           Missing, non-numeric, or values below 1 use the default of 25.
 *     responses:
 *       200:
 *         description: Search completed successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/UnpairedVeteranResults'
 *             example:
 *               - id: "doc1"
 *                 name: "John Smith"
 *                 city: "Chicago, IL"
 *                 flight: "F23"
 *                 prefs: "Prefers window seat"
 *               - id: "doc2"
 *                 name: "Jane Doe"
 *                 city: "New York, NY"
 *                 flight: "F24"
 *                 prefs: ""
 *       501:
 *         description: Not Implemented - paired=true is not yet supported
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
export async function searchUnpairedVeterans(req, res) {
    try {
        const searchRequest = new UnpairedVeteranRequest(req.query);
        
        // If paired is true, return Not Implemented
        if (searchRequest.paired) {
            return res.status(501).json({ error: 'Not Implemented: paired=true is not yet supported' });
        }
        
        const dbResult = await searchUnpaired(searchRequest, req);
        const searchResults = new UnpairedVeteranResults(dbResult);
        res.json(searchResults.toJSON());
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error searching unpaired veterans:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /veterans/{id}/seat:
 *   patch:
 *     summary: Update a veteran's seat assignment
 *     description: |
 *       Quickly updates only the seat assignment for a veteran without loading the full model.
 *       Adds a history entry for the change.
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Veteran record ID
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
 *         description: Invalid document id, invalid request, or document is not a veteran record
 *       404:
 *         description: Veteran not found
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
export async function updateVeteranSeat(req, res) {
    try {
        const docId = req.params.id;
        const { value } = req.body;

        // Validate request body
        if (value === undefined || value === null) {
            return res.status(400).json({ error: 'value is required' });
        }

        const newSeat = trimIfString(String(value));

        const url = buildCouchDocumentUrlOrRespond(res, dbBase, req.params.id);
        if (url === null) {
            return;
        }
        const getResponse = await dbFetch(req, url);

        if (!getResponse.ok) {
            if (getResponse.status === 404) {
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error('Failed to get veteran for update');
        }

        const doc = await getResponse.json();

        // Verify this is a veteran document
        if (doc.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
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
            throw new Error(stableDatabaseError('Failed to update veteran seat', data, updateResponse.status));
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
        console.error('Error updating veteran seat:', error);
        res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /veterans/{id}/bus:
 *   patch:
 *     summary: Update a veteran's bus assignment
 *     description: |
 *       Quickly updates only the bus assignment for a veteran without loading the full model.
 *       Adds a history entry for the change.
 *       Bus must be one of: None, Alpha1, Alpha2, Alpha3, Alpha4, Alpha5, Bravo1, Bravo2, Bravo3, Bravo4, Bravo5
 *     tags: [Veterans]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: records:write
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Veteran record ID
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
 *         description: Invalid document id, invalid request, invalid bus value, or document is not a veteran record
 *       404:
 *         description: Veteran not found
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
export async function updateVeteranBus(req, res) {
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
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error('Failed to get veteran for update');
        }

        const doc = await getResponse.json();

        // Verify this is a veteran document
        if (doc.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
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
            throw new Error(stableDatabaseError('Failed to update veteran bus', data, updateResponse.status));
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
        console.error('Error updating veteran bus:', error);
        res.status(500).json({ error: error.message });
    }
}

const VALID_VETERAN_APPAREL_SHIRT_SIZES = [
    'None', 'WXS', 'WS', 'WM', 'WL', 'WXL', 'W2XL', 'W3XL', 'W4XL', 'W5XL',
    'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'
];
const VALID_VETERAN_APPAREL_JACKET_SIZES = ['None', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
const HOME_DESTINATION_REGEX = /^[a-zA-Z0-9 ]{0,30}$/;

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

async function patchVeteranField(req, res, config) {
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
                return res.status(404).json({ error: 'Veteran not found' });
            }
            throw new Error('Failed to get veteran for update');
        }
        const doc = await getResponse.json();
        if (doc.type !== 'Veteran') {
            return res.status(400).json({ error: 'Document is not a veteran record' });
        }

        const oldValue = getNestedValue(doc, config.docPath);
        setNestedValue(doc, config.docPath, value);

        const userName = req.user.firstName + ' ' + req.user.lastName;
        const timestamp = new Date().toISOString().split('.')[0] + 'Z';
        const historyPath = config.historyPath;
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
        console.error(`Error updating veteran ${config.errorLabel}:`, error);
        return res.status(500).json({ error: error.message });
    }
}

/**
 * @swagger
 * /veterans/{id}/mail-call-received:
 *   patch:
 *     summary: Update whether a veteran mail call was received
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranMailCallReceived(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'mail_call.received',
        responseField: 'mail_call_received',
        historyPath: 'call.history',
        historyLabel: 'mail call received',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update veteran mail call received',
        errorLabel: 'mail call received'
    });
}

/**
 * @swagger
 * /veterans/{id}/mail-call-adopt:
 *   patch:
 *     summary: Update whether a veteran mail call was adopted
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranMailCallAdopt(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'mail_call.adopt',
        responseField: 'mail_call_adopt',
        historyPath: 'call.history',
        historyLabel: 'mail call adopt',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update veteran mail call adopt',
        errorLabel: 'mail call adopt'
    });
}

/**
 * @swagger
 * /veterans/{id}/mail-call-notes:
 *   patch:
 *     summary: Update veteran mail call notes
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranMailCallNotes(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'mail_call.notes',
        responseField: 'mail_call_notes',
        historyPath: 'call.history',
        historyLabel: 'mail call notes',
        validate: (value) => typeof value === 'string',
        validationMessage: 'value must be a string',
        saveError: 'Failed to update veteran mail call notes',
        errorLabel: 'mail call notes'
    });
}

/**
 * @swagger
 * /veterans/{id}/medical-form:
 *   patch:
 *     summary: Update the veteran medical-form-received indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranMedicalForm(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'medical.form',
        responseField: 'medical_form',
        historyPath: 'flight.history',
        historyLabel: 'medical form received',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update veteran medical form',
        errorLabel: 'medical form'
    });
}

/**
 * @swagger
 * /veterans/{id}/medical-review:
 *   patch:
 *     summary: Update the veteran medical-review indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranMedicalReview(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'medical.review',
        responseField: 'medical_review',
        historyPath: 'flight.history',
        historyLabel: 'medical review',
        validate: (value) => typeof value === 'string',
        validationMessage: 'value must be a string',
        saveError: 'Failed to update veteran medical review',
        errorLabel: 'medical review'
    });
}

/**
 * @swagger
 * /veterans/{id}/vaccinated:
 *   patch:
 *     summary: Update the veteran vaccinated indicator
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranVaccinated(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'flight.vaccinated',
        responseField: 'flight_vaccinated',
        historyPath: 'flight.history',
        historyLabel: 'vaccinated',
        validate: (value) => typeof value === 'boolean',
        validationMessage: 'value must be a boolean',
        saveError: 'Failed to update veteran vaccinated',
        errorLabel: 'vaccinated'
    });
}

/**
 * @swagger
 * /veterans/{id}/homecoming-destination:
 *   patch:
 *     summary: Update a veteran homecoming destination
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranHomecomingDestination(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'homecoming.destination',
        responseField: 'homecoming_destination',
        historyPath: 'flight.history',
        historyLabel: 'homecoming destination',
        validate: (value) => typeof value === 'string' && HOME_DESTINATION_REGEX.test(value),
        validationMessage: 'value must be an alphanumeric string up to 30 characters',
        saveError: 'Failed to update veteran homecoming destination',
        errorLabel: 'homecoming destination'
    });
}

/**
 * @swagger
 * /veterans/{id}/apparel-shirt-size:
 *   patch:
 *     summary: Update a veteran apparel shirt size
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranApparelShirtSize(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'apparel.shirt_size',
        responseField: 'apparel_shirt_size',
        historyPath: 'flight.history',
        historyLabel: 'apparel shirt size',
        validate: (value) => typeof value === 'string' && VALID_VETERAN_APPAREL_SHIRT_SIZES.includes(value),
        validationMessage: 'invalid apparel shirt size',
        saveError: 'Failed to update veteran apparel shirt size',
        errorLabel: 'apparel shirt size'
    });
}

/**
 * @swagger
 * /veterans/{id}/apparel-jacket-size:
 *   patch:
 *     summary: Update a veteran apparel jacket size
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranApparelJacketSize(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'apparel.jacket_size',
        responseField: 'apparel_jacket_size',
        historyPath: 'flight.history',
        historyLabel: 'apparel jacket size',
        validate: (value) => typeof value === 'string' && VALID_VETERAN_APPAREL_JACKET_SIZES.includes(value),
        validationMessage: 'invalid apparel jacket size',
        saveError: 'Failed to update veteran apparel jacket size',
        errorLabel: 'apparel jacket size'
    });
}

/**
 * @swagger
 * /veterans/{id}/apparel-notes:
 *   patch:
 *     summary: Update veteran apparel notes
 *     description: Patches one field on the record. Requires records:write.
 *     tags: [Veterans]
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
 *         description: Veteran not found
 *       503:
 *         description: Database session error
 */
export async function updateVeteranApparelNotes(req, res) {
    return patchVeteranField(req, res, {
        docPath: 'apparel.notes',
        responseField: 'apparel_notes',
        historyPath: 'flight.history',
        historyLabel: 'apparel notes',
        validate: (value) => typeof value === 'string',
        validationMessage: 'value must be a string',
        saveError: 'Failed to update veteran apparel notes',
        errorLabel: 'apparel notes'
    });
}