import 'dotenv/config';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import cors from 'cors';
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { specs } from './swagger/swagger.js';
import { swaggerUiServe, swaggerUiSetup } from './swagger/swagger-ui.js';
import { dbSession, reviewDbSession } from './utils/db.js';
import { buildCorsOptions } from './utils/cors.js';
import { authenticateIntake } from './utils/intake_auth.js';
import { requirePermission, requireAccess, assertGroupAuthorizationConfigured } from './utils/auth.js';
import { ensureAuthorizationGroupsExist, resolveAuthorizationGroups } from './utils/groups.js';
import { ROUTE_PERMISSIONS, listConfiguredGroupEntries, startupWarnings } from './utils/permissions.js';
import { createMembershipCache } from './utils/membership_cache.js';
import { createUserCache } from './utils/user_cache.js';
import { createAuthenticator } from './utils/authenticate.js';
import {
    baseLimiterOptions,
    readAiRateLimitConfig,
    readFullExportRateLimitConfig,
    readRateLimitConfig,
    userRateLimitKey,
    withUserRateLimit
} from './utils/rate_limit.js';
import { isDirectRun } from './utils/direct_run.js';

// Import route handlers
import { getUserPermissions } from './routes/user.js';
import { getSearch } from './routes/search.js';
import { getSearchCatalog, postStructuredSearch } from './routes/search-structured.js';
import { postSearchInterpret } from './routes/search-ai.js';
import {
    postHelpAsk,
    getHelpDocs,
    getHelpDoc,
    getHelpAsset,
    setDefaultHelpDocs
} from './routes/help.js';
import { loadHelpDocs, DEFAULT_HELP_DOCS_DIR } from './models/help_docs.js';
import { postQuery } from './routes/query.js';
import { createDocument, retrieveDocument, updateDocument, deleteDocument, listDocumentRevisions, diffDocument } from './routes/docs.js';
import {
    createVeteran,
    retrieveVeteran,
    updateVeteran,
    deleteVeteran,
    searchUnpairedVeterans,
    updateVeteranSeat,
    updateVeteranBus,
    updateVeteranMailCallReceived,
    updateVeteranMailCallAdopt,
    updateVeteranMailCallNotes,
    updateVeteranMedicalForm,
    updateVeteranMedicalReview,
    updateVeteranVaccinated,
    updateVeteranHomecomingDestination,
    updateVeteranApparelShirtSize,
    updateVeteranApparelJacketSize,
    updateVeteranApparelNotes
} from './routes/veterans.js';
import {
    createGuardian,
    retrieveGuardian,
    updateGuardian,
    deleteGuardian,
    updateGuardianSeat,
    updateGuardianBus,
    updateGuardianTrainingNotes,
    updateGuardianTrainingComplete,
    updateGuardianWaiver,
    updateGuardianTrainingSeeDoc,
    updateGuardianVaccinated,
    updateGuardianMedicalForm,
    updateGuardianPaid,
    updateGuardianBooksOrdered,
    updateGuardianApparelShirtSize,
    updateGuardianApparelJacketSize,
    updateGuardianApparelNotes
} from './routes/guardians.js';
import { listFlights, createFlight, retrieveFlight, updateFlight } from './routes/flights.js';
import { getFlightAssignments, addVeteransToFlight } from './routes/flight-assignments.js';
import { completeFlight, activateFutureStatus } from './routes/flight-status.js';
import { getFlightDetail } from './routes/flight-detail.js';
import { getDashboard } from './routes/dashboard.js';
import { getWaitlist } from './routes/waitlist.js';
import { getWaitlistVeteranGroups } from './routes/waitlist-veteran-groups.js';
import { getRecentActivity } from './routes/recent-activity.js';
import {
    exportFlightCsv,
    exportCallCenterFollowUpCsv,
    exportTourLeadCsv,
    exportFullData
} from './routes/exports.js';
import { listReports, runReport } from './routes/reports.js';
import {
    createReviewApplication,
    listReviewApplications,
    listReviewApplicationCounts,
    retrieveReviewApplication,
    updateReviewApplication,
    updateReviewApplicationStatus,
    acceptReviewApplication,
    listPossibleMatches
} from './routes/review-applications.js';

const app = express();
const port = 8080;

app.set('trust proxy', 1);

// Enable CORS for all routes with specific options
app.use(cors(buildCorsOptions()));

