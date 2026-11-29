import { expect } from 'chai';
import sinon from 'sinon';
import { FlightDetailPair } from '../models/flight_detail.js';
import { VALID_CREW_POSITIONS } from '../models/guardian.js';

// reports/flight_packet.js exports buildFlightPacket(flight, rows). Rows are
// flight_pairings view rows ({ id, key, value, doc }). The builder returns
// the run body and does not fetch.
const packetModule = await loadOptional('../reports/flight_packet.js');

const FLIGHT_ID = 'flight-doc-1';
const FLIGHT_NAME = 'SSHF-Test-2026';

async function loadOptional(specifier) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error('reports/flight_packet.js is not implemented') };
        }
        throw error;
    }
}

function build(flight, rows) {
    if (packetModule.error) {
        throw packetModule.error;
    }
    if (typeof packetModule.buildFlightPacket !== 'function') {
        throw new Error('reports/flight_packet.js must export buildFlightPacket(flight, rows)');
    }
    const result = packetModule.buildFlightPacket(flight, rows);
    expect(result, 'flight packet body').to.be.an('object');
    expect(result).to.have.keys('report', 'params', 'warnings', 'sections');
    expect(result.report).to.deep.equal({ id: 'flight-packet', title: 'Flight packet' });
    expect(result.params).to.deep.equal({ flightId: flight._id });
    expect(result.warnings).to.be.an('array');
    expect(result.sections).to.be.an('array');
    return result;
}

function flightDoc(overrides = {}) {
    return {
        _id: FLIGHT_ID,
        _rev: '1-test',
        type: 'Flight',
        name: FLIGHT_NAME,
        flight_date: '2026-11-07',
        capacity: 40,
        completed: false,
        stops: { alpha: [], bravo: [] },
        ...overrides
    };
}

function veteran(fields) {
    return {
        _id: fields.id,
        type: 'Veteran',
        name: {
            first: fields.first,
            last: fields.last,
            nickname: fields.nickname || ''
        },
        vet_type: fields.vetType || 'Vietnam',
        service: { branch: fields.branch || 'Army' },
        medical: { level: fields.medLevel ?? '1' },
        flight: {
            id: fields.flightId || FLIGHT_NAME,
            bus: fields.bus || 'Alpha1',
            seat: fields.seat ?? '1',
            status: fields.status || 'Active',
            nofly: fields.nofly === true
        },
        guardian: { id: fields.guardianId || '' }
    };
}

function guardian(fields) {
    const medical = {};
    if (Object.prototype.hasOwnProperty.call(fields, 'experience')) {
        medical.experience = fields.experience;
    }
    if (fields.medLevel !== undefined) {
        medical.level = fields.medLevel;
    }
    return {
        _id: fields.id,
        type: 'Guardian',
        name: { first: fields.first, last: fields.last },
        address: {
            phone_mbl: fields.phoneMbl ?? '',
            phone_day: fields.phoneDay ?? '555-0198',
            phone_eve: fields.phoneEve ?? '555-0199'
        },
        medical,
        flight: {
            id: fields.flightId || FLIGHT_NAME,
            bus: fields.bus || 'Alpha1',
            seat: fields.seat ?? '2',
            status: fields.status || 'Active',
            nofly: fields.nofly === true
        },
        crew: { crew_position: fields.position || '', comms_username: '' }
    };
}

function row(doc, value = {}) {
    return {
        id: doc?._id || 'missing-doc',
        key: [doc?.flight?.id || FLIGHT_NAME, doc?._id || 'missing-doc', 0],
        value,
        doc
    };
}

function section(result, id) {
    const found = result.sections.find((item) => item.id === id);
    expect(found, `section ${id}`).to.exist;
    return found;
}

function rosterColumns(stops) {
    const columns = [
        ['conflict', 'Conflict'],
        ['branch', 'Branch'],
        ['seat', 'Seat'],
        ['medLevel', 'Med Level'],
        ['veteranLast', 'Veteran Last'],
        ['veteranFirst', 'Veteran First'],
        ['guardianLast', 'Guardian Last'],
        ['guardianFirst', 'Guardian First'],
        ['tip', '$']
    ].map(([id, label]) => ({ id, label, type: 'string' }));
    stops.forEach((label, index) => {
        columns.push({ id: `stop_${index + 1}`, label, type: 'string' });
    });
    columns.push({ id: 'warning', label: 'Warning', type: 'string' });
    return columns;
}

