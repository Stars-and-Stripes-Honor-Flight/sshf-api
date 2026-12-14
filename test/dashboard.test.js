/**
 * Home page dashboard contract.
 *
 * models/dashboard.js exports foldWaitlistCounts(rows),
 * summarizeFlight(flight, rows), DASHBOARD_CACHE_TTL_MS, and
 * clearDashboardCache(). routes/dashboard.js exports getDashboard(req, res).
 * Neither module fetches. getDashboard reads DB_URL and DB_NAME per request.
 * req.dashboardNow(), when it is a function, is the clock in epoch ms.
 *
 * Waitlist counts come from waitlist_veterans rows with include_docs.
 * The view key is the tier-date string and is not the bucket.
 * Confirmed, seated, mail, training, and medical form are read from row.doc.
 * The view value in these fixtures says the opposite.
 *
 * The modules are not implemented yet. These tests fail until they are.
 */
import { expect } from 'chai';
import sinon from 'sinon';
import { VET_TYPES } from '../models/veteran.js';
import { VIEW_PAGE_SIZE } from '../utils/exact_view.js';

const modelModule = await loadOptional('../models/dashboard.js', 'models/dashboard.js is not implemented');
const routeModule = await loadOptional('../routes/dashboard.js', 'routes/dashboard.js is not implemented');

const FLIGHT_PAST = 'flight-past';
const FLIGHT_NEXT = 'flight-next';
const PAST_NAME = 'SSHF-Test-2020';
const NEXT_NAME = 'SSHF-Test-2026';
const PERSON_TOKEN = 'Hiddenvet';
const PERSON_ID = 'person-hidden-1';

async function loadOptional(specifier, message) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error(message) };
        }
        throw error;
    }
}

function model() {
    if (modelModule.error) {
        throw modelModule.error;
    }
    for (const name of [
        'foldWaitlistCounts',
        'summarizeFlight',
        'clearDashboardCache'
    ]) {
        if (typeof modelModule[name] !== 'function') {
            throw new Error(`models/dashboard.js must export ${name}`);
        }
    }
    if (modelModule.DASHBOARD_CACHE_TTL_MS !== 60000) {
        throw new Error('models/dashboard.js must export DASHBOARD_CACHE_TTL_MS as 60000');
    }
    return modelModule;
}

function handler() {
    model();
    if (routeModule.error) {
        throw routeModule.error;
    }
    if (typeof routeModule.getDashboard !== 'function') {
        throw new Error('routes/dashboard.js must export getDashboard');
    }
    return routeModule.getDashboard;
}

function zeroTypes() {
    return Object.fromEntries(VET_TYPES.map((type) => [type, 0]));
}

const WAITLIST_STATUSES = ['Active', 'Future-Fall', 'Future-Spring', 'Future-PostRestriction'];

function waitlistRow(id, vetType, status = 'Active', key = '4-1955-07-27') {
    const doc = {
        _id: id,
        type: 'Veteran',
        name: { first: PERSON_TOKEN, last: 'Example' },
        flight: { id: 'None', status, group: '' }
    };
    if (vetType !== undefined) {
        doc.vet_type = vetType;
    }
    return { id, key, value: '', doc };
}

function flightDoc(fields) {
    return {
        _id: fields.id,
        _rev: '1-test',
        type: 'Flight',
        name: fields.name,
        flight_date: fields.flightDate,
        capacity: fields.capacity ?? 40,
        completed: Object.prototype.hasOwnProperty.call(fields, 'completed') ? fields.completed : false
    };
}

