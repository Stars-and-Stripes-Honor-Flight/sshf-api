import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSsn } from '../utils/ssn_guard.js';

const CORE_CSV_COLUMNS = Object.freeze([
    '_id',
    '_rev',
    'type',
    'name.last',
    'name.first',
    'flight.id',
    'flight.status',
    'app_date'
]);

const BUS_COLOR_LEGEND = Object.freeze({
    1: 'Red',
    2: 'White',
    3: 'Blue',
    4: 'Green',
    5: 'Gold'
});

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

const pkg = JSON.parse(readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'),
    'utf8'
));
const DEFAULT_EXPORTER_VERSION = typeof pkg.version === 'string' ? pkg.version : '2.3.1';

/**
 * @param {object[]} docs
 * @returns {{ veterans: object[], guardians: object[], flights: object[], other: object[] }}
 */
export function partitionDocuments(docs) {
    const buckets = {
        veterans: [],
        guardians: [],
        flights: [],
        other: []
    };
    for (const doc of docs) {
        const type = doc?.type;
        if (type === 'Veteran') {
            buckets.veterans.push(doc);
        } else if (type === 'Guardian') {
            buckets.guardians.push(doc);
        } else if (type === 'Flight') {
            buckets.flights.push(doc);
        } else {
            buckets.other.push(doc);
        }
    }
    return buckets;
}

/**
 * @param {string[]} headers
 * @param {Record<string, unknown>[]} rows
 * @returns {string}
 */
export function serializeCsv(headers, rows) {
    const lines = [headers.map(escapeCsvField).join(',')];
    for (const row of rows) {
        const cells = headers.map((header) => formatCsvCell(row[header]));
        lines.push(cells.map(escapeCsvField).join(','));
    }
    return `${lines.join('\n')}\n`;
}

function formatCsvCell(value) {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'boolean') {
        return value ? 'true' : 'false';
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    if (typeof value === 'string') {
        if (FORMULA_PREFIX.test(value)) {
            return `'${value}`;
        }
        return value;
    }
    return String(value);
}

function escapeCsvField(text) {
    const value = String(text);
    if (/[",\n\r\t]/.test(value)) {
        return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
}

/**
 * @param {string[]} headers
 * @returns {string}
 */
export function serializeCsvHeaderLine(headers) {
    return headers.map(escapeCsvField).join(',');
}

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

export function collectHistoryAndPairings(doc, docType) {
    const clone = deepClone(doc);
    const historyRows = [];
    const pairingRows = [];
    const derivedCounts = {};

    function walk(obj, path) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return;
        }
        for (const [key, child] of Object.entries(obj)) {
            const childPath = path ? `${path}.${key}` : key;
            if (key === 'history' && path && Array.isArray(child)) {
                derivedCounts[`${path}.history_count`] = String(child.length);
                child.forEach((entry, index) => {
                    const row = {
                        parent_id: doc._id,
                        history_source: childPath,
                        entry_index: String(index)
                    };
                    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
                        for (const [field, val] of Object.entries(entry)) {
                            row[field] = val;
                        }
                    } else {
                        row.value = entry ?? '';
                    }
                    historyRows.push(row);
                });
                delete obj[key];
            } else if (
                docType === 'Guardian'
                && key === 'pairings'
                && path === 'veteran'
                && Array.isArray(child)
            ) {
                derivedCounts['veteran.pairings_count'] = String(child.length);
                child.forEach((pairing, index) => {
                    const row = {
                        guardian_id: doc._id,
                        pairing_index: String(index)
                    };
                    if (pairing && typeof pairing === 'object') {
                        for (const [field, val] of Object.entries(pairing)) {
                            row[field] = val;
                        }
                    }
                    pairingRows.push(row);
                });
                delete obj[key];
            } else if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
                walk(child, childPath);
            }
        }
    }

    walk(clone, '');
    return { clone, historyRows, pairingRows, derivedCounts };
}

export function flattenObject(value, prefix, out) {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        out[prefix] = value;
        return;
    }
    if (Array.isArray(value)) {
        out[prefix] = JSON.stringify(value);
        return;
    }
    if (typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            const path = prefix ? `${prefix}.${key}` : key;
            flattenObject(child, path, out);
        }
    }
}

export function orderHeaders(keys) {
    const set = new Set(keys);
    const core = CORE_CSV_COLUMNS.filter((name) => set.has(name));
    const rest = [...set].filter((name) => !CORE_CSV_COLUMNS.includes(name)).sort();
    return [...core, ...rest];
}

