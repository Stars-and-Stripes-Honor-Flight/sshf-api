const FLIGHT_PACKET_SECTIONS = Object.freeze([
    { id: 'roster', title: 'Roster', type: 'roster' },
    { id: 'cell', title: 'Cell list', type: 'cell' },
    { id: 'crew', title: 'Crew', type: 'crew' }
]);

export const REPORT_DEFINITIONS = Object.freeze([
    Object.freeze({
        id: 'flight-packet',
        title: 'Flight packet',
        permission: 'exports:read',
        params: Object.freeze([Object.freeze({
            name: 'flightId',
            type: 'string',
            required: true
        })]),
        source: Object.freeze({
            design: 'basic',
            view: 'flight_pairings',
            includeDocs: true
        }),
        sections: FLIGHT_PACKET_SECTIONS
    })
]);

function definitionList(definitions) {
    return Array.isArray(definitions) && definitions.length > 0
        ? definitions
        : REPORT_DEFINITIONS;
}

function gateOpen(permissions) {
    return !Array.isArray(permissions) || permissions.length === 0;
}

function hasPermission(permissions, required) {
    if (gateOpen(permissions)) {
        return true;
    }
    return permissions.includes(required);
}

/**
 * @param {string[]|undefined} permissions
 * @param {object[]|undefined} definitions
 * @returns {object[]}
 */
export function visibleReports(permissions, definitions) {
    const held = Array.isArray(permissions) ? permissions : [];
    return definitionList(definitions)
        .filter((report) => hasPermission(held, report.permission))
        .map((report) => ({
            id: report.id,
            title: report.title,
            params: report.params.map((param) => ({ ...param }))
        }));
}

/**
 * @param {string} id
 * @param {object[]|undefined} definitions
 * @returns {object|null}
 */
export function getReport(id, definitions) {
    const list = definitionList(definitions);
    const found = list.find((report) => report.id === id);
    return found ? found : null;
}

export function canRunReport(userPermissions, report) {
    const held = Array.isArray(userPermissions) ? userPermissions : [];
    return hasPermission(held, report.permission);
}