function pairingRow(fields) {
    const flight = {
        id: fields.flightName,
        status: fields.status || 'Active',
        nofly: fields.nofly === true
    };
    if (Object.prototype.hasOwnProperty.call(fields, 'seat')) {
        if (fields.seat !== undefined) {
            flight.seat = fields.seat;
        }
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'confirmedDate')) {
        if (fields.confirmedDate !== undefined) {
            flight.confirmed_date = fields.confirmedDate;
        }
    } else {
        flight.confirmed_date = fields.confirmed ? '2026-01-02' : '';
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'trainingRaw')) {
        if (fields.trainingRaw !== undefined) {
            flight.training_complete = fields.trainingRaw;
        }
    } else if (Object.prototype.hasOwnProperty.call(fields, 'trainingComplete')) {
        flight.training_complete = fields.trainingComplete === true;
    }
    const doc = {
        _id: fields.id,
        type: fields.type,
        name: { first: PERSON_TOKEN, last: 'Example' },
        flight
    };
    if (Object.prototype.hasOwnProperty.call(fields, 'mailRaw')) {
        if (fields.mailRaw !== undefined) {
            doc.mail_call = { received: fields.mailRaw };
        }
    } else if (fields.mailReceived === true) {
        doc.mail_call = { received: true };
    } else if (fields.mailReceived === false) {
        doc.mail_call = { received: false };
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'medicalFormRaw')) {
        if (fields.medicalFormRaw !== undefined) {
            doc.medical = { form: fields.medicalFormRaw };
        }
    } else if (fields.medicalForm === true) {
        doc.medical = { form: true };
    } else if (fields.medicalForm === false) {
        doc.medical = { form: false };
    }
    if (fields.type === 'Guardian') {
        doc.crew = {
            crew_position: fields.crewPosition || '',
            comms_username: fields.crewPosition ? 'crew-user' : ''
        };
    }
    const confirmedOnDoc = typeof flight.confirmed_date === 'string' && flight.confirmed_date.length > 0;
    const seatedOnDoc = typeof flight.seat === 'string' && flight.seat.length > 0;
    const trainedOnDoc = flight.training_complete === true;
    return {
        id: fields.id,
        key: [fields.flightName, fields.id, fields.type === 'Guardian' ? 1 : 0],
        value: {
            type: fields.type,
            id: fields.id,
            name_first: PERSON_TOKEN,
            name_last: 'Example',
            bus: 'Alpha1',
            seat: seatedOnDoc ? '' : '9Z',
            nofly: fields.nofly ? 'nofly' : '',
            confirmed: confirmedOnDoc ? 'unconfirmed' : '',
            training_complete: trainedOnDoc ? false : 'true',
            pairing: ''
        },
        doc
    };
}

function category(assigned, confirmed, seated, extra) {
    return { assigned, confirmed, seated, ...extra };
}

