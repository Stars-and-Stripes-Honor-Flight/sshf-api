import { dbFetch, reviewDbFetch, getReviewDbConfig, DatabaseSessionError, stableDatabaseError } from '../utils/db.js';
import { buildCouchDocumentUrl, buildCouchDocumentUrlOrRespond } from '../utils/document_id.js';
import { REVIEW_APPLICATION_STATUSES } from '../models/review_application.js';
import { VeteranApplication } from '../models/veteran_application.js';
import { GuardianApplication } from '../models/guardian_application.js';
import { ReviewApplicationSummary } from '../models/review_application_summary.js';
import { ReviewListRequest } from '../models/review_list_request.js';
import { pageFromArray, splitLimitPlusOne, prefixRange } from '../models/paged_response.js';
import {
    lastNameMatchKeyFromReviewDoc,
    phoneMatchKeysFromReviewDoc,
    rankPossibleMatches
} from '../models/possible_match_score.js';

const REVIEW_VIEW_PATH = '_design/hf-app-review/_view/new_apps';
const REVIEW_VIEW_APPS_BY_STATUS_TYPE = '_design/hf-app-review/_view/apps_by_status_type';
const REVIEW_VIEW_APPS_BY_STATUS_LAST_NAME = '_design/hf-app-review/_view/apps_by_status_last_name';
const VIEW_SAFETY_LIMIT = 10000;
const COUNTS_ERROR = 'Failed to count applications';

const APPLICATION_TYPE_ERROR = 'Application type must be VeteranApp or GuardianApp';
const NOT_FOUND_ERROR = 'Application not found';
const NOT_REVIEW_APP_ERROR = 'Document is not a review application';
const USE_ACCEPT_ERROR = 'Use the accept endpoint to accept an application';
const INVALID_STATUS_ERROR = 'Invalid application status';
const ALREADY_MODIFIED_ERROR = 'Application was already copied and has since been modified in the logistics database';

function reviewDbBase() {
    const { url, name } = getReviewDbConfig();
    return `${url}/${name}`;
}

function mainDbBase() {
    return `${process.env.DB_URL}/${process.env.DB_NAME}`;
}

function couchUrlForLog(url) {
    try {
        const parsed = new URL(url);
        parsed.password = '';
        parsed.username = '';
        parsed.search = '';
        return parsed.toString();
    } catch {
        return String(url).replace(/\/\/[^@/]+@/, '//').replace(/\?.*$/, '');
    }
}

function applicationClassFor(type) {
    if (type === 'VeteranApp') {
        return VeteranApplication;
    }
    if (type === 'GuardianApp') {
        return GuardianApplication;
    }
    return null;
}

function handleError(res, error, context) {
    if (error instanceof DatabaseSessionError) {
        console.error('Database session error:', error.message);
        return res.status(503).json({ error: error.message });
    }
    if (error.message && error.message.includes('Validation failed')) {
        return res.status(400).json({ error: error.message });
    }
    console.error(`Error ${context}:`, error);
    return res.status(500).json({ error: error.message });
}

async function readErrorReason(response, fallback) {
    try {
        const data = await response.json();
        return stableDatabaseError(fallback, data, response.status);
    } catch (parseError) {
        return fallback;
    }
}

/**
 * Load a review document by id. Returns `{ doc, ApplicationClass }` or sends
 * the appropriate 404/400 response and returns null.
 */
async function loadReviewDocument(req, res, docId) {
    const url = buildCouchDocumentUrlOrRespond(res, reviewDbBase(), docId);
    if (url === null) {
        return null;
    }
    const response = await reviewDbFetch(req, url);

    if (!response.ok) {
        if (response.status === 404) {
            res.status(404).json({ error: NOT_FOUND_ERROR });
            return null;
        }
        throw new Error('Failed to get review application');
    }

    const doc = await response.json();
    const ApplicationClass = applicationClassFor(doc.type);
    if (!ApplicationClass) {
        res.status(400).json({ error: NOT_REVIEW_APP_ERROR });
        return null;
    }

    return { doc, ApplicationClass };
}