function buildChildCsv(rows, fixedHeaders) {
    const extra = new Set();
    for (const row of rows) {
        for (const key of Object.keys(row)) {
            if (!fixedHeaders.includes(key)) {
                extra.add(key);
            }
        }
    }
    const headers = [...fixedHeaders, ...[...extra].sort()];
    return { headers, csv: serializeCsv(headers, rows), records: rows.length };
}

function buildTypedCsv(docs, docType) {
    const flatRows = [];
    for (const doc of docs) {
        const { clone, derivedCounts } = collectHistoryAndPairings(doc, docType);
        const flat = {};
        flattenObject(clone, '', flat);
        Object.assign(flat, derivedCounts);
        flatRows.push(flat);
    }
    const headerSet = new Set();
    for (const row of flatRows) {
        for (const key of Object.keys(row)) {
            headerSet.add(key);
        }
    }
    const headers = orderHeaders(headerSet);
    return {
        headers,
        csv: serializeCsv(headers, flatRows),
        records: flatRows.length
    };
}

function collectDerivedColumnNames(files) {
    const derived = new Set();
    for (const [path, body] of Object.entries(files)) {
        if (!path.startsWith('csv/') || path.endsWith('_history.csv') || path.endsWith('_pairings.csv')) {
            continue;
        }
        const firstLine = String(body).split('\n')[0];
        if (!firstLine) {
            continue;
        }
        for (const header of firstLine.split(',')) {
            const name = header.replace(/^"|"$/g, '');
            if (name.endsWith('_count')) {
                derived.add(name);
            }
        }
    }
    return [...derived].sort();
}

function buildReadme() {
    return [
        'Stars and Stripes Honor Flight — full database export',
        '',
        'This archive contains JSON snapshots of documents, flattened CSV views,',
        'and child tables for nested history arrays and guardian veteran pairings.',
        '',
        'HANDLING THIS FILE',
        'This export contains personal information about veterans and guardians.',
        '- Store it only in an approved, access-controlled location, such as the SSHF shared Google Drive.',
        '- Do not email it, post it, or copy it to personal devices or USB drives.',
        '- Delete local copies (including your Downloads folder) once you no longer need them.',
        '- The file is not password protected, so anyone who gets a copy can read it.',
        '',
        'Bus color legend (bus number in Alpha4-style labels maps to the digit before the color name):',
        '  1 Red, 2 White, 3 Blue, 4 Green, 5 Gold (for example Alpha4 = Alpha Green).',
        '',
        'Derived columns: parent documents include *_count fields instead of embedded history',
        'arrays. History rows live in veteran_history.csv and guardian_history.csv;',
        'guardian_pairings.csv lists every veteran pairing for guardians.',
        '',
        'See manifest.json for file digests and record counts.'
    ].join('\n');
}