describe('dashboard model', () => {
    it('folds waitlist documents across all waitlist statuses and keeps each stored type', () => {
        const { foldWaitlistCounts } = model();
        const rows = [
            waitlistRow('wwii-active', 'WWII', 'Active', '1-2024-04-04'),
            waitlistRow('wwii-fall', 'WWII', 'Future-Fall', '4-1990-01-01'),
            waitlistRow('wwii-spring', 'WWII', 'Future-Spring', '4-1980-01-01'),
            waitlistRow('korea-1', 'Korea', 'Future-Spring', '4-1955-07-27'),
            waitlistRow('korea-2', 'Korea', 'Future-Spring', '4-1955-07-27'),
            waitlistRow('korea-3', 'Korea', 'Future-Spring', '4-1955-07-27'),
            waitlistRow('korea-4', 'Korea', 'Future-Spring', '4-1955-07-27'),
            waitlistRow('cold-war', 'Cold War', 'Active', '4-2001-01-01'),
            waitlistRow('gulf', 'Gulf War', 'Future-PostRestriction', '4-2001-01-01'),
            waitlistRow('afghanistan', 'Afghanistan', 'Active', '4-2001-01-01'),
            waitlistRow('iraq', 'Iraq', 'Active', '4-2001-01-01'),
            waitlistRow('other', 'Other', 'Active', '4-2001-01-01'),
            waitlistRow('modern-1', 'Modern', 'Active', '4-2001-01-01'),
            waitlistRow('modern-2', 'Modern', 'Active', '4-2001-01-01'),
            waitlistRow('modern-3', 'Modern', 'Active', '4-2001-01-01')
        ];
        expect(WAITLIST_STATUSES).to.include.members(rows.map((row) => row.doc.flight.status));
        const counts = foldWaitlistCounts(rows);
        expect(counts).to.deep.equal({
            ...zeroTypes(),
            WWII: 3,
            Korea: 4,
            'Cold War': 1,
            'Gulf War': 1,
            Afghanistan: 1,
            Iraq: 1,
            Other: 1,
            Modern: 3
        });
    });

    it('counts a missing, null, or blank vet_type as WWII', () => {
        const { foldWaitlistCounts } = model();
        const counts = foldWaitlistCounts([
            waitlistRow('type-missing', undefined),
            waitlistRow('type-null', null),
            waitlistRow('type-blank', ''),
            waitlistRow('stored-korea', 'Korea')
        ]);
        expect(counts.WWII).to.equal(3);
        expect(counts.Korea).to.equal(1);
    });

    it('ignores a status outside the waitlist, an assigned veteran, a guardian, and a row with no document', () => {
        const { foldWaitlistCounts } = model();
        const assigned = waitlistRow('assigned', 'Vietnam', 'Active');
        assigned.doc.flight.id = 'SSHF-Test-2026';
        const guardian = waitlistRow('guardian', 'Korea', 'Active');
        guardian.doc.type = 'Guardian';
        const counts = foldWaitlistCounts([
            waitlistRow('flown', 'Vietnam', 'Flown'),
            waitlistRow('removed', 'Vietnam', 'Removed'),
            waitlistRow('deceased', 'Vietnam', 'Deceased'),
            assigned,
            guardian,
            { id: 'gone', key: '1-2020-01-01', value: null, doc: null },
            waitlistRow('active', 'Vietnam', 'Active')
        ]);
        expect(counts.Vietnam).to.equal(1);
        expect(counts.WWII).to.equal(0);
        expect(counts.Korea).to.equal(0);
        expect(counts).to.not.have.property('guardians');
    });

    it('counts veterans, guardians, and crew from crew.crew_position', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 40 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-1', type: 'Veteran', flightName: NEXT_NAME }),
            pairingRow({ id: 'guard-1', type: 'Guardian', flightName: NEXT_NAME, crewPosition: '' }),
            pairingRow({ id: 'crew-1', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Medical Team' }),
            pairingRow({ id: 'crew-legacy', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Medical Lead' })
        ]);
        expect(summary.veterans.assigned).to.equal(1);
        expect(summary.guardians.assigned).to.equal(1);
        expect(summary.crew.assigned).to.equal(2);
        expect(summary.available_seats).to.equal(36);
    });

    it('includes nofly people in assigned counts and available seats', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 10 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-fly', type: 'Veteran', flightName: NEXT_NAME }),
            pairingRow({ id: 'vet-nofly', type: 'Veteran', flightName: NEXT_NAME, nofly: true }),
            pairingRow({ id: 'guard-nofly', type: 'Guardian', flightName: NEXT_NAME, nofly: true })
        ]);
        expect(summary.veterans.assigned).to.equal(2);
        expect(summary.guardians.assigned).to.equal(1);
        expect(summary.crew.assigned).to.equal(0);
        expect(summary.available_seats).to.equal(7);
    });

    it('counts confirmed, seated, mail received, training complete, and medical form on that same population', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 20 });
        const summary = summarizeFlight(flight, [
            pairingRow({
                id: 'vet-ready',
                type: 'Veteran',
                flightName: NEXT_NAME,
                confirmed: true,
                seat: '14A',
                mailReceived: true,
                medicalForm: true,
                nofly: true
            }),
            pairingRow({
                id: 'vet-open',
                type: 'Veteran',
                flightName: NEXT_NAME,
                seat: '',
                mailReceived: false,
                medicalForm: false
            }),
            pairingRow({
                id: 'guard-ready',
                type: 'Guardian',
                flightName: NEXT_NAME,
                confirmed: true,
                seat: '2B',
                trainingComplete: true,
                medicalForm: true
            }),
            pairingRow({
                id: 'guard-open',
                type: 'Guardian',
                flightName: NEXT_NAME,
                trainingComplete: false,
                medicalForm: false
            }),
            pairingRow({
                id: 'crew-ready',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Bus Captain',
                confirmed: true,
                seat: '1A',
                trainingComplete: true,
                medicalForm: true
            }),
            pairingRow({
                id: 'crew-open',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Tour Lead'
            })
        ]);
        expect(summary.veterans).to.deep.equal(category(2, 1, 1, { mail_received: 1, medical_form: 1 }));
        expect(summary.guardians).to.deep.equal(category(2, 1, 1, { training_complete: 1, medical_form: 1 }));
        expect(summary.crew).to.deep.equal(category(2, 1, 1, { training_complete: 1, medical_form: 1 }));
        expect(summary.veterans).to.not.have.property('training_complete');
        expect(summary.guardians).to.not.have.property('mail_received');
        expect(summary.crew).to.not.have.property('mail_received');
    });

    it('counts a guardian emitted twice once, and includes Removed and Deceased people', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 10 });
        const crew = pairingRow({
            id: 'crew-twice',
            type: 'Guardian',
            flightName: NEXT_NAME,
            crewPosition: 'Photographer'
        });
        const summary = summarizeFlight(flight, [
            crew,
            { ...crew, key: [NEXT_NAME, 'vet-other', 1] },
            pairingRow({ id: 'vet-removed', type: 'Veteran', flightName: NEXT_NAME, status: 'Removed' }),
            pairingRow({ id: 'vet-deceased', type: 'Veteran', flightName: NEXT_NAME, status: 'Deceased' })
        ]);
        expect(summary.crew.assigned).to.equal(1);
        expect(summary.veterans.assigned).to.equal(2);
        expect(summary.available_seats).to.equal(7);
    });

    it('counts confirmed and seated only for a non-empty string on the document', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 20 });
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-missing', type: 'Veteran', flightName: NEXT_NAME, confirmedDate: undefined, seat: undefined }),
            pairingRow({ id: 'vet-bool', type: 'Veteran', flightName: NEXT_NAME, confirmedDate: true, seat: true }),
            pairingRow({ id: 'vet-set', type: 'Veteran', flightName: NEXT_NAME, confirmedDate: '2026-03-01', seat: '14A' }),
            pairingRow({ id: 'guard-null', type: 'Guardian', flightName: NEXT_NAME, confirmedDate: null, seat: null }),
            pairingRow({ id: 'guard-spaces', type: 'Guardian', flightName: NEXT_NAME, confirmedDate: ' ', seat: ' ' }),
            pairingRow({ id: 'crew-empty', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Bus Captain', confirmedDate: '', seat: '' }),
            pairingRow({ id: 'crew-number', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Tour Lead', confirmedDate: 20260102, seat: 14 }),
            pairingRow({ id: 'crew-set', type: 'Guardian', flightName: NEXT_NAME, crewPosition: 'Medical Team', confirmedDate: '2020-01-01', seat: '1A' })
        ]);
        expect(summary.veterans.confirmed).to.equal(1);
        expect(summary.veterans.seated).to.equal(1);
        expect(summary.guardians.confirmed).to.equal(1);
        expect(summary.guardians.seated).to.equal(1);
        expect(summary.crew.confirmed).to.equal(1);
        expect(summary.crew.seated).to.equal(1);
        for (const row of [
            summary.veterans,
            summary.guardians,
            summary.crew
        ]) {
            expect(row.confirmed).to.be.at.most(row.assigned);
            expect(row.seated).to.be.at.most(row.assigned);
        }
    });

    it('counts mail received and training complete only for boolean true', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 20 });
        const missingMail = pairingRow({ id: 'vet-missing', type: 'Veteran', flightName: NEXT_NAME });
        delete missingMail.doc.mail_call;
        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-true', type: 'Veteran', flightName: NEXT_NAME, mailRaw: true }),
            pairingRow({ id: 'vet-string', type: 'Veteran', flightName: NEXT_NAME, mailRaw: 'true' }),
            pairingRow({ id: 'vet-upper', type: 'Veteran', flightName: NEXT_NAME, mailRaw: 'TRUE' }),
            pairingRow({ id: 'vet-false', type: 'Veteran', flightName: NEXT_NAME, mailRaw: false }),
            pairingRow({ id: 'vet-one', type: 'Veteran', flightName: NEXT_NAME, mailRaw: 1 }),
            pairingRow({ id: 'vet-blank', type: 'Veteran', flightName: NEXT_NAME, mailRaw: '' }),
            pairingRow({ id: 'vet-null', type: 'Veteran', flightName: NEXT_NAME, mailRaw: null }),
            missingMail,
            pairingRow({ id: 'guard-true', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: true }),
            pairingRow({ id: 'guard-string', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: 'true' }),
            pairingRow({ id: 'guard-false', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: false }),
            pairingRow({ id: 'guard-null', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: null }),
            pairingRow({ id: 'guard-missing', type: 'Guardian', flightName: NEXT_NAME, trainingRaw: undefined }),
            pairingRow({
                id: 'crew-true',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Medical Team',
                trainingRaw: true
            }),
            pairingRow({
                id: 'crew-string',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'PR',
                trainingRaw: 'true'
            }),
            pairingRow({
                id: 'crew-false',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Tour Lead',
                trainingRaw: false
            })
        ]);
        expect(summary.veterans.mail_received).to.equal(1);
        expect(summary.veterans.assigned).to.equal(8);
        expect(summary.guardians.training_complete).to.equal(1);
        expect(summary.guardians.assigned).to.equal(5);
        expect(summary.crew.training_complete).to.equal(1);
        expect(summary.crew.assigned).to.equal(3);
        expect(summary.veterans).to.not.have.property('training_complete');
        expect(summary.guardians).to.not.have.property('mail_received');
        expect(summary.crew).to.not.have.property('mail_received');
    });

    it('counts medical form only for boolean true across veterans, guardians, and crew', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 30 });

        const vetMissingForm = pairingRow({ id: 'vet-missing-form', type: 'Veteran', flightName: NEXT_NAME });
        vetMissingForm.doc.medical = {};
        const vetMissingMedical = pairingRow({ id: 'vet-missing-med', type: 'Veteran', flightName: NEXT_NAME });
        delete vetMissingMedical.doc.medical;

        const guardMissingForm = pairingRow({ id: 'guard-missing-form', type: 'Guardian', flightName: NEXT_NAME });
        guardMissingForm.doc.medical = {};
        const guardMissingMedical = pairingRow({ id: 'guard-missing-med', type: 'Guardian', flightName: NEXT_NAME });
        delete guardMissingMedical.doc.medical;

        const crewMissingForm = pairingRow({
            id: 'crew-missing-form',
            type: 'Guardian',
            flightName: NEXT_NAME,
            crewPosition: 'Tour Lead'
        });
        crewMissingForm.doc.medical = {};
        const crewMissingMedical = pairingRow({
            id: 'crew-missing-med',
            type: 'Guardian',
            flightName: NEXT_NAME,
            crewPosition: 'PR'
        });
        delete crewMissingMedical.doc.medical;

        const summary = summarizeFlight(flight, [
            pairingRow({ id: 'vet-true', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: true }),
            pairingRow({ id: 'vet-false', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: false }),
            vetMissingForm,
            vetMissingMedical,
            pairingRow({ id: 'vet-string', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: 'true' }),
            pairingRow({ id: 'vet-upper', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: 'TRUE' }),
            pairingRow({ id: 'vet-one', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: 1 }),
            pairingRow({ id: 'vet-blank', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: '' }),
            pairingRow({ id: 'vet-null', type: 'Veteran', flightName: NEXT_NAME, medicalFormRaw: null }),
            pairingRow({ id: 'guard-true', type: 'Guardian', flightName: NEXT_NAME, medicalFormRaw: true }),
            pairingRow({ id: 'guard-false', type: 'Guardian', flightName: NEXT_NAME, medicalFormRaw: false }),
            guardMissingForm,
            guardMissingMedical,
            pairingRow({ id: 'guard-string', type: 'Guardian', flightName: NEXT_NAME, medicalFormRaw: 'true' }),
            pairingRow({ id: 'guard-one', type: 'Guardian', flightName: NEXT_NAME, medicalFormRaw: 1 }),
            pairingRow({ id: 'guard-null', type: 'Guardian', flightName: NEXT_NAME, medicalFormRaw: null }),
            pairingRow({
                id: 'crew-true',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Medical Team',
                medicalFormRaw: true
            }),
            pairingRow({
                id: 'crew-false',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Bus Captain',
                medicalFormRaw: false
            }),
            crewMissingForm,
            crewMissingMedical,
            pairingRow({
                id: 'crew-string',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Photographer',
                medicalFormRaw: 'true'
            }),
            pairingRow({
                id: 'crew-one',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Flight Lead',
                medicalFormRaw: 1
            }),
            pairingRow({
                id: 'crew-null',
                type: 'Guardian',
                flightName: NEXT_NAME,
                crewPosition: 'Medical Lead',
                medicalFormRaw: null
            })
        ]);

        expect(summary.veterans.medical_form).to.equal(1);
        expect(summary.veterans.assigned).to.equal(9);
        expect(summary.guardians.medical_form).to.equal(1);
        expect(summary.guardians.assigned).to.equal(7);
        expect(summary.crew.medical_form).to.equal(1);
        expect(summary.crew.assigned).to.equal(7);
        for (const bucket of [summary.veterans, summary.guardians, summary.crew]) {
            expect(bucket.medical_form).to.be.at.most(bucket.assigned);
        }
    });

    it('does not double-count medical form for duplicate rows and returns zero on an empty flight', () => {
        const { summarizeFlight } = model();
        const flight = flightDoc({ id: FLIGHT_NEXT, name: NEXT_NAME, flightDate: '2026-11-07', capacity: 10 });
        const vet = pairingRow({
            id: 'vet-twice',
            type: 'Veteran',
            flightName: NEXT_NAME,
            medicalForm: true
        });
        const guard = pairingRow({
            id: 'guard-twice',
            type: 'Guardian',
            flightName: NEXT_NAME,
            medicalForm: true
        });
        const crew = pairingRow({
            id: 'crew-twice',
            type: 'Guardian',
            flightName: NEXT_NAME,
            crewPosition: 'Medical Team',
            medicalForm: true
        });

        const summary = summarizeFlight(flight, [
            vet,
            { ...vet, key: [NEXT_NAME, 'vet-twice-dup', 0] },
            guard,
            { ...guard, key: [NEXT_NAME, 'vet-other-1', 1] },
            crew,
            { ...crew, key: [NEXT_NAME, 'vet-other-2', 1] }
        ]);
        expect(summary.veterans.assigned).to.equal(1);
        expect(summary.veterans.medical_form).to.equal(1);
        expect(summary.guardians.assigned).to.equal(1);
        expect(summary.guardians.medical_form).to.equal(1);
        expect(summary.crew.assigned).to.equal(1);
        expect(summary.crew.medical_form).to.equal(1);

        const empty = summarizeFlight(flight, []);
        expect(empty.veterans).to.deep.equal(category(0, 0, 0, { mail_received: 0, medical_form: 0 }));
        expect(empty.guardians).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));
        expect(empty.crew).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));
    });
});