const rl = readRateLimitConfig();
if (!rl.disabled) {
    app.use(rateLimit({
        ...baseLimiterOptions(rl, 'auth-failure'),
        windowMs: rl.authFailure.windowMs,
        limit: rl.authFailure.max,
        skipSuccessfulRequests: true,
        requestWasSuccessful: (_req, res) => res.statusCode !== 401
    }));
    if (rl.flood) {
        app.use(rateLimit({
            ...baseLimiterOptions(rl, 'ip-flood'),
            windowMs: rl.flood.windowMs,
            limit: rl.flood.max
        }));
    }
}

// Successful authentications are cached for up to 15 minutes (see utils/user_cache.js).
// A negative group membership shortens that entry to about 2 minutes. Keys are
// SHA-256 hashes of the bearer token, expired entries are swept on access, and
// the map is capped at USER_CACHE_MAX_ENTRIES.
const userCache = createUserCache();
const membershipCache = createMembershipCache();

/**
 * Resolve direct or nested membership in every configured AUTHZ_ROLE_*_GROUPS
 * email with members.hasMember. The membership cache is per process and is
 * not a substitute for the token-keyed sign-in cache.
 */
export function resolveRequestGroupMemberships(userData) {
    const entries = listConfiguredGroupEntries();
    const groupEnvVars = {};
    for (const entry of entries) {
        groupEnvVars[entry.email] = entry.envVar;
    }
    return resolveAuthorizationGroups(
        userData,
        entries.map((entry) => entry.email),
        { membershipCache, groupEnvVars }
    );
}

// Client used only to introspect incoming access tokens (validate audience)
const tokenInfoClient = new OAuth2Client();

export async function getUserInfo(token) {
    const oauth2Client = new google.auth.OAuth2();
    oauth2Client.setCredentials({ access_token: token });
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const userResponse = await oauth2.userinfo.get();
    if (!userResponse.data) {
        throw new Error('Failed to fetch user info');
    }
    return userResponse.data;
}

// Middleware to authenticate Google users. On Cloud Run, Directory outages
// return 503 (see utils/authenticate.js) and are not cached as an empty role
// list. Local runs continue with no roles when Directory credentials fail.
// Configured role groups are checked with members.hasMember so nested members
// are resolved. Protected routes then require the permission in
// ROUTE_PERMISSIONS. GET /user/permissions stays auth-only.
const verifyGoogleUser = createAuthenticator({
    getTokenInfo: (token) => tokenInfoClient.getTokenInfo(token),
    getUserInfo,
    getGroupMemberships: resolveRequestGroupMemberships,
    cache: userCache
});

let authenticate = verifyGoogleUser;
if (!rl.disabled) {
    const userLimiter = rateLimit({
        ...baseLimiterOptions(rl, 'user'),
        windowMs: rl.user.windowMs,
        limit: rl.user.max,
        keyGenerator: (req) => userRateLimitKey(req)
    });
    authenticate = withUserRateLimit(verifyGoogleUser, userLimiter);
}

const aiRl = readAiRateLimitConfig();
const aiRateLimiter = aiRl.disabled
    ? (_req, _res, next) => next()
    : rateLimit({
        ...baseLimiterOptions(aiRl, 'ai'),
        windowMs: aiRl.windowMs,
        limit: aiRl.max,
        keyGenerator: (req) => userRateLimitKey(req)
    });

const fullExportRl = readFullExportRateLimitConfig();
const fullExportRateLimiter = fullExportRl.disabled
    ? (_req, _res, next) => next()
    : rateLimit({
        ...baseLimiterOptions(fullExportRl, 'full-export'),
        windowMs: fullExportRl.windowMs,
        limit: fullExportRl.max,
        keyGenerator: (req) => userRateLimitKey(req)
    });

function requireRoutePermission(method, path) {
    const permissions = ROUTE_PERMISSIONS[`${method} ${path}`];
    if (!permissions || permissions.length === 0) {
        throw new Error(`ROUTE_PERMISSIONS has no entry for ${method} ${path}`);
    }
    return requirePermission(...permissions);
}

// Route definitions
app.get('/user/permissions', authenticate, getUserPermissions);
app.get("/search", authenticate, requireRoutePermission('GET', '/search'), dbSession, getSearch);
app.get('/search/catalog', authenticate, requireRoutePermission('GET', '/search/catalog'), getSearchCatalog);
app.use(express.json()); // for parsing application/json

app.post('/help/ask', authenticate, requireAccess(), aiRateLimiter, postHelpAsk);
app.get('/help/docs', authenticate, requireAccess(), getHelpDocs);
app.get('/help/docs/:slug', authenticate, requireAccess(), getHelpDoc);
app.get('/help/assets/:file', authenticate, requireAccess(), getHelpAsset);

