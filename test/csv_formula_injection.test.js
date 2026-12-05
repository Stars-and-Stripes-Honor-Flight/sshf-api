/**
 * Roster CSV exports must keep applicant-controlled text as text.
 *
 * A public intake payload is stored as New, accepted onto a logistics
 * record, and downloaded from the flight, call-center, and tour-lead
 * exports. Embedded quotes have to be doubled, and a field that starts
 * with =, +, -, or @ has to be prefixed with a single quote so a
 * spreadsheet does not evaluate it.
 *
 * These tests fail while models/export_csv.js writes the raw text.
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import sinon from 'sinon';
import { VeteranApplication } from '../models/veteran_application.js';
import { GuardianApplication } from '../models/guardian_application.js';
import {
    formatFlightCsv,
    formatCallCenterFollowupCsv,
    formatTourLeadCsv
} from '../models/export_csv.js';
import {
    createReviewApplication,
    acceptReviewApplication
} from '../routes/review-applications.js';
import {
    exportFlightCsv,
    exportCallCenterFollowUpCsv,
    exportTourLeadCsv
} from '../routes/exports.js';
import { clearSessionCache, clearReviewSessionCache } from '../utils/db.js';

const FORMULA_START = /^[=+\-@]/;
const VICTIM_PHONE = '608-555-0100';
const ATTACKER_PHONE = '608-555-2222';
const CELL_REFERENCE = '=N2';
const PLUS_CELL = '+N2';
const AT_CELL = '@N2';
const QUOTE_BREAKOUT = 'a",=N2,"b@x.com';
const NOTE_BREAKOUT = 'x",=N2,"y';
const HYPHEN_NAME = '-Ann';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const activeByFlightMap = readFileSync(
    join(repoRoot, 'couchdb/design/basic/views/active_by_flight/map.js'),
    'utf8'
);

function neutralized(value) {
    const trimmed = String(value).trim();
    return FORMULA_START.test(trimmed) ? `'${trimmed}` : trimmed;
}

function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const src = text.endsWith('\n') ? text.slice(0, -1) : text;

    for (let index = 0; index < src.length; index += 1) {
        const ch = src[index];
        if (inQuotes) {
            if (ch === '"') {
                if (src[index + 1] === '"') {
                    field += '"';
                    index += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                field += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\n') {
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
        } else if (ch !== '\r') {
            field += ch;
        }
    }

    if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}

function assertCsvKeepsText(csv, originals, { requireVictimPhone = false } = {}) {
    const rows = parseCsv(csv);
    expect(rows.length).to.be.at.least(2);
    const width = rows[0].length;
    expect(width).to.be.at.least(2);

    for (const [index, row] of rows.entries()) {
        expect(row, `row ${index} width`).to.have.length(width);
        for (const cell of row) {
            expect(cell, `row ${index} cell ${JSON.stringify(cell)}`).to.not.match(FORMULA_START);
        }
    }

    const dataCells = rows.slice(1).flat();
    for (const original of originals) {
        const expected = neutralized(original);
        expect(dataCells, `missing neutralized ${JSON.stringify(expected)}`).to.include(expected);
    }
    expect(dataCells).to.not.include(CELL_REFERENCE);
    if (requireVictimPhone) {
        expect(dataCells).to.include(VICTIM_PHONE);
    }
}

function viewKeys(mapSource, doc) {
    const keys = [];
    const context = createContext({
        emit(key) {
            keys.push(key);
        }
    });
    runInContext(`(${mapSource})`, context)(doc);
    return keys;
}

function veteranIntake(overrides = {}) {
    return {
        type: 'VeteranApp',
        cburi: 'http://legacy.example/db',
        cbusr: 'legacy-user',
        cbpwd: 'legacy-pass',
        full_message: 'raw intake message',
        'First-Name': 'John',
        'Middle-Name': 'Q',
        'Last-Name': 'Public',
        Nickname: 'Jack',
        Street: '123 Main St',
        City: 'Madison',
        County: 'Dane',
        State: 'wi',
        Zip: '53703',
        'Primary-Phone': '6085551234',
        'Mobile-Phone': '6085555678',
        from_email: 'john@example.com',
        'Date-Of-Birth': '05/17/1948',
        Gender: 'Male',
        'Shirt-Size': 'XL',
        Conflict: 'Vietnam',
        'Branch-of-Service': 'Army',
        'Service-Dates': '1966-1968',
        Rank: 'SGT',
        'Emergency-Contact-Name': 'Jane Public',
        'Emergency-Contact-Phone': '6085559999',
        'Emergency-Contact-Email': 'jane@example.com',
        'medical-wheelchair': 'No',
        'medical-oxygen': 'No',
        'Guardian-Preference': 'Son Bob',
        ...overrides
    };
}

function guardianIntake(overrides = {}) {
    return {
        type: 'GuardianApp',
        'First-Name': 'John',
        'Middle-Name': 'Q',
        'Last-Name': 'Public',
        Nickname: 'Jack',
        Street: '123 Main St',
        City: 'Madison',
        County: 'Dane',
        State: 'WI',
        Zip: '53703',
        'Primary-Phone': '6085551234',
        'Mobile-Phone': '6085555678',
        from_email: 'john@example.com',
        'Date-Of-Birth': '05/17/1980',
        Gender: 'Male',
        'Shirt-Size': 'XL',
        'Emergency-Contact-Name': 'Jane Public',
        'Emergency-Contact-Phone': '6085559999',
        'Emergency-Contact-Email': 'jane@example.com',
        'Veteran-Preference': 'Father John Public',
        ...overrides
    };
}

function acceptedRecord(Application, intake) {
    const user = { firstName: 'Reviewer', lastName: 'Staff' };
    const stored = Application.fromIntakePayload(intake).toCouchDoc();
    const reloaded = Application.fromCouchDoc(stored);
    const record = Application === VeteranApplication
        ? reloaded.toVeteran(null, user)
        : reloaded.toGuardian(null, user);
    record.prepareForSave(user);
    record.validate();
    return record.toJSON();
}

function couchOk(body) {
    return {
        ok: true,
        status: 200,
        json: async () => body
    };
}

describe('CSV formula injection', () => {
    const originalEnv = {};

    before(() => {
        for (const key of ['DB_URL', 'DB_NAME', 'REVIEW_DB_URL', 'REVIEW_DB_NAME']) {
            originalEnv[key] = process.env[key];
        }
        process.env.DB_URL = 'http://main:5984';
        process.env.DB_NAME = 'hf';
        process.env.REVIEW_DB_URL = 'http://review:5984';
        process.env.REVIEW_DB_NAME = 'hf_apps';
    });

    after(() => {
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    beforeEach(() => {
        clearSessionCache();
        clearReviewSessionCache();
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
    });

    async function intakeAndAccept(intake) {
        const createReq = {
            body: intake,
            reviewDbCookie: 'AuthSession=review'
        };
        const createRes = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        let stored;
        global.fetch.callsFake(async (url, options) => {
            expect(url).to.equal('http://review:5984/hf_apps');
            expect(options.method).to.equal('POST');
            stored = JSON.parse(options.body);
            return couchOk({ id: 'app-1', rev: '1-abc' });
        });

        await createReviewApplication(createReq, createRes);
        expect(createRes.status.calledOnceWith(201)).to.equal(true);
        expect(stored.app_status).to.equal('New');
        expect(stored).to.not.have.property('cbpwd');

        stored._id = 'app-1';
        stored._rev = '1-abc';

        const acceptReq = {
            params: { id: 'app-1' },
            body: {},
            user: { firstName: 'Reviewer', lastName: 'Staff' },
            dbCookie: 'AuthSession=main',
            reviewDbCookie: 'AuthSession=review'
        };
        const acceptRes = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        let savedLogistics;
        global.fetch = sinon.stub();
        global.fetch.callsFake(async (url, options = {}) => {
            if (url === 'http://review:5984/hf_apps/app-1' && options.method !== 'PUT') {
                return couchOk(stored);
            }
            if (url === 'http://main:5984/hf/app-1' && options.method !== 'PUT') {
                return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
            }
            if (url === 'http://main:5984/hf/app-1' && options.method === 'PUT') {
                savedLogistics = JSON.parse(options.body);
                return couchOk({ id: 'app-1', rev: '1-main' });
            }
            if (options.method === 'PUT') {
                return couchOk({ id: 'app-1', rev: '2-review' });
            }
            throw new Error(`unexpected fetch ${options.method || 'GET'} ${url}`);
        });

        await acceptReviewApplication(acceptReq, acceptRes);
        expect(acceptRes.status.calledOnceWith(200), JSON.stringify(acceptRes.json.firstCall?.args?.[0])).to.equal(true);
        savedLogistics._rev = '1-main';
        return savedLogistics;
    }

    async function downloadCsv(handler, flightName, rows, fileName, query = {}) {
        const req = {
            query: { flightName, ...query },
            dbCookie: 'AuthSession=main'
        };
        const res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy(),
            setHeader: sinon.spy(),
            send: sinon.spy()
        };
        global.fetch = sinon.stub();
        global.fetch.resolves(couchOk({ total_rows: rows.length, offset: 0, rows }));

        await handler(req, res);

        expect(res.status.called).to.equal(false);
        expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.equal(true);
        expect(res.setHeader.calledWith('Content-Disposition', `attachment; filename="${fileName}"`)).to.equal(true);
        return res.send.firstCall.args[0];
    }

    it('keeps an accepted veteran application as text in the flight CSV', async () => {
        const victim = acceptedRecord(VeteranApplication, veteranIntake({
            'First-Name': 'Mary',
            'Last-Name': 'Victim',
            'Primary-Phone': '6085550100',
            from_email: 'mary@example.com'
        }));
        const attacker = await intakeAndAccept(veteranIntake({
            'Last-Name': HYPHEN_NAME,
            'Primary-Phone': '6085552222',
            'Service-Dates': CELL_REFERENCE,
            from_email: QUOTE_BREAKOUT,
            'Emergency-Contact-Email': AT_CELL
        }));

        expect(attacker.service.dates).to.equal(CELL_REFERENCE);
        expect(attacker.address.email).to.equal(QUOTE_BREAKOUT);
        expect(attacker.emerg_contact.address.email).to.equal(AT_CELL);
        expect(attacker.name.last).to.equal(HYPHEN_NAME);
        expect(attacker.address.phone_day).to.equal(ATTACKER_PHONE);
        expect(viewKeys(activeByFlightMap, attacker)).to.deep.equal([['None', 'Veteran']]);

        const csv = await downloadCsv(
            exportFlightCsv,
            'None',
            [{ doc: victim }, { doc: attacker }],
            'FlightInfo.csv',
            { filter: 'Veterans' }
        );

        assertCsvKeepsText(csv, [
            CELL_REFERENCE,
            QUOTE_BREAKOUT,
            AT_CELL,
            HYPHEN_NAME,
            ATTACKER_PHONE
        ], { requireVictimPhone: true });
        expect(formatFlightCsv([{ doc: victim }, { doc: attacker }])).to.equal(csv);
    });

    it('keeps an accepted guardian application as text in the flight CSV', async () => {
        const victim = acceptedRecord(VeteranApplication, veteranIntake({
            'First-Name': 'Mary',
            'Last-Name': 'Victim',
            'Primary-Phone': '6085550100'
        }));
        const guardian = await intakeAndAccept(guardianIntake({
            'Last-Name': HYPHEN_NAME,
            'Primary-Phone': '6085552222',
            from_email: QUOTE_BREAKOUT,
            'Emergency-Contact-Email': `${PLUS_CELL}@x.com`
        }));

        expect(guardian.type).to.equal('Guardian');
        expect(guardian.address.email).to.equal(QUOTE_BREAKOUT);
        expect(guardian.emerg_contact.address.email).to.equal(`${PLUS_CELL}@x.com`);
        expect(viewKeys(activeByFlightMap, guardian)).to.deep.equal([['None', 'Guardian']]);

        const csv = await downloadCsv(
            exportFlightCsv,
            'None',
            [{ doc: victim }, { doc: guardian }],
            'FlightInfo.csv'
        );

        assertCsvKeepsText(csv, [
            QUOTE_BREAKOUT,
            `${PLUS_CELL}@x.com`,
            HYPHEN_NAME
        ], { requireVictimPhone: true });
    });

    it('keeps call-center fields, including copied notes, as text', async () => {
        const victim = acceptedRecord(VeteranApplication, veteranIntake({
            'First-Name': 'Mary',
            'Last-Name': 'Victim',
            'Primary-Phone': '6085550100'
        }));
        const attacker = acceptedRecord(VeteranApplication, veteranIntake({
            'Last-Name': HYPHEN_NAME,
            'Primary-Phone': '6085552222',
            'Service-Dates': CELL_REFERENCE,
            from_email: QUOTE_BREAKOUT
        }));
        attacker.call.notes = CELL_REFERENCE;
        attacker.mail_call.notes = PLUS_CELL;
        attacker.apparel.notes = NOTE_BREAKOUT;

        const csv = await downloadCsv(
            exportCallCenterFollowUpCsv,
            'None',
            [{ doc: victim }, { doc: attacker }],
            'CallCenterFollowUp.csv'
        );

        assertCsvKeepsText(csv, [
            CELL_REFERENCE,
            PLUS_CELL,
            NOTE_BREAKOUT,
            HYPHEN_NAME
        ]);
        expect(formatCallCenterFollowupCsv([{ doc: victim }, { doc: attacker }])).to.equal(csv);
    });

    it('keeps tour-lead fields, including medical notes, as text', async () => {
        const victim = acceptedRecord(VeteranApplication, veteranIntake({
            'First-Name': 'Mary',
            'Last-Name': 'Victim',
            'Primary-Phone': '6085550100'
        }));
        const attacker = acceptedRecord(VeteranApplication, veteranIntake({
            'Last-Name': HYPHEN_NAME,
            'Primary-Phone': '6085552222'
        }));
        attacker.medical.review = CELL_REFERENCE;

        const rows = [
            { key: ['None', victim._id || 'victim'], doc: victim },
            { key: ['None', attacker._id || 'attacker'], doc: attacker }
        ];
        const csv = await downloadCsv(
            exportTourLeadCsv,
            'None',
            rows,
            'TourLead.csv'
        );

        assertCsvKeepsText(csv, [CELL_REFERENCE, HYPHEN_NAME]);
        expect(formatTourLeadCsv(rows)).to.equal(csv);
    });
});