export async function saveReviewDocument(req, docId, couchDoc) {
    const built = buildCouchDocumentUrl(reviewDbBase(), docId);
    if (built.error) {
        throw new Error(built.error);
    }
    const response = await reviewDbFetch(req, built.url, {
        method: 'PUT',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(couchDoc)
    });

    if (!response.ok) {
        throw new Error(await readErrorReason(response, 'Failed to update application'));
    }

    return response.json();
}

function reviewViewQuery(pairs) {
    return pairs
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
        .join('&');
}

function reviewViewUrl(viewPath, pairs) {
    const query = reviewViewQuery(pairs);
    return `${reviewDbBase()}/${viewPath}${query ? `?${query}` : ''}`;
}

async function queryReviewView(req, url) {
    const response = await reviewDbFetch(req, url);
    if (!response.ok) {
        throw new Error(await readErrorReason(response, 'Failed to list applications'));
    }
    return response.json();
}

function rowsToSummaries(rows) {
    return rows.map((row) => new ReviewApplicationSummary(row).toJSON());
}

function totalFromGroupedCount(data) {
    const rows = data?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
        return 0;
    }
    return rows[0].value ?? 0;
}

function sortLastNameRows(rows) {
    return rows.slice().sort((left, right) => {
        const leftDate = left.value?.appdate ?? '';
        const rightDate = right.value?.appdate ?? '';
        if (leftDate === rightDate) {
            if (left.id === right.id) {
                return 0;
            }
            return left.id < right.id ? -1 : 1;
        }
        return leftDate < rightDate ? 1 : -1;
    });
}

function filterLastNameRows(rows, type) {
    if (!type) {
        return rows;
    }
    return rows.filter((row) => row.value?.type === type);
}