const CELL_COLUMNS = [
    { id: 'seat', label: 'Seat', type: 'string' },
    { id: 'last', label: 'Guardian Last', type: 'string' },
    { id: 'first', label: 'Guardian First', type: 'string' },
    { id: 'cellPhone', label: 'Cell number', type: 'string' },
    { id: 'notes', label: 'Notes', type: 'string' }
];

describe('flight packet builder', () => {
    afterEach(() => {
        sinon.restore();
    });

    it('opens roster and cell sections only for colored buses, in Alpha then Bravo order', () => {
        const flight = flightDoc({
            stops: { alpha: ['IAD'], bravo: ['ANC', 'TBD'] }
        });
        const result = build(flight, [
            row(veteran({ id: 'vet-a5', first: 'Ada', last: 'AlphaFive', bus: 'Alpha5', seat: '5' })),
            row(guardian({ id: 'g-a2', first: 'Bea', last: 'AlphaTwo', bus: 'Alpha2', seat: '2' })),
            row(veteran({ id: 'vet-b1', first: 'Cam', last: 'BravoOne', bus: 'Bravo1', seat: '9' })),
            row(veteran({ id: 'vet-none', first: 'Dee', last: 'Nobody', bus: 'None' })),
            row(guardian({ id: 'g-unknown', first: 'Eli', last: 'UnknownBus', bus: 'Alpha6' }))
        ]);

        expect(result.warnings).to.deep.equal([]);
        expect(result.sections.map((item) => item.id)).to.deep.equal([
            'roster:Alpha2',
            'cell:Alpha2',
            'roster:Alpha5',
            'cell:Alpha5',
            'roster:Bravo1',
            'cell:Bravo1'
        ]);
        expect(JSON.stringify(result)).to.not.include('Nobody');
        expect(JSON.stringify(result)).to.not.include('UnknownBus');

        const alphaRoster = section(result, 'roster:Alpha2');
        const alphaCell = section(result, 'cell:Alpha2');
        expect(alphaRoster.title).to.equal('Roster');
        expect(alphaRoster.group).to.equal('Alpha2');
        expect(alphaCell.group).to.equal('Alpha2');
        expect(alphaCell.title).to.be.a('string').and.not.empty;
        expect(alphaRoster.meta).to.deep.equal({
            flightDate: '2026-11-07',
            flightName: FLIGHT_NAME,
            bus: 'Alpha2',
            busLabel: 'Alpha White',
            company: 'Alpha',
            color: 'White',
            stops: ['IAD'],
            busDriver: '',
            busCaptain: '',
            returnTime: ''
        });
        expect(alphaCell.meta).to.deep.equal(alphaRoster.meta);
        expect(section(result, 'cell:Alpha5').rows).to.deep.equal([]);
        expect(result.sections.some((item) => item.id === 'crew:Alpha5')).to.equal(false);

        const bravo = section(result, 'roster:Bravo1');
        expect(bravo.group).to.equal('Bravo1');
        expect(bravo.meta.busLabel).to.equal('Bravo Red');
        expect(bravo.meta.company).to.equal('Bravo');
        expect(bravo.meta.color).to.equal('Red');
        expect(bravo.meta.stops).to.deep.equal(['ANC', 'TBD']);
        expect(bravo.meta.busDriver).to.equal('');
        expect(bravo.meta.returnTime).to.equal('');
        for (const item of result.sections) {
            for (const column of item.columns) {
                expect(column.type, column.id).to.equal('string');
            }
        }
    });

    it('puts a same-bus guardian on the veteran row and leaves a same-bus warning blank', () => {
        const spy = sinon.spy(FlightDetailPair.prototype, 'checkBusMismatch');
        const flight = flightDoc();
        const vet = veteran({
            id: 'vet-1',
            first: 'VetFirst',
            last: 'VetLast',
            nickname: 'Nickname',
            bus: 'Alpha4',
            seat: '3',
            medLevel: '3.5',
            guardianId: 'guard-1'
        });
        const guard = guardian({
            id: 'guard-1',
            first: 'GuardFirst',
            last: 'GuardLast',
            bus: 'Alpha4',
            seat: '14B',
            medLevel: 'D'
        });
        const result = build(flight, [
            row(vet, { pairing: 'wrong-id', bus: 'Bravo5', name_last: 'FromView' }),
            row(guard, { pairing: 'wrong-id', bus: 'Bravo5' })
        ]);

        expect(spy.returnValues).to.include(false);
        const compared = spy.thisValues.some((pair) => {
            const buses = pair.people.map((person) => person.bus);
            const types = pair.people.map((person) => person.type);
            return buses.every((bus) => bus === 'Alpha4')
                && types.includes('Veteran')
                && types.includes('Guardian');
        });
        expect(compared, 'checkBusMismatch sees the same-bus pair').to.equal(true);
        expect(result.warnings).to.deep.equal([]);

        const roster = section(result, 'roster:Alpha4');
        expect(roster.rows).to.deep.equal([{
            kind: 'pair',
            conflict: 'VN',
            branch: 'A',
            seat: '3',
            medLevel: '3.5',
            veteranLast: 'VetLast',
            veteranFirst: 'VetFirst (Nickname)',
            guardianLast: 'GuardLast',
            guardianFirst: 'GuardFirst',
            tip: '',
            warning: ''
        }]);
        expect(roster.columns.map((column) => column.id)).to.not.include('kind');
        expect(result.sections.some((item) => item.id === 'roster:Bravo5')).to.equal(false);
    });

    it('sorts paired rows by veteran last then first, case-insensitively, with empty last names last', () => {
        const flight = flightDoc();
        const people = [
            veteran({ id: 'vet-empty', first: 'NoLast', last: '', bus: 'Alpha1', vetType: 'Cold War', branch: 'Navy', medLevel: '4' }),
            veteran({ id: 'vet-korea', first: 'Kip', last: 'Korea', bus: 'Alpha1', vetType: 'Korea', branch: 'Air Force', medLevel: '6' }),
            veteran({ id: 'vet-bravo', first: 'Bea', last: 'bravo', bus: 'Alpha1', vetType: 'WWII', branch: 'Marines', medLevel: '3.5' }),
            veteran({ id: 'vet-gulf', first: 'Gia', last: 'Gulf', bus: 'Alpha1', vetType: 'Gulf War', branch: 'Coast Guard', medLevel: '2' }),
            veteran({ id: 'vet-alpha', first: 'Alta', last: 'Alpha', bus: 'Alpha1', nickname: 'Lefty', vetType: 'Vietnam', branch: 'Army', medLevel: '1' })
        ];
        const result = build(flight, people.map((doc) => row(doc)));
        const rows = section(result, 'roster:Alpha1').rows;

        expect(rows.map((item) => item.kind)).to.deep.equal(['pair', 'pair', 'pair', 'pair', 'pair']);
        expect(rows.map((item) => [
            item.veteranLast,
            item.veteranFirst,
            item.conflict,
            item.branch,
            item.medLevel,
            item.guardianLast,
            item.warning
        ])).to.deep.equal([
            ['Alpha', 'Alta (Lefty)', 'VN', 'A', '1.0', '', ''],
            ['bravo', 'Bea', 'WWII', 'M', '3.5', '', ''],
            ['Gulf', 'Gia', 'GW', 'CG', '2.0', '', ''],
            ['Korea', 'Kip', 'K', 'AF', '6.0', '', ''],
            ['', 'NoLast', 'CW', 'N', '4.0', '', '']
        ]);
    });

    it('lists unpaired guardians after paired rows, with blank veteran columns and no spacer row', () => {
        const flight = flightDoc();
        const result = build(flight, [
            row(guardian({ id: 'g-aaa', first: 'Ann', last: 'Aaa', bus: 'Alpha1', seat: '4B' })),
            row(veteran({ id: 'vet-z', first: 'Zoe', last: 'Zulu', bus: 'Alpha1', seat: '8' })),
            row(guardian({ id: 'g-zeta', first: 'Zed', last: 'zeta', bus: 'Alpha1', seat: '5' }))
        ]);
        const rows = section(result, 'roster:Alpha1').rows;

        expect(rows.map((item) => item.kind)).to.deep.equal(['pair', 'unpaired', 'unpaired']);
        expect(rows[0].veteranLast).to.equal('Zulu');
        expect(rows[1]).to.deep.equal({
            kind: 'unpaired',
            conflict: '',
            branch: '',
            seat: '4B',
            medLevel: '',
            veteranLast: '',
            veteranFirst: '',
            guardianLast: 'Aaa',
            guardianFirst: 'Ann',
            tip: '',
            warning: ''
        });
        expect(rows[2].guardianLast).to.equal('zeta');
        expect(rows[2].guardianFirst).to.equal('Zed');
        expect(rows.some((item) => item.kind !== 'pair' && item.kind !== 'unpaired')).to.equal(false);
    });

    it('flags a different-bus pair with checkBusMismatch and keeps each person on their own bus', () => {
        const spy = sinon.spy(FlightDetailPair.prototype, 'checkBusMismatch');
        const flight = flightDoc();
        const warning = 'VetLast is on Alpha Green but paired guardian GuardLast is on Bravo Red.';
        const result = build(flight, [
            row(veteran({
                id: 'vet-1',
                first: 'VetFirst',
                last: 'VetLast',
                bus: 'Alpha4',
                seat: '03D',
                guardianId: 'guard-1'
            })),
            row(guardian({
                id: 'guard-1',
                first: 'GuardFirst',
                last: 'GuardLast',
                bus: 'Bravo1',
                seat: '12A'
            }))
        ]);

        expect(spy.returnValues).to.include(true);
        const compared = spy.thisValues.some((pair) => {
            const buses = pair.people.map((person) => person.bus).sort();
            return buses[0] === 'Alpha4' && buses[1] === 'Bravo1';
        });
        expect(compared, 'checkBusMismatch sees Alpha4 and Bravo1').to.equal(true);
        expect(result.warnings).to.deep.equal([warning]);

        const veteranRow = section(result, 'roster:Alpha4').rows[0];
        expect(veteranRow.kind).to.equal('pair');
        expect(veteranRow.seat).to.equal('03D');
        expect(veteranRow.veteranLast).to.equal('VetLast');
        expect(veteranRow.guardianLast).to.equal('');
        expect(veteranRow.guardianFirst).to.equal('');
        expect(veteranRow.warning).to.equal(warning);

        const guardianRow = section(result, 'roster:Bravo1').rows[0];
        expect(guardianRow).to.deep.equal({
            kind: 'unpaired',
            conflict: '',
            branch: '',
            seat: '12A',
            medLevel: '',
            veteranLast: '',
            veteranFirst: '',
            guardianLast: 'GuardLast',
            guardianFirst: 'GuardFirst',
            tip: '',
            warning
        });
        expect(section(result, 'cell:Alpha4').rows).to.deep.equal([]);
        expect(section(result, 'cell:Bravo1').rows.map((item) => item.last)).to.deep.equal(['GuardLast']);
    });

    it('uses the raw bus id in the warning when busLabel is empty', () => {
        const spy = sinon.spy(FlightDetailPair.prototype, 'checkBusMismatch');
        const flight = flightDoc();
        const warning = 'VetLast is on Alpha Green but paired guardian GuardLast is on Alpha6.';
        const result = build(flight, [
            row(veteran({
                id: 'vet-1',
                first: 'VetFirst',
                last: 'VetLast',
                bus: 'Alpha4',
                guardianId: 'guard-1'
            })),
            row(guardian({
                id: 'guard-1',
                first: 'GuardFirst',
                last: 'GuardLast',
                bus: 'Alpha6'
            }))
        ]);

        expect(spy.returnValues).to.include(true);
        const compared = spy.thisValues.some((pair) => {
            const buses = pair.people.map((person) => person.bus);
            return buses.includes('Alpha4') && buses.includes('None');
        });
        expect(compared, 'Alpha6 is normalized to None before checkBusMismatch').to.equal(true);
        expect(result.warnings).to.deep.equal([warning]);
        expect(result.sections.map((item) => item.id)).to.deep.equal(['roster:Alpha4', 'cell:Alpha4']);
        expect(section(result, 'roster:Alpha4').rows[0].warning).to.equal(warning);
        expect(section(result, 'roster:Alpha4').rows[0].guardianLast).to.equal('');
    });

    it('leaves partner columns blank and adds no warning when the guardian is not on the flight', () => {
        const flight = flightDoc();
        const result = build(flight, [
            row(veteran({
                id: 'vet-1',
                first: 'VetFirst',
                last: 'VetLast',
                bus: 'Alpha1',
                guardianId: 'missing-guardian'
            }))
        ]);

        expect(result.warnings).to.deep.equal([]);
        const rosterRow = section(result, 'roster:Alpha1').rows[0];
        expect(rosterRow.kind).to.equal('pair');
        expect(rosterRow.guardianLast).to.equal('');
        expect(rosterRow.guardianFirst).to.equal('');
        expect(rosterRow.warning).to.equal('');
        expect(section(result, 'cell:Alpha1').rows).to.deep.equal([]);
    });

    it('emits two roster rows and one cell row when two veterans share one guardian', () => {
        const flight = flightDoc();
        const guard = guardian({
            id: 'guard-1',
            first: 'GuardFirst',
            last: 'GuardLast',
            bus: 'Alpha1',
            seat: '2'
        });
        const result = build(flight, [
            row(veteran({ id: 'vet-b', first: 'Bea', last: 'Baker', bus: 'Alpha1', guardianId: 'guard-1' })),
            row(guard),
            row(veteran({ id: 'vet-a', first: 'Alta', last: 'Able', bus: 'Alpha1', guardianId: 'guard-1' })),
            row(guard)
        ]);

        const roster = section(result, 'roster:Alpha1');
        expect(roster.rows.map((item) => [item.kind, item.veteranLast, item.guardianLast])).to.deep.equal([
            ['pair', 'Able', 'GuardLast'],
            ['pair', 'Baker', 'GuardLast']
        ]);
        expect(section(result, 'cell:Alpha1').rows).to.deep.equal([{
            seat: '2',
            last: 'GuardLast',
            first: 'GuardFirst',
            cellPhone: '',
            notes: ''
        }]);
    });

    it('builds the cell list from the guardian seat, name, phone_mbl, and medical.experience', () => {
        const flight = flightDoc();
        const result = build(flight, [
            row(veteran({ id: 'vet-a', first: 'Veta', last: 'VetA', bus: 'Alpha1', seat: '99', guardianId: 'g-adams' })),
            row(guardian({
                id: 'g-zoe',
                first: 'Zoe',
                last: 'Nile',
                bus: 'Alpha1',
                seat: '4',
                phoneMbl: '555-0104',
                experience: 'CPR'
            })),
            row(veteran({ id: 'vet-z', first: 'Vetz', last: 'VetZ', bus: 'Alpha1', seat: '98', guardianId: 'g-zoe' })),
            row(guardian({
                id: 'g-miles',
                first: 'Bo',
                last: 'Miles',
                bus: 'Alpha1',
                seat: '2',
                phoneMbl: '555-0102',
                experience: true,
                position: 'Medical Team'
            })),
            row(guardian({
                id: 'g-nile',
                first: 'Ann',
                last: 'Nile',
                bus: 'Alpha1',
                seat: '3',
                phoneMbl: '555-0103',
                experience: ''
            })),
            row(guardian({
                id: 'g-adams',
                first: 'Ann',
                last: 'Adams',
                bus: 'Alpha1',
                seat: '1',
                phoneMbl: '',
                phoneDay: '555-0198',
                phoneEve: '555-0199'
            }))
        ]);

        const cell = section(result, 'cell:Alpha1');
        expect(cell.columns).to.deep.equal(CELL_COLUMNS);
        expect(cell.rows).to.deep.equal([
            { seat: '1', last: 'Adams', first: 'Ann', cellPhone: '', notes: '' },
            { seat: '2', last: 'Miles', first: 'Bo', cellPhone: '555-0102', notes: '' },
            { seat: '3', last: 'Nile', first: 'Ann', cellPhone: '555-0103', notes: '' },
            { seat: '4', last: 'Nile', first: 'Zoe', cellPhone: '555-0104', notes: 'CPR' }
        ]);
        expect(cell.rows.every((item) => !Object.prototype.hasOwnProperty.call(item, 'kind'))).to.equal(true);
        expect(JSON.stringify(cell)).to.not.include('555-0198');
        expect(JSON.stringify(cell)).to.not.include('555-0199');
        expect(JSON.stringify(cell)).to.not.include('VetA');
        expect(JSON.stringify(cell)).to.not.include('VetZ');
        expect(JSON.stringify(cell)).to.not.include('"99"');
    });

    it('puts Bus Captain names in the header and other crew positions in stored order', () => {
        const flight = flightDoc();
        const crew = [
            { id: 'g-photo', first: 'Aaron', last: 'Photo', position: 'Photographer' },
            { id: 'g-ahead', first: 'Zoe', last: 'Ahead', position: 'Fly Ahead' },
            { id: 'g-pr', first: 'Mia', last: 'Public', position: 'PR' },
            { id: 'g-med', first: 'Quinn', last: 'Medic', position: 'Medical Team' },
            { id: 'g-tour', first: 'Bob', last: 'Tour', position: 'Tour Lead' },
            { id: 'g-legacy', first: 'Nina', last: 'Legacy', position: 'Medical Lead' },
            { id: 'g-captain', first: 'Pat', last: 'Captain', position: 'Bus Captain' },
            { id: 'g-plain', first: 'Pat', last: 'Plain', position: '' }
        ].map((fields) => guardian({ ...fields, bus: 'Alpha1', seat: '1' }));
        const captains = [
            guardian({ id: 'g-zoe', first: 'Zoe', last: 'Captain', bus: 'Alpha4', position: 'Bus Captain' }),
            guardian({ id: 'g-ann', first: 'Ann', last: 'Baker', bus: 'Alpha4', position: 'Bus Captain' })
        ];
        const result = build(flight, [...crew, ...captains].map((doc) => row(doc)));

        const roster = section(result, 'roster:Alpha1');
        const footer = section(result, 'crew:Alpha1');
        expect(roster.meta.busCaptain).to.equal('Pat Captain');
        expect(section(result, 'cell:Alpha1').meta.busCaptain).to.equal('Pat Captain');
        expect(footer.meta).to.deep.equal(roster.meta);
        expect(footer.columns.map((column) => column.id)).to.deep.equal(['position', 'last', 'first']);
        for (const column of footer.columns) {
            expect(column.type).to.equal('string');
            expect(column.label).to.be.a('string').and.not.empty;
        }
        expect(footer.rows).to.deep.equal([
            { position: 'Tour Lead', last: 'Tour', first: 'Bob' },
            { position: 'Medical Team', last: 'Medic', first: 'Quinn' },
            { position: 'PR', last: 'Public', first: 'Mia' },
            { position: 'Fly Ahead', last: 'Ahead', first: 'Zoe' },
            { position: 'Photographer', last: 'Photo', first: 'Aaron' },
            { position: 'Medical Lead', last: 'Legacy', first: 'Nina' }
        ]);
        expect(footer.rows.map((item) => item.position)).to.not.include('Bus Captain');
        expect(footer.rows.every((item) => !Object.prototype.hasOwnProperty.call(item, 'kind'))).to.equal(true);
        expect(VALID_CREW_POSITIONS.indexOf('Tour Lead')).to.be.below(VALID_CREW_POSITIONS.indexOf('Photographer'));

        expect(roster.rows.map((item) => item.guardianLast)).to.deep.equal([
            'Ahead', 'Captain', 'Legacy', 'Medic', 'Photo', 'Plain', 'Public', 'Tour'
        ]);
        expect(section(result, 'roster:Alpha4').meta.busCaptain).to.equal('Ann Baker, Zoe Captain');
        expect(result.sections.some((item) => item.id === 'crew:Alpha4')).to.equal(false);
    });

    it('keeps a Fly Ahead guardian with no veteran as an unpaired roster row and a crew row', () => {
        const flight = flightDoc();
        const result = build(flight, [
            row(guardian({
                id: 'g-fly',
                first: 'Zoe',
                last: 'Ahead',
                bus: 'Alpha3',
                seat: '6',
                position: 'Fly Ahead'
            }))
        ]);

        expect(section(result, 'roster:Alpha3').rows).to.deep.equal([{
            kind: 'unpaired',
            conflict: '',
            branch: '',
            seat: '6',
            medLevel: '',
            veteranLast: '',
            veteranFirst: '',
            guardianLast: 'Ahead',
            guardianFirst: 'Zoe',
            tip: '',
            warning: ''
        }]);
        expect(section(result, 'crew:Alpha3').rows).to.deep.equal([
            { position: 'Fly Ahead', last: 'Ahead', first: 'Zoe' }
        ]);
    });

    it('adds a blank tip column and one blank stop column per company label', () => {
        const alphaStops = ['IAD', 'IAD', 'L/K/V'];
        const bravoStops = ['IAD', 'ANC', 'TBD', '911', 'MARINES', 'FDR/MLK'];
        const flight = flightDoc({ stops: { alpha: alphaStops, bravo: bravoStops } });
        const result = build(flight, [
            row(veteran({ id: 'vet-a', first: 'Alta', last: 'Alpha', bus: 'Alpha4', seat: '3' })),
            row(guardian({ id: 'g-b', first: 'Bea', last: 'Bravo', bus: 'Bravo2', seat: '4' }))
        ]);

        const alpha = section(result, 'roster:Alpha4');
        const bravo = section(result, 'roster:Bravo2');
        expect(alpha.columns).to.deep.equal(rosterColumns(alphaStops));
        expect(bravo.columns).to.deep.equal(rosterColumns(bravoStops));
        expect(alpha.meta.stops).to.deep.equal(alphaStops);
        expect(bravo.meta.stops).to.deep.equal(bravoStops);
        expect(alpha.columns.filter((column) => column.label === '$').map((column) => column.id)).to.deep.equal(['tip']);
        for (const roster of [alpha, bravo]) {
            for (const item of roster.rows) {
                expect(item.tip).to.equal('');
                for (const column of roster.columns) {
                    if (column.id.startsWith('stop_')) {
                        expect(item[column.id], column.id).to.equal('');
                    }
                    expect(item[column.id], column.id).to.be.a('string');
                }
            }
        }

        const empty = flightDoc({ stops: { alpha: [], bravo: [] } });
        const emptyRoster = section(build(empty, [
            row(veteran({ id: 'vet-empty', first: 'Alta', last: 'Alpha', bus: 'Alpha1' }))
        ]), 'roster:Alpha1');
        expect(emptyRoster.columns.map((column) => column.id)).to.deep.equal([
            'conflict', 'branch', 'seat', 'medLevel', 'veteranLast', 'veteranFirst',
            'guardianLast', 'guardianFirst', 'tip', 'warning'
        ]);
        expect(emptyRoster.columns.find((column) => column.id === 'tip').label).to.equal('$');

        const omitted = flightDoc();
        delete omitted.stops;
        const omittedRoster = section(build(omitted, [
            row(veteran({ id: 'vet-omit', first: 'Alta', last: 'Alpha', bus: 'Bravo3' }))
        ]), 'roster:Bravo3');
        expect(omittedRoster.columns.map((column) => column.id).some((id) => id.startsWith('stop_'))).to.equal(false);
        expect(omittedRoster.meta.stops).to.deep.equal([]);
        expect(omittedRoster.columns.find((column) => column.id === 'tip').label).to.equal('$');
    });

    it('excludes Removed and Deceased and includes Flown and nofly', () => {
        const flight = flightDoc();
        const result = build(flight, [
            row(veteran({ id: 'vet-removed', first: 'Rem', last: 'RemovedVet', bus: 'Alpha1', status: 'Removed' })),
            row(guardian({ id: 'g-deceased', first: 'Dee', last: 'DeceasedGuard', bus: 'Alpha1', status: 'Deceased' })),
            row(veteran({ id: 'vet-flown', first: 'Flo', last: 'FlownVet', bus: 'Alpha1', seat: '8', status: 'Flown' })),
            row(guardian({ id: 'g-nofly', first: 'Noe', last: 'NoflyGuard', bus: 'Alpha1', seat: '9', nofly: true }))
        ]);

        expect(JSON.stringify(result)).to.not.include('RemovedVet');
        expect(JSON.stringify(result)).to.not.include('DeceasedGuard');
        expect(section(result, 'roster:Alpha1').rows.map((item) => (
            item.veteranLast || item.guardianLast
        ))).to.deep.equal(['FlownVet', 'NoflyGuard']);
        expect(section(result, 'cell:Alpha1').rows.map((item) => item.last)).to.deep.equal(['NoflyGuard']);
    });

    it('skips a row with no doc, a duplicate guardian emit, another flight, and a non-person', () => {
        const flight = flightDoc();
        const twice = guardian({ id: 'g-twice', first: 'Tia', last: 'Twice', bus: 'Alpha1', seat: '2' });
        const result = build(flight, [
            { id: 'no-doc', key: [FLIGHT_NAME, 'no-doc', 0], value: { name_last: 'ShouldSkip', bus: 'Alpha1' }, doc: null },
            row({ _id: 'vol-1', type: 'Volunteer', name: { first: 'Val', last: 'VolunteerLast' }, flight: { id: FLIGHT_NAME, bus: 'Alpha1', status: 'Active' } }),
            row(veteran({
                id: 'vet-doc',
                first: 'Doc',
                last: 'FromDoc',
                bus: 'Alpha1'
            }), { name_last: 'FromView', bus: 'Bravo5' }),
            row(twice),
            row(twice),
            row(veteran({
                id: 'vet-other',
                first: 'Ott',
                last: 'OtherFlight',
                bus: 'Alpha1',
                flightId: `${FLIGHT_NAME}-B`
            }))
        ]);

        expect(result.sections.map((item) => item.id)).to.deep.equal(['roster:Alpha1', 'cell:Alpha1']);
        expect(section(result, 'roster:Alpha1').rows.map((item) => item.veteranLast || item.guardianLast))
            .to.deep.equal(['FromDoc', 'Twice']);
        expect(section(result, 'cell:Alpha1').rows).to.deep.equal([{
            seat: '2',
            last: 'Twice',
            first: 'Tia',
            cellPhone: '',
            notes: ''
        }]);
        const encoded = JSON.stringify(result);
        expect(encoded).to.not.include('ShouldSkip');
        expect(encoded).to.not.include('FromView');
        expect(encoded).to.not.include('VolunteerLast');
        expect(encoded).to.not.include('OtherFlight');
        expect(encoded).to.not.include('Bravo5');
    });

    it('does not fetch and returns an empty packet when no row is on a colored bus', () => {
        global.fetch = sinon.stub().callsFake(() => {
            throw new Error('flight packet builder must not fetch');
        });
        const flight = flightDoc();
        const result = build(flight, [
            row(veteran({ id: 'vet-none', first: 'Dee', last: 'Nobody', bus: 'None' }))
        ]);
        expect(global.fetch.called).to.equal(false);
        expect(result.sections).to.deep.equal([]);
        expect(result.warnings).to.deep.equal([]);
    });

    it('prints blank notes for false-like medical.experience and trims real text', () => {
        const flight = flightDoc();
        const labeled = [
            { id: 'g-false-bool', first: 'Ann', last: 'Bool', experience: false },
            { id: 'g-false-str', first: 'Bea', last: 'Str', experience: 'false' },
            { id: 'g-false-case', first: 'Cam', last: 'Case', experience: ' FALSE ' },
            { id: 'g-blank', first: 'Dee', last: 'Blank', experience: '   ' },
            { id: 'g-null', first: 'Eli', last: 'Nullish', experience: null },
            { id: 'g-text', first: 'Fay', last: 'Text', experience: '  CPR trained  ' }
        ];
        const result = build(flight, [
            ...labeled.map((fields) => row(guardian({ ...fields, bus: 'Alpha1', seat: '1' }))),
            row(guardian({ id: 'g-missing', first: 'Gia', last: 'Missing', bus: 'Alpha1', seat: '1' }))
        ]);

        expect(section(result, 'cell:Alpha1').rows.map((item) => [item.last, item.notes])).to.deep.equal([
            ['Blank', ''],
            ['Bool', ''],
            ['Case', ''],
            ['Missing', ''],
            ['Nullish', ''],
            ['Str', ''],
            ['Text', 'CPR trained']
        ]);
    });

    it('omits a nickname that matches the first name on roster, cell list, crew, and bus captain', () => {
        const flight = flightDoc();
        const vetSame = veteran({
            id: 'vet-lee',
            first: 'Lee',
            last: 'Same',
            nickname: ' lee ',
            bus: 'Alpha1',
            seat: '1',
            guardianId: 'g-diff'
        });
        const guardDiff = guardian({
            id: 'g-diff',
            first: 'Paul',
            last: 'Different',
            bus: 'Alpha1',
            seat: '2'
        });
        guardDiff.name.nickname = 'Skip';
        const captain = guardian({
            id: 'g-cap',
            first: 'Lee',
            last: 'Captain',
            bus: 'Alpha1',
            position: 'Bus Captain',
            seat: '3'
        });
        captain.name.nickname = 'Lee';
        const crewSame = guardian({
            id: 'g-crew',
            first: 'Paul',
            last: 'Crew',
            bus: 'Alpha1',
            position: 'Tour Lead',
            seat: '4'
        });
        crewSame.name.nickname = 'PAUL';
        const crewNick = guardian({
            id: 'g-nick',
            first: 'Quinn',
            last: 'Medic',
            bus: 'Alpha1',
            position: 'Medical Team',
            seat: '5'
        });
        crewNick.name.nickname = 'Doc';

        const result = build(flight, [vetSame, guardDiff, captain, crewSame, crewNick].map((doc) => row(doc)));
        const roster = section(result, 'roster:Alpha1');
        const pair = roster.rows.find((item) => item.veteranLast === 'Same');
        expect(pair.veteranFirst).to.equal('Lee');
        expect(pair.guardianFirst).to.equal('Paul (Skip)');
        expect(roster.rows.find((item) => item.guardianLast === 'Captain').guardianFirst).to.equal('Lee');
        expect(roster.rows.find((item) => item.guardianLast === 'Medic').guardianFirst).to.equal('Quinn (Doc)');
        expect(roster.meta.busCaptain).to.equal('Lee Captain');

        const cell = section(result, 'cell:Alpha1').rows;
        expect(cell.find((item) => item.last === 'Different').first).to.equal('Paul (Skip)');
        expect(cell.find((item) => item.last === 'Captain').first).to.equal('Lee');
        expect(cell.find((item) => item.last === 'Crew').first).to.equal('Paul');
        expect(cell.find((item) => item.last === 'Medic').first).to.equal('Quinn (Doc)');

        const footer = section(result, 'crew:Alpha1').rows;
        expect(footer.find((item) => item.last === 'Crew').first).to.equal('Paul');
        expect(footer.find((item) => item.last === 'Medic').first).to.equal('Quinn (Doc)');
        expect(footer.map((item) => item.last)).to.not.include('Captain');
    });
});
