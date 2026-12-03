/**
 * Byte-for-byte CSV parity for issue #166.
 *
 * The oracle is the current CouchDB list, frozen in
 * test/fixtures/couchdb-lists/ and run with a getRow/send/start harness.
 * models/export_csv.js must emit that same text:
 *   formatFlightCsv(rows)
 *   formatCallCenterFollowupCsv(rows)
 *   formatTourLeadCsv(rows)
 * Each function takes the view rows array. Every row includes doc.
 * An empty rows array is an empty string (no header).
 *
 * Quirks the lists actually emit, and the formatters must keep:
 *   header and every row end with a trailing comma; LF only
 *   quote a value only when it is truthy and length > 0, then trim
 *   numbers and true are unquoted; 0, false, and empty are omitted
 *   service.activity is the only field that turns " into ''
 *
 * Where the formatters intentionally differ from the lists: every quoted cell
 * doubles embedded quotes, and a cell that starts with =, +, -, or @ gets a
 * leading single quote so spreadsheets keep it as text.
 *   Alpha/Bravo gain a space after the word, then the cell is trimmed,
 *   so Alpha4 becomes "Alpha 4" and a bus of Alpha stays "Alpha"
 *   pair names split on spaces; a single token is the last name
 *   guardian paid/exempt are Y/N; veterans leave those cells blank
 *   training is "* " plus the class when training_complete is set
 *   a veteran copies a guardian's training only when that guardian's _id
 *   already appeared in the same result (a veterans-only result stays blank)
 *   conflict is vet_type or WWII, and it is not cleared on the next row,
 *   so a following guardian repeats the previous veteran's conflict
 *   emerg_contact email falls back to alt_contact email
 *   callcenterfollowup sets training on the guardian row only
 *   tourlead groups by row.key[1], one row per pair, first guardian only;
 *   an unpaired veteran or guardian still emits a row; shirt size is
 *   apparel.shirt_size when apparel is present, otherwise shirt.size
 */
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { sampleExportRows } from './fixtures/export-csv-rows.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(repoRoot, 'test', 'fixtures', 'couchdb-lists');
const exportCsvHref = '../models/export_csv.js';

const FLIGHT_LIST = readFileSync(join(fixtureDir, 'flight-csv.js'), 'utf8');
const CALL_LIST = readFileSync(join(fixtureDir, 'callcenterfollowup-csv.js'), 'utf8');
const TOUR_LIST = readFileSync(join(fixtureDir, 'tourlead-csv.js'), 'utf8');

function runList(source, rows) {
    let index = 0;
    let output = '';
    const context = createContext({
        getRow() {
            if (index >= rows.length) {
                return null;
            }
            const row = rows[index];
            index += 1;
            return row;
        },
        send(chunk) {
            output += chunk === undefined || chunk === null ? '' : String(chunk);
        },
        start() {}
    });
    const listFn = runInContext(`(${source})`, context, { filename: 'list.js' });
    listFn({ total_rows: rows.length, offset: 0 }, { query: {} });
    return output;
}

async function loadFormatters() {
    try {
        const mod = await import(exportCsvHref);
        for (const name of ['formatFlightCsv', 'formatCallCenterFollowupCsv', 'formatTourLeadCsv']) {
            expect(mod[name], `models/export_csv.js must export ${name}(rows)`).to.be.a('function');
        }
        return mod;
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            expect.fail(
                'Missing models/export_csv.js. Export formatFlightCsv(rows), '
                + 'formatCallCenterFollowupCsv(rows), and formatTourLeadCsv(rows).'
            );
        }
        throw error;
    }
}

function address() {
    return {
        street: '1 Main',
        city: 'Dayton',
        county: 'Montgomery',
        state: 'OH',
        zip: '45402',
        phone_day: '111',
        phone_eve: '222',
        phone_mbl: '333',
        email: 'a@b.c'
    };
}

function flight(bus, extra = {}) {
    return {
        id: 'SSHF-Apr2026',
        status: 'Active',
        status_note: 'note',
        confirmed_date: '2026-01-01',
        confirmed_by: 'sam',
        training: '',
        training_complete: false,
        training_notes: '',
        paid: false,
        exempt: false,
        seat: '12A',
        nofly: false,
        group: 'G1',
        waiver: 'Yes',
        booksOrdered: '',
        bus,
        ...extra
    };
}

function medical(extra = {}) {
    return {
        review: 'ok',
        experience: 'rn',
        form: 'Yes',
        level: '1',
        alt_level: '2',
        food_restriction: '',
        examRequired: '',
        usesCane: 2,
        usesWalker: 0,
        usesWheelchair: 0,
        usesScooter: 0,
        isWheelchairBound: 0,
        requiresOxygen: 0,
        ...extra
    };
}