/**
 * @swagger
 * /review/applications:
 *   post:
 *     summary: Submit a new application for review (website intake)
 *     description: >
 *       Called by the hf_appcollector Cloud Function with the raw website form
 *       payload. Requires a Google-signed service-account ID token whose email is
 *       listed in REVIEW_INTAKE_SERVICE_ACCOUNTS. Legacy credential fields
 *       (cburi, cbusr, cbpwd) and full_message are stripped before storage. The
 *       application is stored with app_status "New". Intake is permissive: only
 *       `type` (VeteranApp or GuardianApp) is required; incomplete form payloads
 *       are stored as-is for reviewers to fix in the UI. Logistics model
 *       validation runs only on accept.
 *     tags: [Review Applications]
 *     security:
 *       - IntakeIdToken: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ReviewApplicationIntake'
 *     responses:
 *       201:
 *         description: Application stored for review
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplication'
 *       400:
 *         description: Invalid or missing application type (must be VeteranApp or GuardianApp)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       401:
 *         description: Missing or invalid intake token
 *       403:
 *         description: Service account not permitted
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function createReviewApplication(req, res) {
    try {
        const body = req.body || {};
        const ApplicationClass = applicationClassFor(body.type);
        if (!ApplicationClass) {
            return res.status(400).json({ error: APPLICATION_TYPE_ERROR });
        }

        const application = ApplicationClass.fromIntakePayload(body);

        const response = await reviewDbFetch(req, reviewDbBase(), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(application.toCouchDoc())
        });

        if (!response.ok) {
            throw new Error(await readErrorReason(response, 'Failed to create application'));
        }

        const data = await response.json();
        application._id = data.id;
        application._rev = data.rev;

        res.status(201).json(application.toJSON());
    } catch (error) {
        handleError(res, error, 'creating review application');
    }
}

/**
 * @swagger
 * /review/applications:
 *   get:
 *     summary: List applications awaiting review
 *     description: >
 *       Returns applications in the given review status, newest first by default.
 *       Without type or lastname filters, rows come from hf-app-review/new_apps
 *       with CouchDB skip/limit paging (the view reads one row beyond the page
 *       size to detect has_more). With type set and no last-name filter, rows
 *       come from apps_by_status_type. With a non-empty lastname prefix
 *       (apostrophes, periods, and spaces ignored; hyphens significant), rows
 *       come from apps_by_status_last_name, optional type is applied in the API,
 *       then results are sorted newest first and paged in memory. total_rows is
 *       the exact match count before paging, not CouchDB total_rows.
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [New, Hold, Accepted, Rejected, Trash]
 *           default: New
 *         description: Application status to list
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 100
 *           default: 25
 *         description: Maximum number of rows to return (clamped to 1-100; non-numeric or below 1 use the default 25)
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *           minimum: 0
 *           maximum: 10000
 *           default: 0
 *         description: Zero-based offset into the matching list (clamped to 0-10000)
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: [VeteranApp, GuardianApp]
 *         description: Optional application type filter
 *       - in: query
 *         name: lastname
 *         schema:
 *           type: string
 *         description: >
 *           Optional last-name prefix filter (case- and punctuation-insensitive;
 *           apostrophes, periods, and spaces are ignored; hyphens are significant)
 *     responses:
 *       200:
 *         description: Matching applications
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplicationList'
 *       400:
 *         description: Invalid application status or type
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
 *         description: Forbidden
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function listReviewApplications(req, res) {
    try {
        const request = new ReviewListRequest(req.query ?? {});
        const validation = request.validate();
        if (!validation.valid) {
            return res.status(400).json({ error: validation.error });
        }
        const plan = request.plan();
        const couchLimit = plan.limit + 1;

        if (plan.path === 'lastname') {
            const range = prefixRange(plan.lastnameKey);
            const url = reviewViewUrl(REVIEW_VIEW_APPS_BY_STATUS_LAST_NAME, [
                ['startkey', JSON.stringify([plan.status, range.startkey])],
                ['endkey', JSON.stringify([plan.status, range.endkey])],
                ['limit', VIEW_SAFETY_LIMIT]
            ]);
            const data = await queryReviewView(req, url);
            const viewRows = Array.isArray(data.rows) ? data.rows : [];
            if (viewRows.length >= VIEW_SAFETY_LIMIT) {
                console.warn(
                    `GET /review/applications read ${VIEW_SAFETY_LIMIT} rows from apps_by_status_last_name; results may be truncated`
                );
            }
            const filtered = sortLastNameRows(filterLastNameRows(viewRows, plan.type));
            const paged = pageFromArray(filtered, plan.offset, plan.limit);
            return res.status(200).json({
                rows: rowsToSummaries(paged.rows),
                total_rows: paged.total_rows,
                offset: paged.offset,
                has_more: paged.has_more
            });
        }

        if (plan.path === 'status-type') {
            const pagePairs = [
                ['reduce', 'false'],
                ['descending', 'true'],
                ['startkey', JSON.stringify([plan.status, plan.type, '9'])],
                ['endkey', JSON.stringify([plan.status, plan.type, '0'])],
                ['limit', couchLimit]
            ];
            if (plan.offset > 0) {
                pagePairs.push(['skip', plan.offset]);
            }
            const countUrl = reviewViewUrl(REVIEW_VIEW_APPS_BY_STATUS_TYPE, [
                ['reduce', 'true'],
                ['group_level', '2'],
                ['startkey', JSON.stringify([plan.status, plan.type])],
                ['endkey', JSON.stringify([plan.status, plan.type, {}])]
            ]);
            const pageData = await queryReviewView(req, reviewViewUrl(REVIEW_VIEW_APPS_BY_STATUS_TYPE, pagePairs));
            const countData = await queryReviewView(req, countUrl);
            const split = splitLimitPlusOne(pageData.rows || [], plan.limit);
            return res.status(200).json({
                rows: rowsToSummaries(split.rows),
                total_rows: totalFromGroupedCount(countData),
                offset: plan.offset,
                has_more: split.has_more
            });
        }

        const pagePairs = [
            ['startkey', JSON.stringify([plan.status, '9'])],
            ['endkey', JSON.stringify([plan.status, '0'])],
            ['descending', 'true'],
            ['limit', couchLimit]
        ];
        if (plan.offset > 0) {
            pagePairs.push(['skip', plan.offset]);
        }
        const countUrl = reviewViewUrl(REVIEW_VIEW_APPS_BY_STATUS_TYPE, [
            ['reduce', 'true'],
            ['group_level', '1'],
            ['startkey', JSON.stringify([plan.status])],
            ['endkey', JSON.stringify([plan.status, {}])]
        ]);
        const pageUrl = reviewViewUrl(REVIEW_VIEW_PATH, pagePairs);
        const pageData = await queryReviewView(req, pageUrl);
        const countData = await queryReviewView(req, countUrl);
        const split = splitLimitPlusOne(pageData.rows || [], plan.limit);
        return res.status(200).json({
            rows: rowsToSummaries(split.rows),
            total_rows: totalFromGroupedCount(countData),
            offset: plan.offset,
            has_more: split.has_more
        });
    } catch (error) {
        handleError(res, error, 'listing review applications');
    }
}

/**
 * @swagger
 * /review/applications/counts:
 *   get:
 *     summary: Count review applications by status and type
 *     description: >
 *       Returns zero-filled totals for every review status and application type
 *       using one grouped reduce query on apps_by_status_type. Query parameters
 *       are ignored.
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     responses:
 *       200:
 *         description: Application counts
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplicationCounts'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function listReviewApplicationCounts(req, res) {
    try {
        const url = reviewViewUrl(REVIEW_VIEW_APPS_BY_STATUS_TYPE, [
            ['reduce', 'true'],
            ['group_level', '2']
        ]);
        const response = await reviewDbFetch(req, url);
        if (!response.ok) {
            throw new Error(COUNTS_ERROR);
        }
        const data = await response.json();
        const counts = {};
        const byType = {};
        for (const status of REVIEW_APPLICATION_STATUSES) {
            counts[status] = 0;
            byType[status] = { VeteranApp: 0, GuardianApp: 0 };
        }
        for (const row of data?.rows || []) {
            const key = row?.key;
            if (!Array.isArray(key) || key.length !== 2) {
                continue;
            }
            const [status, type] = key;
            if (!REVIEW_APPLICATION_STATUSES.includes(status)) {
                continue;
            }
            if (type !== 'VeteranApp' && type !== 'GuardianApp') {
                continue;
            }
            const value = row.value ?? 0;
            byType[status][type] = value;
            counts[status] += value;
        }
        res.status(200).json({ counts, by_type: byType });
    } catch (error) {
        if (error instanceof DatabaseSessionError) {
            console.error('Database session error:', error.message);
            return res.status(503).json({ error: error.message });
        }
        console.error('Error counting review applications:', error);
        return res.status(500).json({ error: COUNTS_ERROR });
    }
}

/**
 * @swagger
 * /review/applications/{id}:
 *   get:
 *     summary: Retrieve an application under review
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Review application document ID
 *     responses:
 *       200:
 *         description: Normalized application
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplication'
 *       400:
 *         description: Invalid document id or document is not a review application
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Application not found
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function retrieveReviewApplication(req, res) {
    try {
        const loaded = await loadReviewDocument(req, res, req.params.id);
        if (!loaded) {
            return;
        }
        const { doc, ApplicationClass } = loaded;
        res.status(200).json(ApplicationClass.fromCouchDoc(doc).toJSON());
    } catch (error) {
        handleError(res, error, 'retrieving review application');
    }
}

/**
 * @swagger
 * /review/applications/{id}:
 *   put:
 *     summary: Edit an application under review
 *     description: >
 *       Replaces the editable (normalized) fields of the application. Submission
 *       metadata (date_time, ip_address, accepted_as_rev, created_*) is preserved
 *       and unknown legacy fields in the stored document are kept. Setting
 *       app_status to "Accepted" is rejected; use the accept endpoint instead.
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Review application document ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ReviewApplication'
 *     responses:
 *       200:
 *         description: Application updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplication'
 *       400:
 *         description: Invalid document id, validation failure, not a review application, or attempted accept via update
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
 *         description: Forbidden
 *       404:
 *         description: Application not found
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function updateReviewApplication(req, res) {
    try {
        const docId = req.params.id;
        const loaded = await loadReviewDocument(req, res, docId);
        if (!loaded) {
            return;
        }
        const { doc, ApplicationClass } = loaded;
        const current = ApplicationClass.fromCouchDoc(doc);
        const body = req.body || {};

        if (body.app_status === 'Accepted' && current.app_status !== 'Accepted') {
            return res.status(400).json({ error: USE_ACCEPT_ERROR });
        }

        const updated = new ApplicationClass({
            ...body,
            _id: docId,
            _rev: doc._rev,
            type: doc.type,
            app_status: body.app_status ?? current.app_status
        });

        // Preserve server-controlled submission fields
        updated.date_time = current.date_time;
        updated.app_date = current.app_date;
        updated.ip_address = current.ip_address;
        updated.accepted_as_rev = current.accepted_as_rev;
        updated.metadata.created_at = current.metadata.created_at;
        updated.metadata.created_by = current.metadata.created_by;

        updated.prepareForSave(req.user);
        updated.validate();

        const data = await saveReviewDocument(req, docId, updated.toCouchDoc(doc));
        updated._rev = data.rev;

        res.status(200).json(updated.toJSON());
    } catch (error) {
        handleError(res, error, 'updating review application');
    }
}

/**
 * @swagger
 * /review/applications/{id}/status:
 *   patch:
 *     summary: Set the review status of an application (Hold, Rejected, Trash, New)
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Review application document ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ReviewApplicationStatusUpdate'
 *     responses:
 *       200:
 *         description: Status updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplication'
 *       400:
 *         description: Invalid document id, invalid status, attempted accept via status endpoint, or not a review application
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
 *         description: Forbidden
 *       404:
 *         description: Application not found
 *       500:
 *         description: Server error
 *       503:
 *         description: Review database session unavailable
 */
