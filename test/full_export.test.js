/**
 * Full data portability export formatters (issue #85).
 *
 * models/full_export.js exports:
 * - partitionDocuments(docs)
 * - serializeCsv(headers, rows)
 * - buildFullExportFiles(input)
 *
 * These tests fail until that module exists. Fixtures use fictional names
 * and ids only.
 */
import { createHash } from 'node:crypto';
import { expect } from 'chai';

const MODULE_HREF = '../models/full_export.js';

async function loadFullExport() {
    try {
        const mod = await import(MODULE_HREF);
        for (const name of ['partitionDocuments', 'serializeCsv', 'buildFullExportFiles']) {
            expect(mod[name], `models/full_export.js must export ${name}`).to.be.a('function');
        }
        return mod;
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            expect.fail(
                'Missing models/full_export.js. Export partitionDocuments(docs), '
                + 'serializeCsv(headers, rows), and buildFullExportFiles(input).'
            );
        }
        throw error;
    }
}

const META = Object.freeze({
    exportId: '11111111-2222-4333-8444-555555555555',
    exportedAt: '2026-04-01T15:04:05.000Z',
    exporterVersion: '2.3.0',
    actor: { email: 'alex.admin@example.org', name: 'Alex Admin' },
    reason: 'Phase 1 fixture export',
    database: 'hf-fixture'
});

function veteranDoc(overrides = {}) {
    return {
        _id: 'vet-fixture-1',
        _rev: '1-aaa',
        type: 'Veteran',
        name: { first: 'Pat', last: 'Rivera' },
        flight: { id: 'SSHF-Fixture', status: 'Active', bus: 'Alpha4' },
        app_date: '2026-01-15',
        legacy_unknown_field: 'keep-me',
        flight_history_note: 'not a history array',
        ...overrides
    };
}

function guardianDoc(overrides = {}) {
    return {
        _id: 'grd-fixture-1',
        _rev: '1-bbb',
        type: 'Guardian',
        name: { first: 'Sam', last: 'Nguyen' },
        flight: { id: 'SSHF-Fixture', status: 'Active' },
        veteran: {
            pairings: [
                { id: 'vet-fixture-1', name: 'Pat Rivera' },
                { id: 'vet-fixture-2', name: 'Jordan Hale' }
            ]
        },
        ...overrides
    };
}

function flightDoc(overrides = {}) {
    return {
        _id: 'flt-fixture-1',
        _rev: '1-ccc',
        type: 'Flight',
        name: 'SSHF-Fixture',
        capacity: -5,
        stops: {
            alpha: ['Memorial A', 'Memorial B'],
            bravo: ['Memorial C']
        },
        extra_labels: ['one', 'two'],
        ...overrides
    };
}