function person(id, type) {
    return {
        _id: id,
        _rev: '1-abc',
        type,
        app_date: '2020-01-02',
        birth_date: '1930-05-06',
        gender: 'M',
        name: { first: 'Ada', middle: 'M', last: 'Lovelace', nickname: 'Al' },
        address: address(),
        shirt: { size: 'M' },
        flight: flight('Charlie'),
        medical: medical(),
        call: {
            assigned_to: 'pat',
            how_heard_about: 'web',
            fm_number: 'FM1',
            mail_sent: false,
            email_sent: true,
            notes: 'call note'
        },
        service: { branch: 'Army', rank: 'Sgt', dates: '1942-1945', activity: '' },
        mail_call: {
            name: 'MC',
            address: { phone: '444', email: 'mc@b.c' },
            received: '',
            adopt: '',
            notes: ''
        },
        homecoming: { destination: 'Home' },
        apparel: {
            item: 'jacket',
            jacket_size: 'L',
            shirt_size: 'XL',
            date: '2026-02-01',
            delivery: 'mail',
            notes: 'hem',
            by: 'jo'
        },
        emerg_contact: {
            name: 'Em',
            relation: 'child',
            address: { phone: '555', phone_eve: '556', phone_mbl: '557', email: '' }
        },
        alt_contact: {
            name: 'Alt',
            relation: 'friend',
            address: { phone: '666', phone_eve: '667', phone_mbl: '668', email: 'fallback@b.c' }
        },
        media_ok: 'Y',
        media_interview_ok: '',
        metadata: { created_at: 'c', updated_at: 'u', created_by: 'cb', updated_by: 'ub' }
    };
}

function asRows(docs) {
    return docs.map((doc) => ({
        id: doc._id,
        key: ['SSHF-Apr2026', doc.type],
        value: null,
        doc
    }));
}

function flightQuirkRows() {
    const vetEarly = person('vet-early', 'Veteran');
    delete vetEarly.vet_type;
    vetEarly.flight = flight('Alpha4', { status_note: '   ' });
    vetEarly.name = { first: '  Ziggy  ', middle: '', last: 'Early', nickname: '' };
    vetEarly.guardian = { id: 'grd-1', name: 'Cher' };
    vetEarly.service = { branch: 'Army', rank: 'Sgt', dates: '1942-1945', activity: 'Said "no"' };
    vetEarly.medical = medical({ review: 'ok', usesCane: 2, usesWalker: 0, food_restriction: '' });
    vetEarly.media_ok = '';

    const grd1 = person('grd-1', 'Guardian');
    grd1.vet_type = 'ShouldNotUse';
    grd1.flight = flight('Bravo2', {
        training: 'Orientation',
        training_complete: true,
        paid: true,
        exempt: false,
        nofly: true
    });
    grd1.veteran = { pairings: [{ id: 'vet-late', name: 'John Paul Jones' }] };
    grd1.medical = medical({ experience: 'RN', review: '' });
    grd1.service = { branch: 'Navy', rank: '', dates: '', activity: '' };

    const vetLate = person('vet-late', 'Veteran');
    vetLate.vet_type = 'Korea';
    vetLate.flight = flight('Charlie');
    vetLate.guardian = { id: 'grd-1', name: 'Mary Jane Watson' };
    vetLate.name = { first: 'Ada', middle: 'Q', last: 'Late', nickname: 'Say "hi"' };

    const grd2 = person('grd-2', 'Guardian');
    grd2.vet_type = 'ShouldNotUse';
    grd2.flight = flight('Alpha', {
        training: 'Classroom',
        training_complete: false,
        paid: false,
        exempt: true
    });
    grd2.veteran = { pairings: [] };
    grd2.medical = medical({ experience: 'LPN' });

    return asRows([vetEarly, grd1, vetLate, grd2]);
}

function veteransOnlyRows() {
    const vet = person('vet-only', 'Veteran');
    vet.vet_type = 'Korea';
    vet.flight = flight('Alpha4');
    vet.guardian = { id: 'grd-1', name: 'Mary Jane Watson' };
    vet.name = { first: 'Ada', middle: 'Q', last: 'Only', nickname: 'Ace' };
    return asRows([vet]);
}