export async function updateReviewApplicationStatus(req, res) {
    try {
        const body = req.body || {};
        if (!REVIEW_APPLICATION_STATUSES.includes(body.app_status)) {
            return res.status(400).json({ error: INVALID_STATUS_ERROR });
        }
        if (body.app_status === 'Accepted') {
            return res.status(400).json({ error: USE_ACCEPT_ERROR });
        }

        const docId = req.params.id;
        const loaded = await loadReviewDocument(req, res, docId);
        if (!loaded) {
            return;
        }
        const { doc, ApplicationClass } = loaded;
        const application = ApplicationClass.fromCouchDoc(doc);

        application.app_status = body.app_status;
        if (typeof body.app_status_note === 'string') {
            application.app_status_note = body.app_status_note;
        }
        application.prepareForSave(req.user);

        const data = await saveReviewDocument(req, docId, application.toCouchDoc(doc));
        application._rev = data.rev;

        res.status(200).json(application.toJSON());
    } catch (error) {
        handleError(res, error, 'updating review application status');
    }
}

/**
 * @swagger
 * /review/applications/{id}/accept:
 *   post:
 *     summary: Accept an application and copy it into the logistics database
 *     description: >
 *       Builds a Veteran or Guardian record from the application (using the
 *       standard models and validation) and writes it to the logistics database
 *       with the same document ID. If the application was accepted before, the
 *       logistics record is updated only when its revision still matches the
 *       revision recorded at the previous acceptance (accepted_as_rev); otherwise
 *       409 is returned and nothing is changed. On success the application is
 *       marked Accepted and accepted_as_rev is updated.
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:accept
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Review application document ID
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               app_status_note:
 *                 type: string
 *                 description: Optional reviewer note stored with the application
 *     responses:
 *       200:
 *         description: Application accepted and logistics record saved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ReviewApplicationAcceptResult'
 *       400:
 *         description: Invalid document id, logistics record validation failed (edit the application first), or not a review application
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
 *         description: Forbidden
 *       404:
 *         description: Application not found
 *       409:
 *         description: Logistics record was modified since the previous acceptance
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *       500:
 *         description: Server error
 *       503:
 *         description: Database session unavailable
 */