function parseCsv(text) {
    const source = String(text);
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        if (inQuotes) {
            if (ch === '"') {
                if (source[i + 1] === '"') {
                    cell += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                cell += ch;
            }
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
            continue;
        }
        if (ch === ',') {
            row.push(cell);
            cell = '';
            continue;
        }
        if (ch === '\r') {
            if (source[i + 1] === '\n') {
                i += 1;
            }
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
            continue;
        }
        if (ch === '\n') {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
            continue;
        }
        cell += ch;
    }
    if (cell !== '' || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    if (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
        rows.pop();
    }
    return rows;
}

function csvRecords(text) {
    const rows = parseCsv(text);
    expect(rows.length, 'CSV has a header').to.be.at.least(1);
    const headers = rows[0];
    return {
        headers,
        records: rows.slice(1).map((cells) => {
            const record = {};
            headers.forEach((header, index) => {
                record[header] = cells[index] ?? '';
            });
            return record;
        })
    };
}

function fileText(files, path) {
    expect(files, 'export files').to.be.an('object');
    expect(files[path], `missing ${path}`).to.be.a('string');
    return files[path];
}

function sha256Hex(text) {
    return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

describe('Full data export formatters', () => {
    describe('partitionDocuments', () => {
        it('keeps Veteran, Guardian, and Flight docs in their buckets and sends every other type to other', async () => {
            const { partitionDocuments } = await loadFullExport();
            const veteran = veteranDoc();
            const guardian = guardianDoc();
            const flight = flightDoc();
            const volunteer = { _id: 'vol-1', type: 'Volunteer', name: 'Casey Volunteer' };
            const unknown = { _id: 'misc-1', note: 'no type' };

            const buckets = partitionDocuments([veteran, guardian, flight, volunteer, unknown]);

            expect(buckets.veterans).to.deep.equal([veteran]);
            expect(buckets.guardians).to.deep.equal([guardian]);
            expect(buckets.flights).to.deep.equal([flight]);
            expect(buckets.other).to.deep.equal([volunteer, unknown]);
        });
    });

    describe('raw JSON fidelity', () => {
        it('writes raw documents verbatim, including unknown fields, and does not inject model defaults', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const veteran = veteranDoc();
            const { files } = buildFullExportFiles({ documents: [veteran], ...META });
            const parsed = JSON.parse(fileText(files, 'json/veterans.json'));

            expect(parsed).to.be.an('array').with.lengthOf(1);
            expect(parsed[0]).to.deep.equal(veteran);
            expect(parsed[0]).to.have.property('legacy_unknown_field', 'keep-me');
            expect(parsed[0]).to.not.have.property('gender');
            expect(parsed[0].name).to.not.have.property('nickname');
            expect(JSON.parse(fileText(files, 'json/guardians.json'))).to.deep.equal([]);
            expect(JSON.parse(fileText(files, 'json/flights.json'))).to.deep.equal([]);
        });
    });

    describe('flattening and headers', () => {
        it('flattens nested objects with dot paths and does not add flight.bus_label', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files } = buildFullExportFiles({
                documents: [veteranDoc()],
                ...META
            });
            const { headers, records } = csvRecords(fileText(files, 'csv/veterans.csv'));

            expect(headers).to.include('name.last');
            expect(headers).to.include('name.first');
            expect(headers).to.include('flight.bus');
            expect(headers).to.not.include('flight.bus_label');
            expect(headers).to.not.include('name');
            expect(records).to.have.length(1);
            expect(records[0]['name.last']).to.equal('Rivera');
            expect(records[0]['flight.bus']).to.equal('Alpha4');
            expect(records[0].legacy_unknown_field).to.equal('keep-me');
        });

        it('orders core identity columns first when present and the rest lexicographically', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files } = buildFullExportFiles({
                documents: [
                    {
                        _id: 'vet-b',
                        _rev: '1-b',
                        type: 'Veteran',
                        name: { last: 'Baker', first: 'Ann' },
                        zebra: 1,
                        app_date: '2026-01-02'
                    },
                    {
                        _id: 'vet-a',
                        type: 'Veteran',
                        extra_field: true,
                        name: { first: 'Cal' }
                    }
                ],
                ...META
            });
            const { headers } = csvRecords(fileText(files, 'csv/veterans.csv'));
            const core = ['_id', '_rev', 'type', 'name.last', 'name.first', 'app_date'];
            expect(headers.slice(0, core.length)).to.deep.equal(core);
            expect(headers).to.not.include('flight.id');
            expect(headers).to.not.include('flight.status');
            const rest = headers.slice(core.length);
            expect(rest).to.deep.equal([...rest].sort());
            expect(rest).to.include.members(['extra_field', 'zebra']);
        });

        it('keeps a mixed scalar and object at the same path as distinct columns', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files } = buildFullExportFiles({
                documents: [
                    { _id: 'vet-scalar', type: 'Veteran', contact: 'desk phone' },
                    { _id: 'vet-object', type: 'Veteran', contact: { phone: '555-0100' } }
                ],
                ...META
            });
            const { headers, records } = csvRecords(fileText(files, 'csv/veterans.csv'));
            expect(headers).to.include('contact');
            expect(headers).to.include('contact.phone');
            const scalar = records.find((row) => row._id === 'vet-scalar');
            const nested = records.find((row) => row._id === 'vet-object');
            expect(scalar.contact).to.equal('desk phone');
            expect(scalar['contact.phone']).to.equal('');
            expect(nested.contact).to.equal('');
            expect(nested['contact.phone']).to.equal('555-0100');
        });
    });

    describe('history and pairings', () => {
        it('extracts veteran and guardian history, a future medical.history array, and scalar entries', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const veteran = veteranDoc({
                flight: {
                    id: 'SSHF-Fixture',
                    status: 'Active',
                    history: [
                        { id: 'SSHF-Old', change: 'assigned' },
                        'legacy-scalar-entry'
                    ]
                },
                guardian: {
                    history: [{ id: 'grd-fixture-1', change: 'paired' }]
                },
                call: {
                    history: [{ id: 'call-1', change: 'left message' }]
                },
                medical: {
                    history: [{ id: 'med-1', change: 'reviewed' }]
                }
            });
            const guardian = guardianDoc({
                flight: {
                    id: 'SSHF-Fixture',
                    status: 'Active',
                    history: [{ id: 'SSHF-Old', change: 'assigned' }]
                },
                veteran: {
                    pairings: [
                        { id: 'vet-fixture-1', name: 'Pat Rivera' },
                        { id: 'vet-fixture-2', name: 'Jordan Hale' }
                    ],
                    history: [{ id: 'vet-fixture-1', change: 'paired' }]
                },
                call: {
                    history: [{ id: 'call-2', change: 'confirmed' }]
                }
            });

            const { files } = buildFullExportFiles({
                documents: [veteran, guardian],
                ...META
            });

            const veterans = csvRecords(fileText(files, 'csv/veterans.csv'));
            expect(veterans.headers).to.include('flight.history_count');
            expect(veterans.headers).to.include('guardian.history_count');
            expect(veterans.headers).to.include('call.history_count');
            expect(veterans.headers).to.include('medical.history_count');
            expect(veterans.headers).to.not.include('flight.history');
            expect(veterans.records[0]['flight.history_count']).to.equal('2');
            expect(veterans.records[0]['medical.history_count']).to.equal('1');

            const veteranHistory = csvRecords(fileText(files, 'csv/veteran_history.csv'));
            expect(veteranHistory.headers.slice(0, 3)).to.deep.equal([
                'parent_id',
                'history_source',
                'entry_index'
            ]);
            const sources = veteranHistory.records.map((row) => row.history_source);
            expect(sources).to.include.members([
                'flight.history',
                'guardian.history',
                'call.history',
                'medical.history'
            ]);
            const scalar = veteranHistory.records.find((row) => (
                row.history_source === 'flight.history' && row.entry_index === '1'
            ));
            expect(scalar.parent_id).to.equal('vet-fixture-1');
            expect(scalar.value).to.equal('legacy-scalar-entry');
            const medical = veteranHistory.records.find((row) => row.history_source === 'medical.history');
            expect(medical.id).to.equal('med-1');
            expect(medical.change).to.equal('reviewed');

            const guardians = csvRecords(fileText(files, 'csv/guardians.csv'));
            expect(guardians.headers).to.include('flight.history_count');
            expect(guardians.headers).to.include('veteran.history_count');
            expect(guardians.headers).to.include('call.history_count');
            expect(guardians.headers).to.include('veteran.pairings_count');
            expect(guardians.records[0]['veteran.pairings_count']).to.equal('2');

            const guardianHistory = csvRecords(fileText(files, 'csv/guardian_history.csv'));
            expect(guardianHistory.records.map((row) => row.history_source)).to.include.members([
                'flight.history',
                'veteran.history',
                'call.history'
            ]);
        });

        it('exports every guardian pairing and does not truncate to the first entry', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files } = buildFullExportFiles({
                documents: [guardianDoc()],
                ...META
            });
            const pairings = csvRecords(fileText(files, 'csv/guardian_pairings.csv'));
            expect(pairings.headers.slice(0, 2)).to.deep.equal(['guardian_id', 'pairing_index']);
            expect(pairings.records).to.have.length(2);
            expect(pairings.records[0]).to.include({
                guardian_id: 'grd-fixture-1',
                pairing_index: '0',
                id: 'vet-fixture-1',
                name: 'Pat Rivera'
            });
            expect(pairings.records[1]).to.include({
                guardian_id: 'grd-fixture-1',
                pairing_index: '1',
                id: 'vet-fixture-2',
                name: 'Jordan Hale'
            });
        });
    });

    describe('other arrays and other documents', () => {
        it('serializes stops.alpha, stops.bravo, and unknown arrays as compact JSON', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const flight = flightDoc();
            const { files } = buildFullExportFiles({ documents: [flight], ...META });
            const { headers, records } = csvRecords(fileText(files, 'csv/flights.csv'));
            expect(headers).to.include('stops.alpha');
            expect(headers).to.include('stops.bravo');
            expect(headers).to.include('extra_labels');
            expect(records[0]['stops.alpha']).to.equal(JSON.stringify(flight.stops.alpha));
            expect(records[0]['stops.bravo']).to.equal(JSON.stringify(flight.stops.bravo));
            expect(records[0].extra_labels).to.equal(JSON.stringify(flight.extra_labels));
            expect(records[0]['stops.alpha']).to.not.match(/, /);
        });

        it('omits json/other.json and csv/other.csv when every document has a standard type', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files } = buildFullExportFiles({
                documents: [veteranDoc(), guardianDoc(), flightDoc()],
                ...META
            });
            expect(files).to.not.have.property('json/other.json');
            expect(files).to.not.have.property('csv/other.csv');
        });

        it('writes both json/other.json and csv/other.csv when a non-standard type exists', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const volunteer = {
                _id: 'vol-1',
                _rev: '1-ddd',
                type: 'Volunteer',
                name: { first: 'Casey', last: 'Volunteer' },
                shirt: { size: 'M' }
            };
            const { files } = buildFullExportFiles({
                documents: [veteranDoc(), volunteer],
                ...META
            });
            expect(JSON.parse(fileText(files, 'json/other.json'))).to.deep.equal([volunteer]);
            const other = csvRecords(fileText(files, 'csv/other.csv'));
            expect(other.headers).to.include('type');
            expect(other.headers).to.include('shirt.size');
            expect(other.records).to.have.length(1);
            expect(other.records[0]._id).to.equal('vol-1');
            expect(other.records[0].type).to.equal('Volunteer');
            expect(other.records[0]['shirt.size']).to.equal('M');
        });
    });

    describe('CSV serialization', () => {
        it('quotes commas, doubles embedded quotes, and keeps embedded newlines inside a field', async () => {
            const { serializeCsv } = await loadFullExport();
            const csv = serializeCsv(
                ['id', 'note'],
                [{ id: 'row-1', note: 'Hello, "Q"\nsecond line' }]
            );
            expect(csv.endsWith('\n')).to.equal(true);
            expect(csv).to.not.include('\r\n');
            const { records } = csvRecords(csv);
            expect(records).to.have.length(1);
            expect(records[0].note).to.equal('Hello, "Q"\nsecond line');
        });

        it('prefixes formula characters on strings, leaves numeric negatives unprefixed, and does not trim', async () => {
            const { serializeCsv } = await loadFullExport();
            const csv = serializeCsv(
                ['eq', 'plus', 'minus', 'at', 'tab', 'cr', 'neg', 'padded', 'flag'],
                [{
                    eq: '=1+1',
                    plus: '+SUM(A1)',
                    minus: '-2+3',
                    at: '@cmd',
                    tab: '\tsecret',
                    cr: '\rsecret',
                    neg: -5,
                    padded: '  =keep-spaces',
                    flag: false
                }]
            );
            const { records } = csvRecords(csv);
            expect(records[0].eq).to.equal("'=1+1");
            expect(records[0].plus).to.equal("'+SUM(A1)");
            expect(records[0].minus).to.equal("'-2+3");
            expect(records[0].at).to.equal("'@cmd");
            expect(records[0].tab).to.equal("'\tsecret");
            expect(records[0].cr).to.equal("'\rsecret");
            expect(records[0].neg).to.equal('-5');
            expect(records[0].padded).to.equal('  =keep-spaces');
            expect(records[0].flag).to.equal('false');
        });

        it('writes empty cells for null and undefined and decimal strings for finite numbers', async () => {
            const { serializeCsv } = await loadFullExport();
            const csv = serializeCsv(
                ['missing', 'empty', 'count'],
                [{ missing: null, empty: undefined, count: 12 }]
            );
            const { records } = csvRecords(csv);
            expect(records[0].missing).to.equal('');
            expect(records[0].empty).to.equal('');
            expect(records[0].count).to.equal('12');
        });
    });

    describe('manifest and README', () => {
        it('records counts, matching SHA-256 digests, the bus legend, and derived columns, without DB secrets', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const documents = [
                veteranDoc({
                    flight: {
                        id: 'SSHF-Fixture',
                        status: 'Active',
                        history: [{ id: 'SSHF-Old', change: 'assigned' }]
                    }
                }),
                guardianDoc(),
                flightDoc(),
                { _id: 'vol-1', type: 'Volunteer', label: 'helper' }
            ];
            const result = buildFullExportFiles({ documents, ...META });
            const { files } = result;
            const manifest = result.manifest || JSON.parse(fileText(files, 'manifest.json'));

            expect(manifest.exportId).to.equal(META.exportId);
            expect(manifest.exportedAt).to.equal(META.exportedAt);
            expect(manifest.exporterVersion).to.equal('2.3.0');
            expect(manifest.actor).to.deep.equal(META.actor);
            expect(manifest.reason).to.equal(META.reason);
            expect(manifest.database).to.equal('hf-fixture');
            expect(manifest.counts).to.include({
                veterans: 1,
                guardians: 1,
                flights: 1,
                other: 1,
                veteranHistoryRows: 1,
                guardianHistoryRows: 0,
                guardianPairingRows: 2
            });
            expect(manifest.busColorLegend).to.deep.equal({
                1: 'Red',
                2: 'White',
                3: 'Blue',
                4: 'Green',
                5: 'Gold'
            });
            expect(manifest.derivedColumns).to.be.an('array').that.is.not.empty;
            expect(manifest.derivedColumns.every((name) => String(name).endsWith('_count'))).to.equal(true);

            const serialized = JSON.stringify(manifest);
            expect(serialized).to.not.match(/DB_URL|DB_USER|DB_PASS|AuthSession|password/i);
            expect(manifest).to.not.have.property('dbUrl');
            expect(manifest.database).to.not.include('http');

            expect(manifest.files).to.be.an('array').that.is.not.empty;
            const listed = new Set(manifest.files.map((entry) => entry.path));
            for (const path of Object.keys(files)) {
                if (path === 'manifest.json') {
                    continue;
                }
                expect(listed.has(path), `manifest lists ${path}`).to.equal(true);
            }
            for (const entry of manifest.files) {
                expect(entry.path).to.be.a('string').and.not.include('\\');
                const body = fileText(files, entry.path);
                const bytes = Buffer.byteLength(body, 'utf8');
                expect(entry.bytes, entry.path).to.equal(bytes);
                expect(entry.sha256, entry.path).to.equal(sha256Hex(body));
                expect(entry.records, entry.path).to.be.a('number');
            }

            const readme = fileText(files, 'README.txt');
            expect(readme).to.match(/Alpha Red|1 Red|bus color/i);
            expect(readme).to.match(/_count/);
            expect(readme).to.match(/derived/i);
            expect(readme).to.include('veteran_history');
            expect(readme).to.include('guardian_pairings');
        });

        it('includes a Handling this file section near the top with safe-storage guidance', async () => {
            const { buildFullExportReadme } = await loadFullExport();
            const readme = buildFullExportReadme();
            const handlingBlock = [
                'HANDLING THIS FILE',
                'This export contains personal information about veterans and guardians.',
                '- Store it only in an approved, access-controlled location, such as the SSHF shared Google Drive.',
                '- Do not email it, post it, or copy it to personal devices or USB drives.',
                '- Delete local copies (including your Downloads folder) once you no longer need them.',
                '- The file is not password protected, so anyone who gets a copy can read it.'
            ].join('\n');
            expect(readme).to.include(handlingBlock);
            const introEnd = readme.indexOf('guardian veteran pairings.');
            const handlingStart = readme.indexOf('HANDLING THIS FILE');
            const busLegendStart = readme.indexOf('Bus color legend');
            expect(introEnd, 'intro is present').to.be.above(-1);
            expect(handlingStart, 'handling section is present').to.be.above(introEnd);
            expect(busLegendStart, 'bus legend follows handling').to.be.above(handlingStart);
        });

        it('scrubs an SSN from the reason before writing the manifest', async () => {
            const { buildFullExportFiles } = await loadFullExport();
            const { files, manifest } = buildFullExportFiles({
                documents: [veteranDoc()],
                ...META,
                reason: 'Backup for 123-45-6789 requested'
            });
            const parsed = manifest || JSON.parse(fileText(files, 'manifest.json'));
            expect(parsed.reason).to.include('[REDACTED_SSN]');
            expect(parsed.reason).to.not.include('123-45-6789');
        });
    });
});