function callRows() {
    const vet = person('vet-call', 'Veteran');
    vet.vet_type = 'Korea';
    vet.flight = flight('Alpha4', { training: 'ShouldNotAppear', training_complete: true });
    vet.guardian = { id: 'grd-1', name: 'Mary Jane Watson' };
    vet.name = { first: 'Ada', middle: '', last: 'CallVet', nickname: 'Ace' };
    vet.medical = medical({ requiresOxygen: 0, form: 'Yes', food_restriction: '' });

    const grdY = person('grd-call-y', 'Guardian');
    grdY.name = { first: 'Gina', middle: '', last: 'PaidGuard', nickname: '' };
    grdY.vet_type = 'ShouldNotUse';
    grdY.flight = flight('Bravo2', {
        training: 'Orientation',
        training_complete: true,
        paid: true
    });
    grdY.veteran = { pairings: [{ name: 'John Paul Jones', id: 'vet-call' }] };
    grdY.medical = medical({ requiresOxygen: 4, experience: 'RN', form: 'Yes', food_restriction: '' });
    grdY.call = {
        assigned_to: 'pat',
        how_heard_about: 'web',
        fm_number: 'FM1',
        mail_sent: false,
        email_sent: false,
        notes: 'follow up'
    };

    const grdN = person('grd-call-n', 'Guardian');
    grdN.name = { first: 'Ned', middle: '', last: 'UnpaidGuard', nickname: '' };
    grdN.vet_type = 'ShouldNotUse';
    grdN.flight = flight('Charlie', { training: '', paid: false });
    grdN.veteran = { pairings: [] };
    grdN.medical = medical({ requiresOxygen: 0, form: 'Yes' });

    return asRows([vet, grdY, grdN]);
}

function tourRows() {
    const vet = person('vet-pair', 'Veteran');
    vet.vet_type = 'Korea';
    vet.flight = flight('Alpha4', { seat: '1A', group: 'A', nofly: false });
    vet.medical = medical({ level: '2', alt_level: '', review: 'notes', requiresOxygen: 3 });
    vet.apparel = { shirt_size: 'XL' };
    vet.shirt = { size: 'M-IGNORED' };
    vet.name = { first: 'Ada', middle: 'Q', last: 'Pair', nickname: '' };
    vet.service = { branch: 'Army', rank: 'Sgt', dates: '1942', activity: '' };

    const first = person('grd-first', 'Guardian');
    first.name = { first: 'Ann', middle: '', last: 'First', nickname: '' };
    first.apparel = null;
    first.shirt = { size: 'S' };
    first.flight = flight('Bravo2', { seat: '1B', nofly: false });

    const second = person('grd-second', 'Guardian');
    second.name = { first: 'BeaUnique', middle: '', last: 'SecondUnique', nickname: '' };
    second.apparel = { shirt_size: 'XXL-IGNORED' };
    second.shirt = { size: 'L-IGNORED' };
    second.flight = flight('ZZZ-IGNORED', { seat: '1C-IGNORED', nofly: true });

    const aloneVet = person('vet-alone', 'Veteran');
    aloneVet.vet_type = 'Vietnam';
    aloneVet.flight = flight('Alpha', { seat: '9Z', group: 'B' });
    delete aloneVet.apparel;
    aloneVet.shirt = { size: 'L' };
    aloneVet.name = { first: 'Otto', middle: '', last: 'Alone', nickname: '' };
    aloneVet.medical = medical({ level: '3', review: 'solo', requiresOxygen: 0 });

    const aloneGrd = person('grd-alone', 'Guardian');
    aloneGrd.name = { first: 'Cara', middle: '', last: 'Lone', nickname: '' };
    aloneGrd.apparel = { shirt_size: 'M' };
    aloneGrd.shirt = { size: 'XL-IGNORED' };
    aloneGrd.flight = flight('Bravo', { seat: '8Y', nofly: true });

    return [
        { id: vet._id, key: ['SSHF-Apr2026', 'pair-1', 0], value: null, doc: vet },
        { id: first._id, key: ['SSHF-Apr2026', 'pair-1', 1], value: null, doc: first },
        { id: second._id, key: ['SSHF-Apr2026', 'pair-1', 1], value: null, doc: second },
        { id: aloneVet._id, key: ['SSHF-Apr2026', 'vet-alone', 0], value: null, doc: aloneVet },
        { id: aloneGrd._id, key: ['SSHF-Apr2026', 'grd-alone', 1], value: null, doc: aloneGrd }
    ];
}

function dataLines(csv) {
    expect(csv).to.be.a('string').and.not.include('\r');
    expect(csv.endsWith('\n')).to.equal(true);
    const lines = csv.split('\n').filter((line) => line.length > 0);
    expect(lines.length).to.be.greaterThan(1);
    for (const line of lines) {
        expect(line.endsWith(','), line).to.equal(true);
    }
    expect(lines[0].startsWith('"flight_id",')).to.equal(true);
    return lines;
}