app.post('/search/structured', authenticate, requireRoutePermission('POST', '/search/structured'), dbSession, postStructuredSearch);
app.post('/search/interpret', authenticate, requireRoutePermission('POST', '/search/interpret'), aiRateLimiter, postSearchInterpret);
app.post("/query", authenticate, requireRoutePermission('POST', '/query'), dbSession, postQuery);

// Generic document routes
app.get("/docs/:id/revisions", authenticate, requireRoutePermission('GET', '/docs/:id/revisions'), dbSession, listDocumentRevisions);
app.get("/docs/:id/diff", authenticate, requireRoutePermission('GET', '/docs/:id/diff'), dbSession, diffDocument);
app.post("/docs", authenticate, requireRoutePermission('POST', '/docs'), dbSession, createDocument);
app.get("/docs/:id", authenticate, requireRoutePermission('GET', '/docs/:id'), dbSession, retrieveDocument);
app.put("/docs/:id", authenticate, requireRoutePermission('PUT', '/docs/:id'), dbSession, updateDocument);
app.delete("/docs/:id", authenticate, requireRoutePermission('DELETE', '/docs/:id'), dbSession, deleteDocument);

// Veteran-specific routes
app.post("/veterans", authenticate, requireRoutePermission('POST', '/veterans'), dbSession, createVeteran);
app.get("/veterans/search", authenticate, requireRoutePermission('GET', '/veterans/search'), dbSession, searchUnpairedVeterans);
app.get("/veterans/:id", authenticate, requireRoutePermission('GET', '/veterans/:id'), dbSession, retrieveVeteran);
app.put("/veterans/:id", authenticate, requireRoutePermission('PUT', '/veterans/:id'), dbSession, updateVeteran);
app.patch("/veterans/:id/seat", authenticate, requireRoutePermission('PATCH', '/veterans/:id/seat'), dbSession, updateVeteranSeat);
app.patch("/veterans/:id/bus", authenticate, requireRoutePermission('PATCH', '/veterans/:id/bus'), dbSession, updateVeteranBus);
app.patch("/veterans/:id/mail-call-received", authenticate, requireRoutePermission('PATCH', '/veterans/:id/mail-call-received'), dbSession, updateVeteranMailCallReceived);
app.patch("/veterans/:id/mail-call-adopt", authenticate, requireRoutePermission('PATCH', '/veterans/:id/mail-call-adopt'), dbSession, updateVeteranMailCallAdopt);
app.patch("/veterans/:id/mail-call-notes", authenticate, requireRoutePermission('PATCH', '/veterans/:id/mail-call-notes'), dbSession, updateVeteranMailCallNotes);
app.patch("/veterans/:id/medical-form", authenticate, requireRoutePermission('PATCH', '/veterans/:id/medical-form'), dbSession, updateVeteranMedicalForm);
app.patch("/veterans/:id/medical-review", authenticate, requireRoutePermission('PATCH', '/veterans/:id/medical-review'), dbSession, updateVeteranMedicalReview);
app.patch("/veterans/:id/vaccinated", authenticate, requireRoutePermission('PATCH', '/veterans/:id/vaccinated'), dbSession, updateVeteranVaccinated);
app.patch("/veterans/:id/homecoming-destination", authenticate, requireRoutePermission('PATCH', '/veterans/:id/homecoming-destination'), dbSession, updateVeteranHomecomingDestination);
app.patch("/veterans/:id/apparel-shirt-size", authenticate, requireRoutePermission('PATCH', '/veterans/:id/apparel-shirt-size'), dbSession, updateVeteranApparelShirtSize);
app.patch("/veterans/:id/apparel-jacket-size", authenticate, requireRoutePermission('PATCH', '/veterans/:id/apparel-jacket-size'), dbSession, updateVeteranApparelJacketSize);
app.patch("/veterans/:id/apparel-notes", authenticate, requireRoutePermission('PATCH', '/veterans/:id/apparel-notes'), dbSession, updateVeteranApparelNotes);
app.delete("/veterans/:id", authenticate, requireRoutePermission('DELETE', '/veterans/:id'), dbSession, deleteVeteran);