function sha256Hex(text) {
    return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function manifestFileEntry(path, body, records) {
    return {
        path,
        bytes: Buffer.byteLength(body, 'utf8'),
        sha256: sha256Hex(body),
        records
    };
}

/**
 * @param {object} input
 * @returns {{ files: Record<string, string>, manifest: object }}
 */
export function buildFullExportFiles(input) {
    const documents = Array.isArray(input.documents) ? input.documents : [];
    const partitioned = partitionDocuments(documents);

    const veteranHistory = [];
    const guardianHistory = [];
    const guardianPairings = [];

    for (const doc of partitioned.veterans) {
        const { historyRows } = collectHistoryAndPairings(doc, 'Veteran');
        veteranHistory.push(...historyRows);
    }
    for (const doc of partitioned.guardians) {
        const { historyRows, pairingRows } = collectHistoryAndPairings(doc, 'Guardian');
        guardianHistory.push(...historyRows);
        guardianPairings.push(...pairingRows);
    }

    const files = {};
    files['json/veterans.json'] = `${JSON.stringify(partitioned.veterans)}\n`;
    files['json/guardians.json'] = `${JSON.stringify(partitioned.guardians)}\n`;
    files['json/flights.json'] = `${JSON.stringify(partitioned.flights)}\n`;

    const veteransCsv = buildTypedCsv(partitioned.veterans, 'Veteran');
    files['csv/veterans.csv'] = veteransCsv.csv;
    const guardiansCsv = buildTypedCsv(partitioned.guardians, 'Guardian');
    files['csv/guardians.csv'] = guardiansCsv.csv;
    const flightsCsv = buildTypedCsv(partitioned.flights, 'Flight');
    files['csv/flights.csv'] = flightsCsv.csv;

    const veteranHistoryCsv = buildChildCsv(veteranHistory, ['parent_id', 'history_source', 'entry_index']);
    files['csv/veteran_history.csv'] = veteranHistoryCsv.csv;
    const guardianHistoryCsv = buildChildCsv(guardianHistory, ['parent_id', 'history_source', 'entry_index']);
    files['csv/guardian_history.csv'] = guardianHistoryCsv.csv;
    const guardianPairingsCsv = buildChildCsv(guardianPairings, ['guardian_id', 'pairing_index']);
    files['csv/guardian_pairings.csv'] = guardianPairingsCsv.csv;

    if (partitioned.other.length > 0) {
        files['json/other.json'] = `${JSON.stringify(partitioned.other)}\n`;
        const otherCsv = buildTypedCsv(partitioned.other, 'Other');
        files['csv/other.csv'] = otherCsv.csv;
    }

    files['README.txt'] = `${buildReadme()}\n`;

    const exportId = input.exportId;
    const exportedAt = input.exportedAt;
    const exporterVersion = input.exporterVersion ?? DEFAULT_EXPORTER_VERSION;
    const actor = input.actor;
    const database = input.database;
    const reason = redactSsn(typeof input.reason === 'string' ? input.reason.trim() : '');

    const derivedColumns = collectDerivedColumnNames(files);

    const counts = {
        veterans: partitioned.veterans.length,
        guardians: partitioned.guardians.length,
        flights: partitioned.flights.length,
        other: partitioned.other.length,
        veteranHistoryRows: veteranHistory.length,
        guardianHistoryRows: guardianHistory.length,
        guardianPairingRows: guardianPairings.length
    };

    const manifestFiles = [];
    for (const [path, body] of Object.entries(files)) {
        if (path === 'manifest.json') {
            continue;
        }
        let records = 0;
        if (path.startsWith('json/')) {
            const parsed = JSON.parse(body);
            records = Array.isArray(parsed) ? parsed.length : 0;
        } else if (path.startsWith('csv/')) {
            const lines = String(body).trimEnd().split('\n');
            records = Math.max(0, lines.length - 1);
        } else if (path === 'README.txt') {
            records = 0;
        }
        manifestFiles.push(manifestFileEntry(path, body, records));
    }
    manifestFiles.sort((a, b) => a.path.localeCompare(b.path));

    const manifest = {
        exportId,
        exportedAt,
        exporterVersion,
        actor,
        reason,
        database,
        counts,
        busColorLegend: { ...BUS_COLOR_LEGEND },
        derivedColumns,
        files: manifestFiles
    };

    files['manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`;

    return { files, manifest };
}

const VETERAN_HISTORY_FIXED = Object.freeze(['parent_id', 'history_source', 'entry_index']);
const GUARDIAN_PAIRING_FIXED = Object.freeze(['guardian_id', 'pairing_index']);

/**
 * @returns {object}
 */
export function createFullExportDiscovery() {
    return {
        hasOther: false,
        veteranHistoryExtras: new Set(),
        guardianHistoryExtras: new Set(),
        guardianPairingExtras: new Set(),
        parentHeaderSets: {
            veterans: new Set(),
            guardians: new Set(),
            flights: new Set(),
            other: new Set()
        }
    };
}

/**
 * @param {object} doc
 * @returns {'veterans'|'guardians'|'flights'|'other'|'skip'}
 */
export function documentExportBucket(doc) {
    const type = doc?.type;
    if (type === 'Veteran') {
        return 'veterans';
    }
    if (type === 'Guardian') {
        return 'guardians';
    }
    if (type === 'Flight') {
        return 'flights';
    }
    return 'other';
}

/**
 * @param {object} doc
 * @param {object} discovery
 */
export function applyFullExportDiscoveryDocument(doc, discovery) {
    const bucket = documentExportBucket(doc);
    if (bucket === 'other') {
        discovery.hasOther = true;
    }

    const docType = bucket === 'veterans'
        ? 'Veteran'
        : bucket === 'guardians'
            ? 'Guardian'
            : bucket === 'flights'
                ? 'Flight'
                : 'Other';

    const { clone, historyRows, pairingRows, derivedCounts } = collectHistoryAndPairings(doc, docType);
    const flat = {};
    flattenObject(clone, '', flat);
    Object.assign(flat, derivedCounts);
    for (const key of Object.keys(flat)) {
        discovery.parentHeaderSets[bucket].add(key);
    }

    if (bucket === 'veterans') {
        for (const row of historyRows) {
            for (const key of Object.keys(row)) {
                if (!VETERAN_HISTORY_FIXED.includes(key)) {
                    discovery.veteranHistoryExtras.add(key);
                }
            }
        }
    }

    if (bucket === 'guardians') {
        for (const row of historyRows) {
            for (const key of Object.keys(row)) {
                if (!VETERAN_HISTORY_FIXED.includes(key)) {
                    discovery.guardianHistoryExtras.add(key);
                }
            }
        }
        for (const row of pairingRows) {
            for (const key of Object.keys(row)) {
                if (!GUARDIAN_PAIRING_FIXED.includes(key)) {
                    discovery.guardianPairingExtras.add(key);
                }
            }
        }
    }
}

/**
 * @param {object} discovery
 * @param {'veterans'|'guardians'|'flights'|'other'} bucket
 * @returns {string[]}
 */
export function discoveryParentCsvHeaders(discovery, bucket) {
    return orderHeaders(discovery.parentHeaderSets[bucket]);
}

/**
 * @param {string[]} fixedHeaders
 * @param {Set<string>} extras
 * @returns {string[]}
 */
export function discoveryChildCsvHeaders(fixedHeaders, extras) {
    return [...fixedHeaders, ...[...extras].sort()];
}

/**
 * @param {object} doc
 * @param {string} docType
 * @param {string[]} headers
 * @param {string[]} warnings
 * @param {string} csvPath
 * @returns {Record<string, unknown>}
 */
export function buildParentCsvRow(doc, docType, headers, warnings, csvPath) {
    const { clone, derivedCounts } = collectHistoryAndPairings(doc, docType);
    const flat = {};
    flattenObject(clone, '', flat);
    Object.assign(flat, derivedCounts);
    const row = {};
    for (const header of headers) {
        row[header] = flat[header] ?? '';
    }
    for (const key of Object.keys(flat)) {
        if (headers.includes(key)) {
            continue;
        }
        const warning = `${csvPath} omitted column ${key} discovered after header discovery`;
        if (!warnings.includes(warning)) {
            warnings.push(warning);
        }
    }
    return row;
}

/**
 * @param {object} doc
 * @param {string} docType
 * @returns {{ historyRows: object[], pairingRows: object[] }}
 */
export function extractChildRowsForDocument(doc, docType) {
    const { historyRows, pairingRows } = collectHistoryAndPairings(doc, docType);
    if (docType === 'Veteran') {
        return { historyRows, pairingRows: [] };
    }
    if (docType === 'Guardian') {
        return { historyRows, pairingRows };
    }
    return { historyRows: [], pairingRows: [] };
}

/**
 * @param {string[]} headers
 * @param {Record<string, unknown>[]} rows
 * @returns {string}
 */
export function serializeCsvDataRows(headers, rows) {
    const lines = [];
    for (const row of rows) {
        const cells = headers.map((header) => formatCsvCell(row[header]));
        lines.push(cells.map(escapeCsvField).join(','));
    }
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/**
 * @returns {string}
 */
export function buildFullExportReadme() {
    return `${buildReadme()}\n`;
}

/**
 * @param {Record<string, string[]>} parentCsvHeadersByPath
 * @returns {string[]}
 */
export function collectDerivedColumnNamesFromHeaders(parentCsvHeadersByPath) {
    const derived = new Set();
    for (const [path, headers] of Object.entries(parentCsvHeadersByPath)) {
        if (!path.startsWith('csv/') || path.endsWith('_history.csv') || path.endsWith('_pairings.csv')) {
            continue;
        }
        for (const name of headers) {
            if (String(name).endsWith('_count')) {
                derived.add(name);
            }
        }
    }
    return [...derived].sort();
}

/**
 * @param {object} input
 * @returns {object}
 */
export function buildFullExportManifest(input) {
    const reason = redactSsn(typeof input.reason === 'string' ? input.reason.trim() : '');
    const manifestFiles = input.fileEntries
        .filter((entry) => entry.path !== 'manifest.json')
        .map((entry) => ({
            path: entry.path,
            bytes: entry.bytes,
            sha256: entry.sha256,
            records: Number.isFinite(entry.records) ? entry.records : 0
        }))
        .sort((a, b) => a.path.localeCompare(b.path));

    const manifest = {
        exportId: input.exportId,
        exportedAt: input.exportedAt,
        exporterVersion: input.exporterVersion ?? DEFAULT_EXPORTER_VERSION,
        actor: input.actor,
        reason,
        database: input.database,
        counts: input.counts,
        busColorLegend: { ...BUS_COLOR_LEGEND },
        derivedColumns: input.derivedColumns,
        files: manifestFiles
    };

    const warnings = Array.isArray(input.warnings)
        ? input.warnings.filter((item) => typeof item === 'string' && item.length > 0)
        : [];
    if (warnings.length > 0) {
        manifest.warnings = warnings;
    }

    return manifest;
}