export async function acceptReviewApplication(req, res) {
    try {
        const docId = req.params.id;
        const loaded = await loadReviewDocument(req, res, docId);
        if (!loaded) {
            return;
        }
        const { doc, ApplicationClass } = loaded;
        const application = ApplicationClass.fromCouchDoc(doc);

        // Look for an existing logistics record with the same id
        // docId already passed loadReviewDocument's id check.
        const mainUrl = buildCouchDocumentUrl(mainDbBase(), docId).url;
        const existingResponse = await dbFetch(req, mainUrl);
        let existing = null;
        if (existingResponse.ok) {
            existing = await existingResponse.json();
        } else if (existingResponse.status !== 404) {
            throw new Error('Failed to check logistics database for existing record');
        }

        if (existing && existing._rev !== application.accepted_as_rev) {
            return res.status(409).json({ error: ALREADY_MODIFIED_ERROR });
        }

        const record = application.type === 'VeteranApp'
            ? application.toVeteran(existing, req.user)
            : application.toGuardian(existing, req.user);
        record.prepareForSave(req.user);
        record.validate();

        const recordBody = record.toJSON();
        if (!recordBody._rev) {
            delete recordBody._rev;
        }

        const saveResponse = await dbFetch(req, mainUrl, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(recordBody)
        });
        if (!saveResponse.ok) {
            throw new Error(await readErrorReason(saveResponse, 'Failed to save accepted application'));
        }
        const saved = await saveResponse.json();
        record._rev = saved.rev;

        // Mark the application as accepted and remember the logistics revision
        application.app_status = 'Accepted';
        application.accepted_as_rev = saved.rev;
        if (typeof req.body?.app_status_note === 'string') {
            application.app_status_note = req.body.app_status_note;
        }
        application.prepareForSave(req.user);

        const reviewSaved = await saveReviewDocument(req, docId, application.toCouchDoc(doc));
        application._rev = reviewSaved.rev;

        res.status(200).json({
            application: application.toJSON(),
            record: record.toJSON()
        });
    } catch (error) {
        handleError(res, error, 'accepting review application');
    }
}

