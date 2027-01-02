import { isLocalAuthorizationGateOpen } from './auth.js';

/**
 * sshf-ui route allowlist for help links and currentRoute grounding.
 * Labels are authoritative; the model returns routes only.
 */
export const HELP_ROUTES = Object.freeze([
    { route: '/dashboard', label: 'Dashboard', permission: 'records:read' },
    { route: '/search', label: 'Veterans & Guardians', permission: 'records:read' },
    { route: '/search-flights', label: 'Flights', permission: 'records:read' },
    { route: '/flights', label: 'Flights', permission: 'records:read' },
    { route: '/flights/details', label: 'Flight details', permission: 'records:read' },
    { route: '/waitlist', label: 'Waitlist', permission: 'records:read' },
    { route: '/recent-activity', label: 'Recent Activity', permission: 'records:read' },
    { route: '/reports', label: 'Reports', permission: 'exports:read' },
    { route: '/query', label: 'Ad-hoc Query', permission: 'records:read' },
    { route: '/review/applications', label: 'Application Review', permission: 'applications:review' },
    { route: '/help', label: 'Help', permission: null }
]);

const BY_ROUTE = new Map(HELP_ROUTES.map((entry) => [entry.route, entry]));

/**
 * @param {string} route
 * @returns {boolean}
 */
export function isHelpRouteAllowlisted(route) {
    return BY_ROUTE.has(route);
}

/**
 * @param {string} route
 * @returns {{ route: string, label: string, permission: string|null }|undefined}
 */
export function getHelpRoute(route) {
    return BY_ROUTE.get(route);
}

/**
 * @param {string[]|undefined} permissions
 * @returns {Array<{ route: string, label: string }>}
 */
export function helpRoutesForUser(permissions) {
    const held = Array.isArray(permissions) ? permissions : [];
    const openAll = held.length === 0 && isLocalAuthorizationGateOpen();
    return HELP_ROUTES
        .filter((entry) => {
            if (entry.permission === null) {
                return openAll || held.length > 0;
            }
            if (held.length === 0) {
                return openAll;
            }
            return held.includes(entry.permission);
        })
        .map((entry) => ({ route: entry.route, label: entry.label }));
}

/**
 * @param {string} route
 * @param {string[]|undefined} permissions
 * @returns {boolean}
 */
export function userMayOpenHelpRoute(route, permissions) {
    const entry = BY_ROUTE.get(route);
    if (!entry) {
        return false;
    }
    const held = Array.isArray(permissions) ? permissions : [];
    if (held.length === 0) {
        return isLocalAuthorizationGateOpen();
    }
    if (entry.permission === null) {
        return true;
    }
    return held.includes(entry.permission);
}