// Guardian-specific routes
app.post("/guardians", authenticate, requireRoutePermission('POST', '/guardians'), dbSession, createGuardian);
app.get("/guardians/:id", authenticate, requireRoutePermission('GET', '/guardians/:id'), dbSession, retrieveGuardian);
app.put("/guardians/:id", authenticate, requireRoutePermission('PUT', '/guardians/:id'), dbSession, updateGuardian);
app.patch("/guardians/:id/seat", authenticate, requireRoutePermission('PATCH', '/guardians/:id/seat'), dbSession, updateGuardianSeat);
app.patch("/guardians/:id/bus", authenticate, requireRoutePermission('PATCH', '/guardians/:id/bus'), dbSession, updateGuardianBus);
app.patch("/guardians/:id/training-notes", authenticate, requireRoutePermission('PATCH', '/guardians/:id/training-notes'), dbSession, updateGuardianTrainingNotes);
app.patch("/guardians/:id/training-complete", authenticate, requireRoutePermission('PATCH', '/guardians/:id/training-complete'), dbSession, updateGuardianTrainingComplete);
app.patch("/guardians/:id/waiver", authenticate, requireRoutePermission('PATCH', '/guardians/:id/waiver'), dbSession, updateGuardianWaiver);
app.patch("/guardians/:id/training-see-doc", authenticate, requireRoutePermission('PATCH', '/guardians/:id/training-see-doc'), dbSession, updateGuardianTrainingSeeDoc);
app.patch("/guardians/:id/vaccinated", authenticate, requireRoutePermission('PATCH', '/guardians/:id/vaccinated'), dbSession, updateGuardianVaccinated);
app.patch("/guardians/:id/medical-form", authenticate, requireRoutePermission('PATCH', '/guardians/:id/medical-form'), dbSession, updateGuardianMedicalForm);
app.patch("/guardians/:id/paid", authenticate, requireRoutePermission('PATCH', '/guardians/:id/paid'), dbSession, updateGuardianPaid);
app.patch("/guardians/:id/books-ordered", authenticate, requireRoutePermission('PATCH', '/guardians/:id/books-ordered'), dbSession, updateGuardianBooksOrdered);
app.patch("/guardians/:id/apparel-shirt-size", authenticate, requireRoutePermission('PATCH', '/guardians/:id/apparel-shirt-size'), dbSession, updateGuardianApparelShirtSize);
app.patch("/guardians/:id/apparel-jacket-size", authenticate, requireRoutePermission('PATCH', '/guardians/:id/apparel-jacket-size'), dbSession, updateGuardianApparelJacketSize);
app.patch("/guardians/:id/apparel-notes", authenticate, requireRoutePermission('PATCH', '/guardians/:id/apparel-notes'), dbSession, updateGuardianApparelNotes);
app.delete("/guardians/:id", authenticate, requireRoutePermission('DELETE', '/guardians/:id'), dbSession, deleteGuardian);

// Flight-specific routes
app.get("/flights", authenticate, requireRoutePermission('GET', '/flights'), dbSession, listFlights);
app.post("/flights", authenticate, requireRoutePermission('POST', '/flights'), dbSession, createFlight);
app.get("/flights/:id", authenticate, requireRoutePermission('GET', '/flights/:id'), dbSession, retrieveFlight);
app.put("/flights/:id", authenticate, requireRoutePermission('PUT', '/flights/:id'), dbSession, updateFlight);
app.post("/flights/:id/complete", authenticate, requireRoutePermission('POST', '/flights/:id/complete'), dbSession, completeFlight);
app.post("/flights/future-status/activate", authenticate, requireRoutePermission('POST', '/flights/future-status/activate'), dbSession, activateFutureStatus);

// Flight assignment routes
app.get("/flights/:id/assignments", authenticate, requireRoutePermission('GET', '/flights/:id/assignments'), dbSession, getFlightAssignments);
app.post("/flights/:id/assignments", authenticate, requireRoutePermission('POST', '/flights/:id/assignments'), dbSession, addVeteransToFlight);

// Flight detail routes
app.get("/flights/:id/detail", authenticate, requireRoutePermission('GET', '/flights/:id/detail'), dbSession, getFlightDetail);

// Dashboard route
app.get("/dashboard", authenticate, requireRoutePermission('GET', '/dashboard'), dbSession, getDashboard);

// Waitlist routes
app.get("/waitlist", authenticate, requireRoutePermission('GET', '/waitlist'), dbSession, getWaitlist);
app.get("/waitlist/veteran-groups", authenticate, requireRoutePermission('GET', '/waitlist/veteran-groups'), dbSession, getWaitlistVeteranGroups);

// Recent Activity routes
app.get("/recent-activity", authenticate, requireRoutePermission('GET', '/recent-activity'), dbSession, getRecentActivity);