const BASIC_MATCH_BY_LAST_NAME = '_design/basic/_view/match_by_last_name';
const BASIC_MATCH_BY_PHONE = '_design/basic/_view/match_by_phone';
const REVIEW_MATCH_BY_LAST_NAME = '_design/hf-app-review/_view/match_by_last_name';
const REVIEW_MATCH_BY_PHONE = '_design/hf-app-review/_view/match_by_phone';

async function readViewErrorBody(response) {
    if (typeof response.text === 'function') {
        return await response.text();
    }
    try {
        const data = await response.json();
        return JSON.stringify(data);
    } catch {
        return '';
    }
}

function enrichViewQueryError(baseFallback, bodyText) {
    if (!bodyText) {
        return baseFallback;
    }
    try {
        const body = JSON.parse(bodyText);
        if (typeof body?.reason === 'string' && body.reason.length > 0) {
            return `${baseFallback}: ${body.reason}`;
        }
        if (typeof body?.error === 'string' && body.error.length > 0) {
            return `${baseFallback}: ${body.error}`;
        }
    } catch {
        // non-JSON bodies use the status-only message
    }
    return baseFallback;
}

async function fetchMatchViewRows(req, fetchFn, databaseBase, dbName, viewPath, key) {
    const params = new URLSearchParams({
        include_docs: 'true',
        limit: '100',
        key: JSON.stringify(key)
    });
    const url = `${databaseBase}/${viewPath}?${params.toString()}`;
    const response = await fetchFn(req, url);
    if (!response.ok) {
        const status = response.status;
        const viewTarget = `${dbName}/${viewPath}`;
        const baseFallback = `Failed to query ${viewTarget} (${status})`;
        console.error('CouchDB match view query failed', {
            url: couchUrlForLog(url),
            status,
            view: viewTarget
        });
        const bodyText = await readViewErrorBody(response);
        const enriched = enrichViewQueryError(baseFallback, bodyText);
        const data = bodyText ? (() => {
            try {
                return JSON.parse(bodyText);
            } catch {
                return undefined;
            }
        })() : undefined;
        throw new Error(await readErrorReason(
            { ok: false, status, json: async () => data ?? {} },
            enriched
        ));
    }
    const data = await response.json();
    return Array.isArray(data.rows) ? data.rows : [];
}

