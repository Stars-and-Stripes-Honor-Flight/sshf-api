/**
 * Non-string service activity and paired guardian names must not take down
 * a flight roster download.
 *
 * These tests fail while the vulnerability is present. A write with
 * records:write currently stores a JSON object, array, number, or true in
 * service.activity or guardian.name. The flight roster then calls replace
 * or split on that value and GET /exports/flight returns 500 for every
 * reader until the document is corrected. The call-center export calls the
 * same split on guardian.name and on guardian veteran.pairings[0].name.
 *
 * Once fixed:
 * - Veteran.validate rejects every non-string activity and guardian name,
 *   and create/update return 400 without writing the document.
 * - Guardian.validate rejects a veteran.pairings value that is not an array
 *   (a string is accepted today and crashes the same split). Pairing names
 *   that are not strings are already rejected when pairings is an array.
 * - formatFlightCsv and formatCallCenterFollowupCsv skip a stored row whose
 *   activity, paired guardian name, or pairing name is not a string, and
 *   still return the other rows. Real strings keep the current formatting,
 *   including " turned into '' in service activity.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { Veteran } from '../models/veteran.js';
import { Guardian } from '../models/guardian.js';
import { createVeteran, updateVeteran } from '../routes/veterans.js';
import { createGuardian, updateGuardian } from '../routes/guardians.js';
import { exportFlightCsv, exportCallCenterFollowUpCsv } from '../routes/exports.js';
import { sampleExportRows } from './fixtures/export-csv-rows.js';

const FLIGHT = 'SSHF-Apr2026';
const GOOD_ACTIVITY = 'Say "hi"';
const GOOD_ACTIVITY_CSV = "Say ''hi''";

const VETERAN_BODY = {
    type: 'Veteran',
    name: { first: 'John', last: 'Smith' },
    address: {
        street: '123 Main St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        county: 'Sangamon',
        phone_day: '217-555-1234'
    },
    flight: { id: FLIGHT, status: 'Active', bus: 'Alpha1' },
    service: { branch: 'Army', rank: 'Sergeant', dates: '1965-1968', activity: 'Infantry' },
    guardian: { name: 'Mary Jane' }
};

const GUARDIAN_BODY = {
    type: 'Guardian',
    name: { first: 'Jane', last: 'Doe' },
    address: {
        street: '456 Oak St',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        county: 'Sangamon',
        phone_day: '217-555-4321'
    },
    flight: { id: FLIGHT, status: 'Active', bus: 'Alpha1' },
    veteran: { pairings: [{ id: 'vet-9', name: 'John Smith' }] }
};

const NON_STRINGS = [
    { label: 'object', value: { theater: 'Pacific' } },
    { label: 'array', value: ['Mary', 'Jane'] },
    { label: 'empty array', value: [] },
    { label: 'number', value: 12 },
    { label: 'boolean true', value: true }
];

function jsonBody(value) {
    return JSON.parse(JSON.stringify(value));
}

function veteranWith(overrides) {
    return jsonBody({
        ...VETERAN_BODY,
        service: { ...VETERAN_BODY.service, ...(overrides.service || {}) },
        guardian: { ...VETERAN_BODY.guardian, ...(overrides.guardian || {}) },
        ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'service' && key !== 'guardian'))
    });
}

function responseMocks() {
    return {
        status: sinon.stub().returnsThis(),
        json: sinon.spy(),
        setHeader: sinon.spy(),
        send: sinon.spy()
    };
}

function writeMethods() {
    return global.fetch.getCalls()
        .map((call) => String(call.args[1]?.method || 'GET').toUpperCase())
        .filter((method) => method !== 'GET');
}

function viewResponse(rows) {
    return {
        ok: true,
        status: 200,
        json: async () => ({ total_rows: rows.length, offset: 0, rows })
    };
}

function cloneRow(lastName, id) {
    const row = sampleExportRows(FLIGHT, [FLIGHT, 'Veteran'])[0];
    row.id = id;
    row.doc._id = id;
    row.doc.name.last = lastName;
    row.doc.flight.id = FLIGHT;
    row.doc.service.activity = GOOD_ACTIVITY;
    row.doc.guardian.name = 'Mary Jane';
    return row;
}

function rowsWithBadVeteran(mutateBad) {
    const bad = cloneRow('Badactor', 'vet-bad');
    mutateBad(bad.doc);
    const good = cloneRow('Goodrow', 'vet-good');
    return [bad, good];
}

function guardianRow(lastName, id, pairings) {
    const row = cloneRow(lastName, id);
    row.key = [FLIGHT, 'Guardian'];
    row.doc.type = 'Guardian';
    row.doc.veteran = { pairings };
    row.doc.flight.paid = false;
    row.doc.flight.exempt = false;
    return row;
}

function expectNoWrite(res, errorText) {
    expect(writeMethods(), 'document write').to.deep.equal([]);
    expect(res.status.calledWith(400)).to.equal(true);
    expect(res.json.firstCall.args[0].error).to.include(errorText);
}

function expectDownload(res, filename, include, exclude) {
    const statuses = res.status.getCalls().map((call) => call.args[0]);
    expect(statuses.every((code) => code === 200), `statuses ${statuses.join(',')}`).to.equal(true);
    expect(res.json.called, 'error payload').to.equal(false);
    expect(res.send.calledOnce).to.equal(true);
    expect(res.setHeader.calledWith('Content-Type', 'text/csv')).to.equal(true);
    expect(res.setHeader.calledWith('Content-Disposition', `attachment; filename="${filename}"`)).to.equal(true);
    const csv = res.send.firstCall.args[0];
    expect(csv).to.be.a('string');
    for (const text of include) {
        expect(csv, `missing ${text}`).to.include(text);
    }
    for (const text of exclude) {
        expect(csv, `still contains ${text}`).to.not.include(text);
    }
}

async function downloadTwice(handler, query, rows, filename, include, exclude) {
    global.fetch.callsFake(async (url) => (
        String(url).includes('/_design/basic/_view/flights?')
            ? viewResponse([{ id: 'flight-apr', key: ['2026-04-01', FLIGHT], value: null }])
            : viewResponse(rows)
    ));
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = responseMocks();
        await handler({ query, dbCookie: 'AuthSession=test-cookie' }, res);
        expectDownload(res, filename, include, exclude);
    }
}

describe('non-string flight roster fields', () => {
    afterEach(() => {
        sinon.restore();
    });

    describe('Veteran.validate', () => {
        for (const sample of NON_STRINGS) {
            it(`rejects service.activity when it is a ${sample.label}`, () => {
                const veteran = new Veteran(veteranWith({
                    service: { activity: sample.value }
                }));
                expect(() => veteran.validate()).to.throw(/Service activity must be a string/);
            });

            it(`rejects guardian.name when it is a ${sample.label}`, () => {
                const veteran = new Veteran(veteranWith({
                    guardian: { name: sample.value }
                }));
                expect(() => veteran.validate()).to.throw(/Paired guardian name must be a string/);
            });
        }

        it('accepts string service activity and paired guardian name', () => {
            const veteran = new Veteran(veteranWith({
                service: { activity: GOOD_ACTIVITY },
                guardian: { name: 'Mary Jane' }
            }));
            expect(() => veteran.validate()).to.not.throw();
            expect(veteran.service.activity).to.equal(GOOD_ACTIVITY);
            expect(veteran.guardian.name).to.equal('Mary Jane');
        });
    });

    describe('veteran writes', () => {
        beforeEach(() => {
            global.fetch = sinon.stub().resolves({
                ok: true,
                json: async () => ({ id: 'vet-new', rev: '1-abc' })
            });
        });

        for (const sample of NON_STRINGS) {
            it(`create rejects service.activity ${sample.label} before saving`, async () => {
                const res = responseMocks();
                await createVeteran({
                    body: veteranWith({ service: { activity: sample.value } }),
                    user: { firstName: 'Ada', lastName: 'Writer' }
                }, res);
                expectNoWrite(res, 'Service activity must be a string');
            });

            it(`create rejects guardian.name ${sample.label} before saving`, async () => {
                const res = responseMocks();
                await createVeteran({
                    body: veteranWith({ guardian: { name: sample.value } }),
                    user: { firstName: 'Ada', lastName: 'Writer' }
                }, res);
                expectNoWrite(res, 'Paired guardian name must be a string');
            });

            it(`update rejects service.activity ${sample.label} before saving`, async () => {
                const current = veteranWith({});
                current._id = 'vet-1';
                current._rev = '1-abc';
                global.fetch.onFirstCall().resolves({
                    ok: true,
                    json: async () => current
                });
                global.fetch.onSecondCall().resolves({
                    ok: true,
                    json: async () => ({ id: 'vet-1', rev: '2-def' })
                });
                const res = responseMocks();
                await updateVeteran({
                    params: { id: 'vet-1' },
                    body: veteranWith({ service: { activity: sample.value } }),
                    user: { firstName: 'Ada', lastName: 'Writer' }
                }, res);
                expectNoWrite(res, 'Service activity must be a string');
            });

            it(`update rejects guardian.name ${sample.label} before saving`, async () => {
                const current = veteranWith({});
                current._id = 'vet-1';
                current._rev = '1-abc';
                global.fetch.onFirstCall().resolves({
                    ok: true,
                    json: async () => current
                });
                global.fetch.onSecondCall().resolves({
                    ok: true,
                    json: async () => ({ id: 'vet-1', rev: '2-def' })
                });
                const res = responseMocks();
                await updateVeteran({
                    params: { id: 'vet-1' },
                    body: veteranWith({ guardian: { name: sample.value } }),
                    user: { firstName: 'Ada', lastName: 'Writer' }
                }, res);
                expectNoWrite(res, 'Paired guardian name must be a string');
            });
        }

        it('create still stores a string service activity and guardian name', async () => {
            let saved = null;
            global.fetch.callsFake(async (_url, options) => {
                if (String(options?.method).toUpperCase() === 'POST') {
                    saved = JSON.parse(options.body);
                }
                return { ok: true, json: async () => ({ id: 'vet-new', rev: '1-abc' }) };
            });
            const res = responseMocks();
            await createVeteran({
                body: veteranWith({
                    service: { activity: GOOD_ACTIVITY },
                    guardian: { name: 'Mary Jane' }
                }),
                user: { firstName: 'Ada', lastName: 'Writer' }
            }, res);
            expect(res.status.calledWith(201)).to.equal(true);
            expect(saved.service.activity).to.equal(GOOD_ACTIVITY);
            expect(saved.guardian.name).to.equal('Mary Jane');
            expect(saved.flight.id).to.equal(FLIGHT);
        });
    });

    describe('flight roster download', () => {
        beforeEach(() => {
            global.fetch = sinon.stub();
        });

        for (const sample of NON_STRINGS) {
            it(`keeps the roster when a stored service.activity is a ${sample.label}`, async () => {
                const rows = rowsWithBadVeteran((doc) => {
                    doc.service.activity = sample.value;
                });
                await downloadTwice(
                    exportFlightCsv,
                    { flightName: FLIGHT, filter: 'Veterans' },
                    rows,
                    'FlightInfo.csv',
                    ['Goodrow', GOOD_ACTIVITY_CSV],
                    ['Badactor']
                );
            });

            it(`keeps the roster when a stored guardian.name is a ${sample.label}`, async () => {
                const rows = rowsWithBadVeteran((doc) => {
                    doc.guardian.name = sample.value;
                    doc.service.activity = 'Infantry';
                });
                await downloadTwice(
                    exportFlightCsv,
                    { flightName: FLIGHT, filter: 'Veterans' },
                    rows,
                    'FlightInfo.csv',
                    ['Goodrow', GOOD_ACTIVITY_CSV],
                    ['Badactor']
                );
            });
        }

        it('keeps the roster when a stored guardian pairing name is not a string', async () => {
            const bad = guardianRow('Badguard', 'grd-bad', [{ id: 'vet-1', name: ['Ann', 'Lee'] }]);
            const good = guardianRow('Keepguard', 'grd-good', [{ id: 'vet-9', name: 'Ann Lee' }]);
            await downloadTwice(
                exportFlightCsv,
                { flightName: FLIGHT, filter: 'Guardians' },
                [bad, good],
                'FlightInfo.csv',
                ['Keepguard', 'Ann'],
                ['Badguard']
            );
        });

        it('keeps the roster when a stored guardian pairings value is a string', async () => {
            const bad = guardianRow('Badguard', 'grd-bad', 'John Smith');
            const good = guardianRow('Keepguard', 'grd-good', [{ id: 'vet-9', name: 'Ann Lee' }]);
            await downloadTwice(
                exportFlightCsv,
                { flightName: FLIGHT, filter: 'Guardians' },
                [bad, good],
                'FlightInfo.csv',
                ['Keepguard'],
                ['Badguard']
            );
        });
    });

    describe('call center follow-up download', () => {
        beforeEach(() => {
            global.fetch = sinon.stub();
        });

        for (const sample of NON_STRINGS) {
            it(`keeps the download when a stored guardian.name is a ${sample.label}`, async () => {
                const rows = rowsWithBadVeteran((doc) => {
                    doc.guardian.name = sample.value;
                });
                await downloadTwice(
                    exportCallCenterFollowUpCsv,
                    { flightName: FLIGHT },
                    rows,
                    'CallCenterFollowUp.csv',
                    ['Goodrow'],
                    ['Badactor']
                );
            });
        }

        it('still includes a veteran whose only non-string field is service.activity', async () => {
            const rows = rowsWithBadVeteran((doc) => {
                doc.service.activity = { theater: 'Pacific' };
            });
            await downloadTwice(
                exportCallCenterFollowUpCsv,
                { flightName: FLIGHT },
                rows,
                'CallCenterFollowUp.csv',
                ['Goodrow', 'Badactor'],
                []
            );
        });

        it('keeps the download when a stored guardian pairing name is not a string', async () => {
            const bad = guardianRow('Badguard', 'grd-bad', [{ id: 'vet-1', name: { first: 'Ann' } }]);
            const good = guardianRow('Keepguard', 'grd-good', [{ id: 'vet-9', name: 'Ann Lee' }]);
            await downloadTwice(
                exportCallCenterFollowUpCsv,
                { flightName: FLIGHT },
                [bad, good],
                'CallCenterFollowUp.csv',
                ['Keepguard'],
                ['Badguard']
            );
        });

        it('keeps the download when a stored guardian pairings value is a string', async () => {
            const bad = guardianRow('Badguard', 'grd-bad', 'John Smith');
            const good = guardianRow('Keepguard', 'grd-good', [{ id: 'vet-9', name: 'Ann Lee' }]);
            await downloadTwice(
                exportCallCenterFollowUpCsv,
                { flightName: FLIGHT },
                [bad, good],
                'CallCenterFollowUp.csv',
                ['Keepguard'],
                ['Badguard']
            );
        });
    });

    describe('guardian pairings writes', () => {
        beforeEach(() => {
            global.fetch = sinon.stub().resolves({
                ok: true,
                json: async () => ({ id: 'grd-new', rev: '1-abc' })
            });
        });

        it('create rejects a string veteran.pairings value before saving', async () => {
            const res = responseMocks();
            const body = jsonBody(GUARDIAN_BODY);
            body.veteran.pairings = 'John Smith';
            await createGuardian({
                body,
                user: { firstName: 'Ada', lastName: 'Writer' }
            }, res);
            expectNoWrite(res, 'Veteran pairings must be an array');
        });

        it('update rejects a string veteran.pairings value before saving', async () => {
            const current = jsonBody(GUARDIAN_BODY);
            current._id = 'grd-1';
            current._rev = '1-abc';
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => current
            });
            const res = responseMocks();
            const body = jsonBody(GUARDIAN_BODY);
            body.veteran.pairings = 'John Smith';
            await updateGuardian({
                params: { id: 'grd-1' },
                body,
                user: { firstName: 'Ada', lastName: 'Writer' }
            }, res);
            expectNoWrite(res, 'Veteran pairings must be an array');
        });

        it('still rejects a pairing name that is not a string', () => {
            const guardian = new Guardian(jsonBody({
                ...GUARDIAN_BODY,
                veteran: { pairings: [{ id: 'vet-9', name: ['Ann', 'Lee'] }] }
            }));
            expect(() => guardian.validate()).to.throw(/valid name/);
        });
    });
});
