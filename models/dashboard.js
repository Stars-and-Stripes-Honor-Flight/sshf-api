import { VET_TYPES } from './veteran.js';
import { isFlightCompleted } from '../utils/flight_guard.js';
import { dbFetch, stableDatabaseError } from '../utils/db.js';
import { readExactView } from '../utils/exact_view.js';

export const DASHBOARD_CACHE_TTL_MS = 60000;

const WAITLIST_STATUSES = new Set([
    'Active',
    'Future-Fall',
    'Future-Spring',
    'Future-PostRestriction'
]);

let cacheEntry = null;

/**
 * @returns {Record<string, number>}
 */
function zeroVeteranTypes() {
    return Object.fromEntries(VET_TYPES.map((type) => [type, 0]));
}

function dashboardNow(req) {
    return typeof req.dashboardNow === 'function' ? req.dashboardNow() : Date.now();
}

function isWaitlistVeteran(doc) {
    if (!doc || doc.type !== 'Veteran' || !doc.flight) {
        return false;
    }
    if (doc.flight.id !== 'None') {
        return false;
    }
    return WAITLIST_STATUSES.has(doc.flight.status);
}

function veteranTypeBucket(doc) {
    return doc.vet_type || 'WWII';
}

/**
 * @param {Array<{ doc?: object }>} rows
 * @returns {Record<string, number>}
 */
export function foldWaitlistCounts(rows) {
    const counts = zeroVeteranTypes();
    for (const row of rows) {
        const doc = row?.doc;
        if (!doc || !isWaitlistVeteran(doc)) {
            continue;
        }
        const bucket = veteranTypeBucket(doc);
        counts[bucket] = (counts[bucket] || 0) + 1;
    }
    return counts;
}

function isGuardianCrew(doc) {
    const position = doc.crew?.crew_position;
    return typeof position === 'string' && position.length > 0;
}

function emptyVeteranStats() {
    return { assigned: 0, confirmed: 0, seated: 0, mail_received: 0, medical_form: 0 };
}

function emptyGuardianStats() {
    return { assigned: 0, confirmed: 0, seated: 0, training_complete: 0, medical_form: 0 };
}

/**
 * @param {object} flightDoc
 * @param {Array<{ id?: string, doc?: object }>} rows
 */
export function summarizeFlight(flightDoc, rows) {
    const veterans = emptyVeteranStats();
    const guardians = emptyGuardianStats();
    const crew = emptyGuardianStats();
    const seen = new Set();

    for (const row of rows) {
        const doc = row?.doc;
        if (!doc) {
            continue;
        }
        const personId = doc._id || row.id;
        if (!personId || seen.has(personId)) {
            continue;
        }
        seen.add(personId);

        const flight = doc.flight || {};
        const confirmed = typeof flight.confirmed_date === 'string' && flight.confirmed_date.length > 0;
        const seated = typeof flight.seat === 'string' && flight.seat.length > 0;

        if (doc.type === 'Veteran') {
            veterans.assigned += 1;
            if (confirmed) {
                veterans.confirmed += 1;
            }
            if (seated) {
                veterans.seated += 1;
            }
            if (doc.mail_call?.received === true) {
                veterans.mail_received += 1;
            }
            if (doc.medical?.form === true) {
                veterans.medical_form += 1;
            }
        } else if (doc.type === 'Guardian') {
            const bucket = isGuardianCrew(doc) ? crew : guardians;
            bucket.assigned += 1;
            if (confirmed) {
                bucket.confirmed += 1;
            }
            if (seated) {
                bucket.seated += 1;
            }
            if (flight.training_complete === true) {
                bucket.training_complete += 1;
            }
            if (doc.medical?.form === true) {
                bucket.medical_form += 1;
            }
        }
    }

    const capacity = flightDoc.capacity ?? 0;
    const assignedTotal = veterans.assigned + guardians.assigned + crew.assigned;

    return {
        id: flightDoc._id,
        name: flightDoc.name,
        flight_date: flightDoc.flight_date,
        capacity,
        available_seats: capacity - assignedTotal,
        veterans,
        guardians,
        crew
    };
}

export function clearDashboardCache() {
    cacheEntry = null;
}

async function readView(req, url, failureMessage) {
    const response = await dbFetch(req, url, {
        headers: {
            'Content-Type': 'application/json'
        }
    });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(stableDatabaseError(failureMessage, data, response.status));
    }
    return data;
}

/**
 * @param {import('express').Request} req
 * @returns {Promise<object>}
 */
export async function buildDashboardBody(req) {
    const dbUrl = process.env.DB_URL;
    const dbName = process.env.DB_NAME;
    const now = dashboardNow(req);

    const waitlistUrl = `${dbUrl}/${dbName}/_design/basic/_view/waitlist_veterans?include_docs=true`;
    const waitlistData = await readView(req, waitlistUrl, 'Failed to retrieve waitlist veterans');

    const flightsUrl = `${dbUrl}/${dbName}/_design/basic/_view/flights?limit=500&include_docs=true&descending=true`;
    const flightsData = await readView(req, flightsUrl, 'Failed to retrieve flights');

    const openFlights = flightsData.rows
        .map((row) => row.doc || row.value || {})
        .filter((doc) => doc.type === 'Flight' && !isFlightCompleted(doc))
        .sort((left, right) => (left.flight_date || '').localeCompare(right.flight_date || ''));

    const flightSummaries = [];
    for (const flightDoc of openFlights) {
        const pairingRows = await readExactView(req, 'flight_pairings', flightDoc.name, {
            errorMessage: 'Failed to retrieve flight pairings'
        });
        flightSummaries.push(summarizeFlight(flightDoc, pairingRows));
    }

    return {
        generated_at: new Date(now).toISOString(),
        waitlist: {
            veterans: foldWaitlistCounts(waitlistData.rows)
        },
        flights: flightSummaries
    };
}

/**
 * @param {import('express').Request} req
 * @returns {Promise<object>}
 */
export async function getDashboardPayload(req) {
    const now = dashboardNow(req);
    if (cacheEntry && now - cacheEntry.builtAt < DASHBOARD_CACHE_TTL_MS) {
        return cacheEntry.body;
    }
    const body = await buildDashboardBody(req);
    cacheEntry = { body, builtAt: now };
    return body;
}