function lineWith(lines, token) {
    const line = lines.find((entry) => entry.includes(token));
    expect(line, token).to.be.a('string');
    return line;
}

describe('frozen CouchDB list CSV fixtures', () => {
    it('runs the route sample rows through every frozen list', () => {
        const flightRows = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'Veteran']);
        const tourSample = sampleExportRows('SSHF-Apr2026', ['SSHF-Apr2026', 'vet-1', 0]);
        for (const [source, rows] of [
            [FLIGHT_LIST, flightRows],
            [CALL_LIST, flightRows],
            [TOUR_LIST, tourSample]
        ]) {
            const csv = runList(source, structuredClone(rows));
            expect(csv.startsWith('"flight_id",')).to.equal(true);
            expect(csv.endsWith('\n')).to.equal(true);
            expect(csv).to.not.include('\r');
        }
    });

    describe('flight-csv', () => {
        it('emits an empty body when there are no rows', () => {
            expect(runList(FLIGHT_LIST, [])).to.equal('');
        });

        it('quotes, trims, and leaves a trailing comma on every line', () => {
            const lines = dataLines(runList(FLIGHT_LIST, structuredClone(flightQuirkRows())));
            const vetEarly = lineWith(lines, '"vet-early"');
            expect(vetEarly).to.include('"Ziggy"');
            expect(vetEarly).to.not.include('  Ziggy');
            expect(vetEarly).to.include('"Active",""');
            expect(vetEarly).to.include('"Said \'\'no\'\'"');
            expect(vetEarly).to.not.include('Said "no"');
            expect(vetEarly).to.include('"ok",2,,,,,,"Army"');
            expect(vetEarly).to.include('"FM1",,true,"Active"');
            expect(vetEarly).to.include('"None"');
            expect(vetEarly.match(/fallback@b\.c/g)).to.have.length(2);
            const vetLate = lineWith(lines, '"vet-late"');
            expect(vetLate).to.include('"Say "hi""');
        });

        it('keeps bus spacing, pair names, paid/exempt, training inheritance, and conflict', () => {
            const lines = dataLines(runList(FLIGHT_LIST, structuredClone(flightQuirkRows())));
            const vetEarly = lineWith(lines, '"vet-early"');
            const grd1 = lineWith(lines, '"grd-1"');
            const vetLate = lineWith(lines, '"vet-late"');
            const grd2 = lineWith(lines, '"grd-2"');

            expect(vetEarly).to.include('"Cher","Alpha 4"');
            expect(vetEarly).to.include('"WWII"');
            expect(vetEarly).to.not.include('Orientation');
            expect(vetEarly).to.include('"sam",,,,,"12A"');

            expect(grd1).to.include('"* Orientation",,"Y","N"');
            expect(grd1).to.include('"12A",true,"G1"');
            expect(grd1).to.include('"John","Paul Jones"');
            expect(grd1).to.include('"Bravo 2"');
            expect(grd1).to.include('"WWII"');
            expect(grd1).to.not.include('ShouldNotUse');

            expect(vetLate).to.include('"* Orientation"');
            expect(vetLate).to.include('"Korea"');
            expect(vetLate).to.include('"Mary","Jane Watson"');
            expect(vetLate).to.include('"Charlie"');

            expect(grd2).to.include('"Classroom",,"N","Y"');
            expect(grd2).to.include('"Alpha","Home"');
            expect(grd2).to.not.include('"Alpha "');
            expect(grd2).to.include('"Korea"');
            expect(grd2).to.not.include('"WWII"');
            expect(grd2).to.not.include('ShouldNotUse');
        });

        it('leaves veteran training blank when that guardian is not in the result', () => {
            const lines = dataLines(runList(FLIGHT_LIST, structuredClone(veteransOnlyRows())));
            const vet = lineWith(lines, '"vet-only"');
            expect(vet).to.include('"Korea"');
            expect(vet).to.include('"Mary","Jane Watson"');
            expect(vet).to.not.include('*');
            expect(vet).to.not.include('Orientation');
        });
    });

    describe('callcenterfollowup-csv', () => {
        it('emits an empty body when there are no rows', () => {
            expect(runList(CALL_LIST, [])).to.equal('');
        });

        it('computes training on the guardian row and does not reset conflict', () => {
            const lines = dataLines(runList(CALL_LIST, structuredClone(callRows())));
            const vet = lineWith(lines, '"CallVet"');
            const paid = lineWith(lines, '"PaidGuard"');
            const unpaid = lineWith(lines, '"UnpaidGuard"');

            expect(vet).to.not.include('ShouldNotAppear');
            expect(vet).to.not.include('"Y"');
            expect(vet).to.not.include('"N"');
            expect(vet).to.include('"Korea"');
            expect(vet).to.include('"Yes",,"1"');
            expect(vet).to.include('"Mary","Jane Watson"');
            expect(vet).to.include('"Alpha 4"');

            expect(paid).to.include('"* Orientation"');
            expect(paid).to.include('"None","Y","* Orientation"');
            expect(paid).to.include('"Yes",4,"1"');
            expect(paid).to.include('"John","Paul Jones"');
            expect(paid).to.include('"Bravo 2"');
            expect(paid).to.include('"Korea"');
            expect(paid).to.not.include('ShouldNotUse');

            expect(unpaid).to.include('"None","N",');
            expect(unpaid).to.not.include('Orientation');
            expect(unpaid).to.include('"Korea"');
            expect(unpaid).to.not.include('ShouldNotUse');
            expect(lines[0].endsWith(',')).to.equal(true);
        });
    });

    describe('tourlead-csv', () => {
        it('emits an empty body when there are no rows', () => {
            expect(runList(TOUR_LIST, [])).to.equal('');
        });

        it('groups by pairing id, keeps the first guardian, and still emits unpaired people', () => {
            const csv = runList(TOUR_LIST, structuredClone(tourRows()));
            const lines = dataLines(csv);
            expect(csv).to.not.include('BeaUnique');
            expect(csv).to.not.include('SecondUnique');
            expect(csv).to.not.include('XXL-IGNORED');
            expect(csv).to.not.include('1C-IGNORED');
            expect(csv).to.not.include('ZZZ-IGNORED');
            expect(csv).to.not.include('M-IGNORED');
            expect(csv).to.not.include('L-IGNORED');
            expect(csv).to.not.include('XL-IGNORED');

            const paired = lineWith(lines, '"Ann"');
            expect(paired).to.include('"notes",3,"Korea"');
            expect(paired).to.include('"Alpha 4"');
            expect(paired).to.include('"XL"');
            expect(paired).to.include('"S","Ann","First"');
            expect(paired).to.include('"Bravo 2",,');

            const aloneVet = lineWith(lines, '"Otto"');
            expect(aloneVet).to.include('"solo",,"Vietnam"');
            expect(aloneVet).to.include('"Alpha","Otto"');
            expect(aloneVet).to.include('"L","9Z"');

            const aloneGrd = lineWith(lines, '"Cara"');
            expect(aloneGrd).to.include('"8Y","M","Cara","Lone","Bravo",true,');
            expect(aloneGrd).to.not.include('"Korea"');
            expect(aloneGrd).to.not.include('"Vietnam"');
            expect(aloneGrd).to.not.include('"WWII"');
        });
    });
});