/**
 * @swagger
 * /review/applications/{id}/possible-matches:
 *   get:
 *     summary: List probable duplicate matches for an application under review
 *     description: >
 *       Loads the review application and searches the logistics and review
 *       databases by last name and phone using the match_by_last_name and
 *       match_by_phone views (up to 100 CouchDB rows per view key; additional
 *       candidates with the same key are not loaded). Returns scored matches at
 *       or above MATCH_PROMPT_THRESHOLD (default 50). Query parameters are ignored.
 *     tags: [Review Applications]
 *     security:
 *       - GoogleAuth: []
 *     x-required-permission: applications:review
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Review application document ID
 *     responses:
 *       200:
 *         description: Ranked possible matches
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PossibleMatches'
 *       400:
 *         description: Invalid document id or document is not a review application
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
 *         description: Forbidden
 *       404:
 *         description: Application not found
 *       500:
 *         description: Server error
 *       503:
 *         description: Database session unavailable
 */
export async function listPossibleMatches(req, res) {
    try {
        const docId = req.params.id;
        const loaded = await loadReviewDocument(req, res, docId);
        if (!loaded) {
            return;
        }
        const { doc } = loaded;

        const lastNameKey = lastNameMatchKeyFromReviewDoc(doc);
        const phoneKeys = phoneMatchKeysFromReviewDoc(doc);

        if (!lastNameKey && phoneKeys.length === 0) {
            const empty = rankPossibleMatches(doc, [], { env: process.env });
            return res.status(200).json(empty);
        }

        const reviewDbName = getReviewDbConfig().name;
        const mainDbName = process.env.DB_NAME;
        const queryPlans = [];
        if (lastNameKey) {
            queryPlans.push(
                { source: 'main', fetch: dbFetch, base: mainDbBase(), dbName: mainDbName, viewPath: BASIC_MATCH_BY_LAST_NAME, key: lastNameKey },
                { source: 'review', fetch: reviewDbFetch, base: reviewDbBase(), dbName: reviewDbName, viewPath: REVIEW_MATCH_BY_LAST_NAME, key: lastNameKey }
            );
        }
        for (const phoneKey of phoneKeys) {
            queryPlans.push(
                { source: 'main', fetch: dbFetch, base: mainDbBase(), dbName: mainDbName, viewPath: BASIC_MATCH_BY_PHONE, key: phoneKey },
                { source: 'review', fetch: reviewDbFetch, base: reviewDbBase(), dbName: reviewDbName, viewPath: REVIEW_MATCH_BY_PHONE, key: phoneKey }
            );
        }

        const rowGroups = await Promise.all(
            queryPlans.map((plan) => fetchMatchViewRows(
                req,
                plan.fetch,
                plan.base,
                plan.dbName,
                plan.viewPath,
                plan.key
            ))
        );

        const seen = new Set();
        const candidates = [];
        for (let index = 0; index < queryPlans.length; index += 1) {
            const plan = queryPlans[index];
            for (const row of rowGroups[index]) {
                if (!row.doc || !row.id) {
                    continue;
                }
                if (row.doc._deleted === true) {
                    continue;
                }
                if (plan.source === 'review' && row.id === docId) {
                    continue;
                }
                const dedupeKey = `${plan.source}:${row.id}`;
                if (seen.has(dedupeKey)) {
                    continue;
                }
                seen.add(dedupeKey);
                candidates.push({
                    source: plan.source,
                    id: row.id,
                    doc: row.doc
                });
            }
        }

        const body = rankPossibleMatches(doc, candidates, { env: process.env, limit: 10 });
        res.status(200).json(body);
    } catch (error) {
        handleError(res, error, 'listing possible matches');
    }
}
