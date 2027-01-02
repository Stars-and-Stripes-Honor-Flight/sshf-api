import { busLabel } from './bus_label.js';
import { buildSearchCatalog } from '../models/search_catalog.js';
import { REPORT_DEFINITIONS } from '../reports/registry.js';

const BUS_CODES = [
    'Alpha1', 'Alpha2', 'Alpha3', 'Alpha4', 'Alpha5',
    'Bravo1', 'Bravo2', 'Bravo3', 'Bravo4', 'Bravo5'
];

/**
 * Report titles the help prompt may mention for this caller.
 * @param {string[]|undefined|null} permissions
 * @returns {Array<{ id: string, title: string }>}
 */
export function visibleHelpReports(permissions) {
    if (!Array.isArray(permissions) || permissions.length === 0) {
        return [];
    }
    return REPORT_DEFINITIONS
        .filter((report) => permissions.includes(report.permission))
        .map((report) => ({ id: report.id, title: report.title }));
}

function busLegendBlock() {
    const lines = BUS_CODES.map((code) => `${code} = ${busLabel(code)}`);
    return `Bus legend (lanyard colors):\n${lines.join('\n')}`;
}

function catalogLabelBlock() {
    const catalog = buildSearchCatalog();
    const fields = Array.isArray(catalog?.fields) ? catalog.fields : [];
    const labels = fields
        .map((field) => (typeof field?.label === 'string' ? field.label.trim() : ''))
        .filter((label) => label.length > 0);
    return `Search field labels:\n${labels.join(', ')}`;
}

/**
 * Static facts shared by every help prompt (byte-identical for all users).
 * @returns {string}
 */
export function buildSharedHelpFacts() {
    return `${busLegendBlock()}\n\n${catalogLabelBlock()}`;
}