// Export routes
app.get("/exports/flight", authenticate, requireRoutePermission('GET', '/exports/flight'), dbSession, exportFlightCsv);
app.get("/exports/callcenterfollowup", authenticate, requireRoutePermission('GET', '/exports/callcenterfollowup'), dbSession, exportCallCenterFollowUpCsv);
app.get("/exports/tourlead", authenticate, requireRoutePermission('GET', '/exports/tourlead'), dbSession, exportTourLeadCsv);
app.post('/exports/full', authenticate, requireRoutePermission('POST', '/exports/full'), fullExportRateLimiter, dbSession, exportFullData);

app.get("/reports", authenticate, requireRoutePermission('GET', '/reports'), listReports);
app.get("/reports/:id", authenticate, requireRoutePermission('GET', '/reports/:id'), dbSession, runReport);

// Application review routes (separate review database)
// Intake is called by the hf_appcollector Cloud Function with a service-account ID token.
app.post("/review/applications", authenticateIntake, reviewDbSession, createReviewApplication);
app.get("/review/applications", authenticate, requireRoutePermission('GET', '/review/applications'), reviewDbSession, listReviewApplications);
app.get("/review/applications/counts", authenticate, requireRoutePermission('GET', '/review/applications/counts'), reviewDbSession, listReviewApplicationCounts);
app.get("/review/applications/:id", authenticate, requireRoutePermission('GET', '/review/applications/:id'), reviewDbSession, retrieveReviewApplication);
app.get("/review/applications/:id/possible-matches", authenticate, requireRoutePermission('GET', '/review/applications/:id/possible-matches'), dbSession, reviewDbSession, listPossibleMatches);
app.put("/review/applications/:id", authenticate, requireRoutePermission('PUT', '/review/applications/:id'), reviewDbSession, updateReviewApplication);
app.patch("/review/applications/:id/status", authenticate, requireRoutePermission('PATCH', '/review/applications/:id/status'), reviewDbSession, updateReviewApplicationStatus);
// Accept copies into the logistics database, so it needs both database sessions.
app.post("/review/applications/:id/accept", authenticate, requireRoutePermission('POST', '/review/applications/:id/accept'), dbSession, reviewDbSession, acceptReviewApplication);

// Expose OpenAPI spec at custom endpoint
app.get('/openapi.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.send(specs);
});

app.use('/api-docs', swaggerUiServe, swaggerUiSetup);

// Cloud Run must not boot a revision with a missing FULL group, an unknown
// role variable, a malformed group email, AUTHZ_DEV_OVERRIDE_ROLES, or a
// configured group Directory cannot find. Local development (no K_SERVICE)
// warns and continues. The local override is never honored on Cloud Run.
/**
 * Load help docs before listening. Exits on failure when exit() is provided.
 * @param {{ docsDir?: string, exit?: (code: number) => void, listen?: Function }} [options]
 */
export async function validateHelpDocs(options = {}) {
    const docsDir = options.docsDir ?? DEFAULT_HELP_DOCS_DIR;
    const exitFn = options.exit ?? process.exit;
    try {
        const docs = loadHelpDocs({ docsDir });
        setDefaultHelpDocs(docs);
        return docs;
    } catch (error) {
        console.error(error?.message ?? error);
        exitFn(1);
        throw error;
    }
}

export async function validateGroupAuthorization(options = {}) {
    const env = options.env ?? process.env;
    for (const warning of startupWarnings(env)) {
        console.warn(warning);
    }
    try {
        assertGroupAuthorizationConfigured(env);
    } catch (error) {
        console.error(error.message);
        process.exit(1);
        return;
    }
    const entries = listConfiguredGroupEntries(env);
    if (entries.length === 0) {
        return;
    }
    try {
        await ensureAuthorizationGroupsExist(entries, { ...options, env });
    } catch (error) {
        if (typeof env.K_SERVICE === 'string' && env.K_SERVICE.trim() !== '') {
            console.error(error.message);
            process.exit(1);
            return;
        }
        console.warn(error.message);
    }
}

// Export the app for testing
export { app };

// Start the Express server only when this file is the process entry point.
// pathToFileURL matches import.meta.url on Windows (file:///C:/...) and Linux.
/* c8 ignore start */
if (isDirectRun(import.meta.url, process.argv[1])) {
    validateGroupAuthorization()
        .then(() => validateHelpDocs())
        .then(() => {
            app.listen(port, () => {
                console.log(`Server running at http://localhost:${port}`);
            });
        });
}
/* c8 ignore stop */