describe('GET /dashboard', () => {
    let req;
    let res;
    const originalEnv = {};

    beforeEach(() => {
        if (typeof modelModule.clearDashboardCache === 'function') {
            modelModule.clearDashboardCache();
        }
        originalEnv.DB_URL = process.env.DB_URL;
        originalEnv.DB_NAME = process.env.DB_NAME;
        originalEnv.DB_USER = process.env.DB_USER;
        originalEnv.DB_PASS = process.env.DB_PASS;
        process.env.DB_URL = 'http://couch.test';
        process.env.DB_NAME = 'sshf';
        process.env.DB_USER = 'tester';
        process.env.DB_PASS = 'tester-pass';
        req = {
            user: { permissions: ['records:read'], email: 'reader@example.com' },
            dbCookie: 'AuthSession=test-cookie',
            dashboardNow: () => Date.parse('2026-12-04T15:18:00.000Z')
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    });

    function jsonResponse(body, status = 200) {
        return {
            ok: status >= 200 && status < 300,
            status,
            json: async () => body
        };
    }

    function installFetch(pages) {
        global.fetch = sinon.stub().callsFake(async (url) => {
            const href = String(url);
            if (/_find|hf-app-review|flight_status_counts|waitlist_counts|waitlist_veterans_active|waitlist_guardians|flight_assignment/.test(href)) {
                throw new Error(`unexpected fetch ${href}`);
            }
            for (const page of pages) {
                if (page.match(href)) {
                    return jsonResponse(page.body);
                }
            }
            throw new Error(`unmatched fetch ${href}`);
        });
    }

    function samplePages() {
        const past = flightDoc({
            id: FLIGHT_PAST,
            name: PAST_NAME,
            flightDate: '2020-05-01',
            capacity: 10,
            completed: 'false'
        });
        const next = flightDoc({
            id: FLIGHT_NEXT,
            name: NEXT_NAME,
            flightDate: '2026-11-07',
            capacity: 10,
            completed: false
        });
        const done = flightDoc({
            id: 'flight-done',
            name: 'SSHF-Test-2024',
            flightDate: '2024-01-15',
            capacity: 10,
            completed: true
        });
        const doneString = flightDoc({
            id: 'flight-done-string',
            name: 'SSHF-Test-2023',
            flightDate: '2023-06-01',
            capacity: 10,
            completed: 'true'
        });
        return [
            {
                match: (href) => href.includes('/_view/waitlist_veterans'),
                body: {
                    rows: [
                        waitlistRow(PERSON_ID, 'WWII', 'Active', '1-2024-04-04'),
                        waitlistRow('person-hidden-2', 'Korea', 'Future-Fall', '4-1955-07-27'),
                        waitlistRow('person-hidden-3', 'Korea', 'Future-Spring', '4-1999-01-01')
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flights'),
                body: {
                    rows: [
                        { id: done._id, doc: done },
                        { id: next._id, doc: next },
                        { id: doneString._id, doc: doneString },
                        { id: past._id, doc: past }
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flight_pairings') && href.includes(PAST_NAME),
                body: {
                    rows: [
                        pairingRow({
                            id: PERSON_ID,
                            type: 'Veteran',
                            flightName: PAST_NAME,
                            confirmed: true,
                            seat: '3A',
                            mailReceived: true,
                            medicalForm: true
                        })
                    ]
                }
            },
            {
                match: (href) => href.includes('/_view/flight_pairings') && href.includes(NEXT_NAME),
                body: { rows: [] }
            }
        ];
    }

    it('queries the waitlist and flight views and returns the fixed shape', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);

        expect(res.status.called).to.equal(false);
        const body = res.json.firstCall.args[0];
        expect(body).to.have.keys('generated_at', 'waitlist', 'flights');
        expect(body).to.not.have.property('widgets');
        expect(body.generated_at).to.equal('2026-12-04T15:18:00.000Z');
        expect(body.waitlist).to.have.keys('veterans');
        expect(body.waitlist).to.not.have.property('guardians');
        expect(body.waitlist).to.not.have.property('oldest_application_date');
        expect(body.waitlist.veterans).to.deep.equal({ ...zeroTypes(), WWII: 1, Korea: 2 });
        expect(body.flights.map((flight) => flight.id)).to.deep.equal([FLIGHT_PAST, FLIGHT_NEXT]);
        expect(body.flights[0]).to.include({
            id: FLIGHT_PAST,
            name: PAST_NAME,
            flight_date: '2020-05-01',
            capacity: 10,
            available_seats: 9
        });
        expect(body.flights[0].veterans).to.deep.equal(category(1, 1, 1, { mail_received: 1, medical_form: 1 }));
        expect(body.flights[0].guardians).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));
        expect(body.flights[0].crew).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));
        expect(body.flights[1].available_seats).to.equal(10);
        expect(body.flights[1].veterans).to.deep.equal(category(0, 0, 0, { mail_received: 0, medical_form: 0 }));
        expect(body.flights[1].guardians).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));
        expect(body.flights[1].crew).to.deep.equal(category(0, 0, 0, { training_complete: 0, medical_form: 0 }));

        const hrefs = global.fetch.getCalls().map((call) => String(call.args[0]));
        const veteransUrl = hrefs.find((href) => href.includes('/_view/waitlist_veterans'));
        const flightsUrl = hrefs.find((href) => href.includes('/_view/flights'));
        const pastUrl = hrefs.find((href) => href.includes('/_view/flight_pairings') && href.includes(PAST_NAME));
        expect(veteransUrl, 'waitlist_veterans').to.be.a('string');
        expect(veteransUrl).to.include('include_docs=true');
        expect(veteransUrl).to.not.include('limit=');
        expect(veteransUrl).to.not.include('skip=');
        expect(hrefs.some((href) => href.includes('waitlist_counts'))).to.equal(false);
        expect(flightsUrl, 'flights').to.include('limit=500');
        expect(flightsUrl).to.include('include_docs=true');
        expect(flightsUrl).to.include('descending=true');
        const past = new URL(pastUrl);
        expect(JSON.parse(past.searchParams.get('startkey'))).to.deep.equal([PAST_NAME]);
        expect(JSON.parse(past.searchParams.get('endkey'))).to.deep.equal([PAST_NAME, {}]);
        expect(past.searchParams.get('limit')).to.equal(String(VIEW_PAGE_SIZE));
        expect(past.searchParams.get('include_docs')).to.equal('true');
        expect(hrefs.some((href) => href.includes(encodeURIComponent('SSHF-Test-2024')))).to.equal(false);
    });

    it('does not put person names or person ids in the payload', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);
        const serialized = JSON.stringify(res.json.firstCall.args[0]);
        expect(serialized).to.not.include(PERSON_TOKEN);
        expect(serialized).to.not.include('Example');
        expect(serialized).to.not.include(PERSON_ID);
        expect(serialized).to.not.include('name_first');
        expect(serialized).to.not.include('name_last');
        expect(serialized).to.not.include('phone');
        expect(serialized).to.not.include('email');
    });

    it('returns zeros and no flights when the views are empty', async () => {
        const getDashboard = handler();
        installFetch([
            { match: (href) => href.includes('/_view/waitlist_veterans'), body: { rows: [] } },
            { match: (href) => href.includes('/_view/flights'), body: { rows: [] } }
        ]);
        await getDashboard(req, res);
        const body = res.json.firstCall.args[0];
        expect(res.status.called).to.equal(false);
        expect(body.waitlist).to.have.keys('veterans');
        expect(body.waitlist.veterans).to.deep.equal(zeroTypes());
        expect(body.flights).to.deep.equal([]);
    });

    it('returns 503 for a database session error and does not cache it', async () => {
        const getDashboard = handler();
        global.fetch.resolves({ ok: false, status: 401, json: async () => ({}) });
        await getDashboard(req, res);
        expect(res.status.calledWith(503)).to.equal(true);
        expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');

        const callsAfterFailure = global.fetch.callCount;
        res.status.resetHistory();
        res.json.resetHistory();
        global.fetch = sinon.stub().resolves({ ok: false, status: 401, json: async () => ({}) });
        await getDashboard(req, res);
        expect(global.fetch.called).to.equal(true);
        expect(callsAfterFailure).to.be.greaterThan(0);
        expect(res.status.calledWith(503)).to.equal(true);
    });

    it('returns 500 for a failed view and does not cache it', async () => {
        const getDashboard = handler();
        global.fetch.resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'couch-view-down', error: 'internal_server_error' })
        });
        await getDashboard(req, res);
        expect(res.status.calledWith(500)).to.equal(true);
        const body = res.json.firstCall.args[0];
        expect(body).to.have.keys('error');
        expect(body.error).to.be.a('string').and.not.include('couch-view-down');

        res.status.resetHistory();
        res.json.resetHistory();
        global.fetch = sinon.stub().resolves({
            ok: false,
            status: 500,
            json: async () => ({ reason: 'couch-view-down', error: 'internal_server_error' })
        });
        await getDashboard(req, res);
        expect(global.fetch.called).to.equal(true);
        expect(res.status.calledWith(500)).to.equal(true);
    });

    it('serves a cached body inside 60 seconds and refreshes at 60 seconds', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        const start = Date.parse('2026-12-04T15:18:00.000Z');
        req.dashboardNow = () => start;
        await getDashboard(req, res);
        const callsAfterBuild = global.fetch.callCount;
        expect(callsAfterBuild).to.be.greaterThan(0);

        const again = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        req.dashboardNow = () => start + 59999;
        await getDashboard(req, again);
        expect(global.fetch.callCount).to.equal(callsAfterBuild);
        expect(again.json.firstCall.args[0]).to.deep.equal(res.json.firstCall.args[0]);

        req.dashboardNow = () => start + 60000;
        const later = { status: sinon.stub().returnsThis(), json: sinon.spy() };
        await getDashboard(req, later);
        expect(global.fetch.callCount).to.be.greaterThan(callsAfterBuild);
        expect(later.json.firstCall.args[0].generated_at).to.equal('2026-12-04T15:19:00.000Z');
    });

    it('returns the same body to two records:read callers without a second fetch', async () => {
        const getDashboard = handler();
        installFetch(samplePages());
        await getDashboard(req, res);
        const callsAfterBuild = global.fetch.callCount;
        const other = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        await getDashboard({
            ...req,
            user: { permissions: ['records:read'], email: 'other-reader@example.com' }
        }, other);
        expect(global.fetch.callCount).to.equal(callsAfterBuild);
        expect(other.json.firstCall.args[0]).to.deep.equal(res.json.firstCall.args[0]);
    });
});