describe('models/export_csv.js', () => {
    async function matches(listSource, formatName, rows, escapeCells = (csv) => csv) {
        const expected = escapeCells(runList(listSource, structuredClone(rows)));
        const mod = await loadFormatters();
        expect(mod[formatName](structuredClone(rows))).to.equal(expected);
    }

    it('formatFlightCsv matches the flight-csv list, with embedded quotes doubled', async () => {
        await matches(FLIGHT_LIST, 'formatFlightCsv', flightQuirkRows(), (csv) => {
            expect(csv).to.include('"Say "hi""');
            return csv.replace('"Say "hi""', '"Say ""hi"""');
        });
    });

    it('formatFlightCsv matches the flight-csv list for veterans only', async () => {
        await matches(FLIGHT_LIST, 'formatFlightCsv', veteransOnlyRows());
    });

    it('formatFlightCsv matches the flight-csv list for an empty result', async () => {
        await matches(FLIGHT_LIST, 'formatFlightCsv', []);
    });

    it('formatCallCenterFollowupCsv matches the callcenterfollowup-csv list', async () => {
        await matches(CALL_LIST, 'formatCallCenterFollowupCsv', callRows());
    });

    it('formatCallCenterFollowupCsv matches the callcenterfollowup-csv list for an empty result', async () => {
        await matches(CALL_LIST, 'formatCallCenterFollowupCsv', []);
    });

    it('formatTourLeadCsv matches the tourlead-csv list', async () => {
        await matches(TOUR_LIST, 'formatTourLeadCsv', tourRows());
    });

    it('formatTourLeadCsv matches the tourlead-csv list for an empty result', async () => {
        await matches(TOUR_LIST, 'formatTourLeadCsv', []);
    });
});
