import { expect } from 'chai';
import { 
    FlightDetailPerson, 
    FlightDetailPair, 
    FlightDetailStats,
    FlightDetailResult,
    VALID_BUSES
} from '../models/flight_detail.js';

describe('Flight Detail Models', () => {
    
    describe('VALID_BUSES', () => {
        it('should contain all expected bus values', () => {
            expect(VALID_BUSES).to.deep.equal([
                'None', 'Alpha1', 'Alpha2', 'Alpha3', 'Alpha4', 'Alpha5',
                'Bravo1', 'Bravo2', 'Bravo3', 'Bravo4', 'Bravo5'
            ]);
        });
    });

    describe('FlightDetailPerson', () => {
        describe('constructor', () => {
            it('should create a FlightDetailPerson with default values', () => {
                const person = new FlightDetailPerson();
                expect(person.type).to.equal('');
                expect(person.id).to.equal('');
                expect(person.name_first).to.equal('');
                expect(person.name_last).to.equal('');
                expect(person.city).to.equal('');
                expect(person.bus).to.equal('None');
                expect(person.seat).to.equal('');
                expect(person.shirt).to.equal('');
                expect(person.fm_number).to.equal('');
                expect(person.assigned_to).to.equal('');
                expect(person.nofly).to.equal(false);
                expect(person.confirmed).to.equal(false);
            });

            it('should create a Veteran with veteran-specific fields', () => {
                const data = {
                    type: 'Veteran',
                    id: 'vet-123',
                    name_first: 'John',
                    name_last: 'Smith',
                    city: 'Chicago, IL',
                    bus: 'Alpha3',
                    seat: '14A',
                    shirt: 'XL',
                    fm_number: 'FM25',
                    assigned_to: 'Caller A',
                    med_limits: '[3/3] wheelchair',
                    group: '583-2'
                };
                const person = new FlightDetailPerson(data);
                expect(person.type).to.equal('Veteran');
                expect(person.fm_number).to.equal('FM25');
                expect(person.assigned_to).to.equal('Caller A');
                expect(person.med_limits).to.equal('[3/3] wheelchair');
                expect(person.group).to.equal('583-2');
                expect(person).to.not.have.property('med_exprnc');
                expect(person).to.not.have.property('training');
            });

            it('should create a Guardian with guardian-specific fields', () => {
                const data = {
                    type: 'Guardian',
                    id: 'guard-456',
                    name_first: 'Jane',
                    name_last: 'Doe',
                    city: 'Milwaukee, WI',
                    bus: 'Bravo2',
                    seat: '7B',
                    shirt: 'L',
                    fm_number: '',
                    assigned_to: 'Caller B',
                    med_exprnc: 'Retired Nurse',
                    training: 'Main [A]',
                    training_complete: true
                };
                const person = new FlightDetailPerson(data);
                expect(person.type).to.equal('Guardian');
                expect(person.fm_number).to.equal('');
                expect(person.assigned_to).to.equal('Caller B');
                expect(person.med_exprnc).to.equal('Retired Nurse');
                expect(person.training).to.equal('Main');
                expect(person.training_complete).to.equal(true);
                expect(person).to.not.have.property('med_limits');
                expect(person).to.not.have.property('group');
            });

            it('should normalize invalid bus to None', () => {
                const person = new FlightDetailPerson({ bus: 'InvalidBus' });
                expect(person.bus).to.equal('None');
            });

            it('should normalize empty bus to None', () => {
                const person = new FlightDetailPerson({ bus: '' });
                expect(person.bus).to.equal('None');
            });

            it('should normalize null bus to None', () => {
                const person = new FlightDetailPerson({ bus: null });
                expect(person.bus).to.equal('None');
            });

            it('should accept valid bus values', () => {
                for (const bus of VALID_BUSES) {
                    const person = new FlightDetailPerson({ bus });
                    expect(person.bus).to.equal(bus);
                }
            });

            it('should parse nofly - string "nofly" treated as true', () => {
                const person = new FlightDetailPerson({ nofly: 'nofly' });
                expect(person.nofly).to.equal(true);
            });

            it('should parse nofly - empty string treated as false', () => {
                const person = new FlightDetailPerson({ nofly: '' });
                expect(person.nofly).to.equal(false);
            });

            it('should parse nofly - boolean true treated as true', () => {
                const person = new FlightDetailPerson({ nofly: true });
                expect(person.nofly).to.equal(true);
            });

            it('should parse confirmed - empty string treated as true (has confirmed_date)', () => {
                const person = new FlightDetailPerson({ confirmed: '' });
                expect(person.confirmed).to.equal(true);
            });

            it('should parse confirmed - "unconfirmed" treated as false', () => {
                const person = new FlightDetailPerson({ confirmed: 'unconfirmed' });
                expect(person.confirmed).to.equal(false);
            });

            it('should parse confirmed - string "confirmed" treated as true', () => {
                const person = new FlightDetailPerson({ confirmed: 'confirmed' });
                expect(person.confirmed).to.equal(true);
            });

            it('should parse confirmed - boolean true treated as true', () => {
                const person = new FlightDetailPerson({ confirmed: true });
                expect(person.confirmed).to.equal(true);
            });

            it('should parse training_complete - string "true" treated as true', () => {
                const person = new FlightDetailPerson({ type: 'Guardian', training_complete: 'true' });
                expect(person.training_complete).to.equal(true);
            });

            it('should parse training_complete - boolean true treated as true', () => {
                const person = new FlightDetailPerson({ type: 'Guardian', training_complete: true });
                expect(person.training_complete).to.equal(true);
            });

            it('should parse training_complete - other values treated as false', () => {
                const person = new FlightDetailPerson({ type: 'Guardian', training_complete: 'yes' });
                expect(person.training_complete).to.equal(false);
            });
        });

        describe('toJSON', () => {
            it('should return veteran properties in JSON format', () => {
                const person = new FlightDetailPerson({
                    type: 'Veteran',
                    id: 'vet-789',
                    name_first: 'Bob',
                    name_last: 'Jones',
                    city: 'Madison, WI',
                    bus: 'Alpha1',
                    seat: '5C',
                    shirt: 'M',
                    fm_number: 'FM38',
                    assigned_to: 'Caller C',
                    nofly: false,
                    confirmed: true,
                    med_limits: '[2/2]',
                    group: 'Group1'
                });
                const json = person.toJSON();
                expect(json).to.have.all.keys([
                    'type', 'id', 'name_first', 'name_last', 'name_middle', 'birth_date', 'gender',
                    'city', 'phone_mbl', 'bus', 'seat', 'shirt', 'fm_number', 'assigned_to',
                    'nofly', 'confirmed', 'medical_form', 'medical_level', 'flight_vaccinated',
                    'apparel_shirt_size', 'apparel_jacket_size', 'apparel_notes',
                    'med_limits', 'group', 'mail_call_received', 'mail_call_adopt',
                    'mail_call_notes', 'medical_alt_level', 'medical_limitations',
                    'medical_review', 'medical_requires_oxygen', 'homecoming_destination'
                ]);
                expect(json.type).to.equal('Veteran');
                expect(json.fm_number).to.equal('FM38');
                expect(json.assigned_to).to.equal('Caller C');
                expect(json.med_limits).to.equal('[2/2]');
            });

            it('should return guardian properties in JSON format', () => {
                const person = new FlightDetailPerson({
                    type: 'Guardian',
                    id: 'guard-abc',
                    name_first: 'Alice',
                    name_last: 'Brown',
                    fm_number: '',
                    assigned_to: 'Caller D',
                    med_exprnc: 'EMT',
                    training: 'Previous [B]',
                    training_complete: true
                });
                const json = person.toJSON();
                expect(json.training).to.equal('Previous');
                expect(json).to.include.all.keys([
                    'type', 'id', 'name_first', 'name_last', 'name_middle', 'birth_date', 'gender',
                    'city', 'phone_mbl', 'bus', 'seat', 'shirt', 'fm_number', 'assigned_to',
                    'nofly', 'confirmed', 'medical_form', 'medical_level', 'flight_vaccinated',
                    'apparel_shirt_size', 'apparel_jacket_size', 'apparel_notes',
                    'med_exprnc', 'training', 'training_complete', 'flight_training_notes',
                    'flight_waiver', 'flight_training_see_doc', 'flight_paid', 'flight_books_ordered'
                ]);
                expect(json.type).to.equal('Guardian');
                expect(json.fm_number).to.equal('');
                expect(json.assigned_to).to.equal('Caller D');
                expect(json.training_complete).to.equal(true);
            });

            it('includes crew on guardian JSON and omits it for veterans', () => {
                const guardian = new FlightDetailPerson({
                    type: 'Guardian',
                    id: 'guard-abc',
                    name_first: 'Alice',
                    name_last: 'Brown',
                    fm_number: '',
                    assigned_to: 'Caller D',
                    med_exprnc: 'EMT',
                    training: 'Previous',
                    training_complete: true,
                    crew: { crew_position: 'Fly Ahead', comms_username: 'Flyer1' }
                }).toJSON();

                expect(guardian.crew).to.deep.equal({
                    crew_position: 'Fly Ahead',
                    comms_username: 'Flyer1'
                });
                expect(guardian).to.have.all.keys([
                    'type', 'id', 'name_first', 'name_last', 'name_middle', 'birth_date', 'gender',
                    'city', 'phone_mbl', 'bus', 'seat', 'shirt', 'fm_number', 'assigned_to',
                    'nofly', 'confirmed', 'medical_form', 'medical_level', 'flight_vaccinated',
                    'apparel_shirt_size', 'apparel_jacket_size', 'apparel_notes',
                    'med_exprnc', 'training', 'training_complete', 'flight_training_notes',
                    'flight_waiver', 'flight_training_see_doc', 'flight_paid', 'flight_books_ordered',
                    'crew'
                ]);

                const missing = new FlightDetailPerson({ type: 'Guardian', id: 'guard-old' }).toJSON();
                expect(missing.crew).to.deep.equal({ crew_position: '', comms_username: '' });

                const veteran = new FlightDetailPerson({
                    type: 'Veteran',
                    id: 'vet-1',
                    name_first: 'John',
                    name_last: 'Vet'
                }).toJSON();
                expect(veteran).to.not.have.property('crew');
            });
        });

        describe('fromViewRow', () => {
            it('should create FlightDetailPerson from view row data', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-xyz',
                    name_first: 'Charlie',
                    name_last: 'Davis',
                    city: 'Green Bay, WI',
                    bus: 'Bravo4',
                    seat: '12D',
                    shirt: 'XL',
                    fm_number: 'FM25',
                    assigned_to: 'Caller E',
                    nofly: 'nofly',
                    confirmed: '',
                    med_limits: '[1/1]',
                    group: ''
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person).to.be.instanceOf(FlightDetailPerson);
                expect(person.type).to.equal('Veteran');
                expect(person.bus).to.equal('Bravo4');
                expect(person.fm_number).to.equal('FM25');
                expect(person.assigned_to).to.equal('Caller E');
                expect(person.nofly).to.equal(true);
                expect(person.confirmed).to.equal(true);
            });

            it('should extract veteran extended fields from row.doc', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-doc-1',
                    name_first: 'Tom',
                    name_last: 'Brown',
                    bus: 'Alpha1',
                    doc: {
                        name: { middle: 'Q' },
                        birth_date: '1945-01-01',
                        gender: 'M',
                        address: { phone_mbl: '555-123-9999' },
                        medical: {
                            form: true,
                            level: '3',
                            alt_level: '2',
                            limitations: 'uses cane',
                            review: 'review note',
                            requiresOxygen: true
                        },
                        mail_call: {
                            received: true,
                            adopt: false,
                            notes: 'mail note'
                        },
                        flight: { vaccinated: true },
                        homecoming: { destination: 'Madison' },
                        apparel: {
                            shirt_size: 'XL',
                            jacket_size: 'L',
                            notes: 'apparel note'
                        }
                    }
                };

                const person = FlightDetailPerson.fromViewRow(row);
                const json = person.toJSON();
                expect(json.name_middle).to.equal('Q');
                expect(json.birth_date).to.equal('1945-01-01');
                expect(json.gender).to.equal('M');
                expect(json.phone_mbl).to.equal('555-123-9999');
                expect(json.medical_form).to.equal(true);
                expect(json.medical_level).to.equal('3');
                expect(json.medical_alt_level).to.equal('2');
                expect(json.medical_limitations).to.equal('uses cane');
                expect(json.medical_review).to.equal('review note');
                expect(json.medical_requires_oxygen).to.equal(true);
                expect(json.mail_call_received).to.equal(true);
                expect(json.mail_call_adopt).to.equal(false);
                expect(json.mail_call_notes).to.equal('mail note');
                expect(json.flight_vaccinated).to.equal(true);
                expect(json.homecoming_destination).to.equal('Madison');
                expect(json.apparel_shirt_size).to.equal('XL');
                expect(json.apparel_jacket_size).to.equal('L');
                expect(json.apparel_notes).to.equal('apparel note');
            });

            it('should extract guardian extended fields from row.doc', () => {
                const row = {
                    type: 'Guardian',
                    id: 'guard-doc-1',
                    name_first: 'Pat',
                    name_last: 'Jones',
                    bus: 'Bravo1',
                    doc: {
                        name: { middle: 'R' },
                        birth_date: '1960-03-12',
                        gender: 'F',
                        address: { phone_mbl: '555-000-1111' },
                        medical: {
                            form: false,
                            level: 'A'
                        },
                        flight: {
                            training_notes: 'needs follow-up',
                            waiver: true,
                            training_see_doc: false,
                            vaccinated: true,
                            paid: true,
                            booksOrdered: 3
                        },
                        apparel: {
                            shirt_size: 'WM',
                            jacket_size: 'M',
                            notes: 'guardian apparel note'
                        }
                    }
                };

                const person = FlightDetailPerson.fromViewRow(row);
                const json = person.toJSON();
                expect(json.name_middle).to.equal('R');
                expect(json.birth_date).to.equal('1960-03-12');
                expect(json.gender).to.equal('F');
                expect(json.phone_mbl).to.equal('555-000-1111');
                expect(json.medical_form).to.equal(false);
                expect(json.medical_level).to.equal('A');
                expect(json.flight_training_notes).to.equal('needs follow-up');
                expect(json.flight_waiver).to.equal(true);
                expect(json.flight_training_see_doc).to.equal(false);
                expect(json.flight_vaccinated).to.equal(true);
                expect(json.flight_paid).to.equal(true);
                expect(json.flight_books_ordered).to.equal(3);
                expect(json.apparel_shirt_size).to.equal('WM');
                expect(json.apparel_jacket_size).to.equal('M');
                expect(json.apparel_notes).to.equal('guardian apparel note');
            });

            it('reads crew from the guardian document and defaults missing crew to empty strings', () => {
                const paired = FlightDetailPerson.fromViewRow({
                    value: { type: 'Guardian', id: 'g-paired' },
                    doc: { crew: { crew_position: 'Photographer', comms_username: 'Photo1' } }
                }).toJSON();
                expect(paired.crew).to.deep.equal({
                    crew_position: 'Photographer',
                    comms_username: 'Photo1'
                });

                const partial = FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    id: 'g-partial',
                    doc: { crew: { crew_position: 'PR' } }
                }).toJSON();
                expect(partial.crew).to.deep.equal({ crew_position: 'PR', comms_username: '' });

                const unpaired = FlightDetailPerson.fromViewRow({
                    value: { type: 'Guardian', id: 'g-unpaired' },
                    doc: {}
                }).toJSON();
                expect(unpaired.crew).to.deep.equal({ crew_position: '', comms_username: '' });

                const veteran = FlightDetailPerson.fromViewRow({
                    value: { type: 'Veteran', id: 'v-1' },
                    doc: { crew: { crew_position: 'PR', comms_username: 'RadioOne' } }
                }).toJSON();
                expect(veteran).to.not.have.property('crew');
            });

            it('should handle missing properties with defaults', () => {
                const row = {};
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.type).to.equal('');
                expect(person.bus).to.equal('None');
                expect(person.fm_number).to.equal('');
                expect(person.assigned_to).to.equal('');
                expect(person.nofly).to.equal(false);
            });

            it('should default extended fields when row.doc is missing nested data', () => {
                const row = {
                    type: 'Guardian',
                    id: 'g-empty-doc',
                    doc: {}
                };
                const person = FlightDetailPerson.fromViewRow(row);
                const json = person.toJSON();
                expect(json.name_middle).to.equal('');
                expect(json.birth_date).to.equal('');
                expect(json.gender).to.equal('');
                expect(json.phone_mbl).to.equal('');
                expect(json.medical_form).to.equal(false);
                expect(json.medical_level).to.equal('');
                expect(json.flight_training_notes).to.equal('');
                expect(json.flight_waiver).to.equal(false);
                expect(json.flight_training_see_doc).to.equal(false);
                expect(json.flight_vaccinated).to.equal(false);
                expect(json.flight_paid).to.equal(false);
                expect(json.flight_books_ordered).to.equal(0);
                expect(json.apparel_shirt_size).to.equal('');
                expect(json.apparel_jacket_size).to.equal('');
                expect(json.apparel_notes).to.equal('');
            });

            it('should parse confirmed string "confirmed" from view row', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    confirmed: 'confirmed'
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.confirmed).to.equal(true);
            });

            it('should handle undefined row input safely', () => {
                const person = FlightDetailPerson.fromViewRow(undefined);
                expect(person).to.be.instanceOf(FlightDetailPerson);
                expect(person.type).to.equal('');
                expect(person.id).to.equal('');
                expect(person.bus).to.equal('None');
            });

            it('should use view value for assigned_to when present', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    assigned_to: 'Caller From View',
                    doc: {
                        call: {
                            assigned_to: 'Caller From Doc'
                        }
                    }
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.assigned_to).to.equal('Caller From View');
            });

            it('should fallback to doc.call.assigned_to when view value is empty', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    assigned_to: '',
                    doc: {
                        call: {
                            assigned_to: 'Caller From Doc'
                        }
                    }
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.assigned_to).to.equal('Caller From Doc');
            });

            it('should use view value for fm_number when present', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    fm_number: 'FM123',
                    doc: {
                        call: {
                            fm_number: 'FM999'
                        }
                    }
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.fm_number).to.equal('FM123');
            });

            it('should fallback to doc.call.fm_number when view value is empty', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    fm_number: '',
                    doc: {
                        call: {
                            fm_number: 'FM999'
                        }
                    }
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.fm_number).to.equal('FM999');
            });

            it('should extract guardian call fields with fallback', () => {
                const row = {
                    type: 'Guardian',
                    id: 'guard-1',
                    assigned_to: '',
                    fm_number: '',
                    doc: {
                        call: {
                            assigned_to: 'Guardian Caller',
                            fm_number: 'FM456'
                        }
                    }
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.assigned_to).to.equal('Guardian Caller');
                expect(person.fm_number).to.equal('FM456');
            });

            it('should strip a trailing medical-level suffix from view training', () => {
                const cases = [
                    ['Main [A]', 'Main'],
                    ['Web [B]', 'Web'],
                    ['Previous [C]', 'Previous'],
                    ['Make-up [D]', 'Make-up'],
                    ['Phone[A]', 'Phone'],
                    ['None  [ B ]', 'None'],
                    ['Web [D]  ', 'Web']
                ];

                for (const [training, expected] of cases) {
                    const person = FlightDetailPerson.fromViewRow({
                        type: 'Guardian',
                        id: 'guard-suffix',
                        training
                    });
                    expect(person.training).to.equal(expected);
                }
            });

            it('should leave already-clean training values unchanged', () => {
                for (const training of ['Main', 'Web', 'Previous', 'Phone', 'Make-up', 'None']) {
                    const person = FlightDetailPerson.fromViewRow({
                        type: 'Guardian',
                        id: 'guard-clean',
                        training
                    });
                    expect(person.training).to.equal(training);
                }
            });

            it('should leave empty or missing training empty', () => {
                const empty = FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    id: 'guard-empty',
                    training: ''
                });
                const missing = FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    id: 'guard-missing'
                });
                const absent = FlightDetailPerson.fromViewRow({
                    value: { type: 'Guardian', id: 'guard-absent' }
                });

                expect(empty.training).to.equal('');
                expect(missing.training).to.equal('');
                expect(absent.training).to.equal('');
            });

            it('should keep medical_level separate when the view training includes a suffix', () => {
                const person = FlightDetailPerson.fromViewRow({
                    value: {
                        type: 'Guardian',
                        id: 'guard-level',
                        training: 'Main [A]'
                    },
                    doc: {
                        medical: { level: 'A' }
                    }
                });
                const json = person.toJSON();

                expect(json.training).to.equal('Main');
                expect(json.medical_level).to.equal('A');
                expect(json).to.not.have.property('training_medical_level');
            });

            it('should not strip suffixes outside the deprecated A-D medical levels', () => {
                expect(FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    training: 'Main [a]'
                }).training).to.equal('Main [a]');
                expect(FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    training: 'Main [E]'
                }).training).to.equal('Main [E]');
                expect(FlightDetailPerson.fromViewRow({
                    type: 'Guardian',
                    training: 'Main [A] extra'
                }).training).to.equal('Main [A] extra');
            });

            it('should handle missing doc.call object gracefully', () => {
                const row = {
                    type: 'Veteran',
                    id: 'vet-1',
                    assigned_to: '',
                    fm_number: '',
                    doc: {}
                };
                const person = FlightDetailPerson.fromViewRow(row);
                expect(person.assigned_to).to.equal('');
                expect(person.fm_number).to.equal('');
            });
        });
    });

    describe('FlightDetailPair', () => {
        describe('constructor', () => {
            it('should create a FlightDetailPair with default values', () => {
                const pair = new FlightDetailPair();
                expect(pair.pairId).to.equal('');
                expect(pair.busMismatch).to.equal(false);
                expect(pair.missingPairedPerson).to.equal(false);
                expect(pair.people).to.deep.equal([]);
            });

            it('should create a FlightDetailPair with provided values', () => {
                const data = {
                    pairId: 'pair-123',
                    busMismatch: true,
                    missingPairedPerson: false,
                    people: [new FlightDetailPerson({ type: 'Veteran' })]
                };
                const pair = new FlightDetailPair(data);
                expect(pair.pairId).to.equal('pair-123');
                expect(pair.busMismatch).to.equal(true);
                expect(pair.people.length).to.equal(1);
            });

            it('should parse busMismatch boolean - string "true" treated as true', () => {
                const pair = new FlightDetailPair({ busMismatch: 'true' });
                expect(pair.busMismatch).to.equal(true);
            });

            it('should parse missingPairedPerson boolean correctly', () => {
                const pair = new FlightDetailPair({ missingPairedPerson: true });
                expect(pair.missingPairedPerson).to.equal(true);
            });
        });

        describe('addPerson', () => {
            it('should add a person to the pair', () => {
                const pair = new FlightDetailPair();
                const person = new FlightDetailPerson({ type: 'Veteran', id: 'vet-1' });
                pair.addPerson(person);
                expect(pair.people.length).to.equal(1);
                expect(pair.people[0].id).to.equal('vet-1');
            });
        });

        describe('checkBusMismatch', () => {
            it('should return false when pair has only 1 person', () => {
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: 'Alpha1' }));
                const result = pair.checkBusMismatch();
                expect(result).to.equal(false);
                expect(pair.busMismatch).to.equal(false);
            });

            it('should return false when all people have same bus', () => {
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: 'Alpha3' }));
                pair.addPerson(new FlightDetailPerson({ type: 'Guardian', bus: 'Alpha3' }));
                const result = pair.checkBusMismatch();
                expect(result).to.equal(false);
                expect(pair.busMismatch).to.equal(false);
            });

            it('should return true when people have different buses', () => {
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: 'Alpha3' }));
                pair.addPerson(new FlightDetailPerson({ type: 'Guardian', bus: 'Bravo2' }));
                const result = pair.checkBusMismatch();
                expect(result).to.equal(true);
                expect(pair.busMismatch).to.equal(true);
            });

            it('should handle empty people array', () => {
                const pair = new FlightDetailPair();
                const result = pair.checkBusMismatch();
                expect(result).to.equal(false);
            });
        });

        describe('toJSON', () => {
            it('should convert pair with FlightDetailPerson objects to JSON', () => {
                const pair = new FlightDetailPair({
                    pairId: 'pair-1',
                    busMismatch: false,
                    missingPairedPerson: false
                });
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1' }));
                
                const json = pair.toJSON();
                expect(json.pairId).to.equal('pair-1');
                expect(json.busMismatch).to.equal(false);
                expect(json.missingPairedPerson).to.equal(false);
                expect(json.people.length).to.equal(1);
                expect(json.people[0].type).to.equal('Veteran');
            });

            it('should handle plain object people (non-FlightDetailPerson)', () => {
                const pair = new FlightDetailPair({
                    pairId: 'pair-2',
                    people: [{ type: 'Veteran', id: 'v2' }]
                });
                
                const json = pair.toJSON();
                expect(json.people[0]).to.deep.equal({ type: 'Veteran', id: 'v2' });
            });
        });
    });

    describe('FlightDetailStats', () => {
        describe('constructor', () => {
            it('should create FlightDetailStats with zero counts', () => {
                const stats = new FlightDetailStats();
                
                // Check buses
                expect(stats.buses.None).to.equal(0);
                expect(stats.buses.Alpha1).to.equal(0);
                expect(stats.buses.Bravo5).to.equal(0);
                
                // Check tours
                expect(stats.tours.Alpha).to.equal(0);
                expect(stats.tours.Bravo).to.equal(0);
                expect(stats.tours.None).to.equal(0);
                
                // Check flight
                expect(stats.flight.Alpha).to.equal(0);
                expect(stats.flight.Bravo).to.equal(0);
                expect(stats.flight.None).to.equal(0);
            });
        });

        describe('toJSON', () => {
            it('should return all properties in JSON format', () => {
                const stats = new FlightDetailStats();
                stats.buses.Alpha1 = 10;
                stats.tours.Alpha = 50;
                stats.flight.Alpha = 48;
                
                const json = stats.toJSON();
                expect(json).to.have.all.keys(['buses', 'tours', 'flight']);
                expect(json.buses.Alpha1).to.equal(10);
                expect(json.tours.Alpha).to.equal(50);
                expect(json.flight.Alpha).to.equal(48);
            });

            it('should return copies of objects (not references)', () => {
                const stats = new FlightDetailStats();
                const json = stats.toJSON();
                json.buses.Alpha1 = 999;
                expect(stats.buses.Alpha1).to.equal(0);
            });
        });
    });

    describe('FlightDetailResult', () => {
        describe('constructor', () => {
            it('should create FlightDetailResult with default values', () => {
                const result = new FlightDetailResult();
                expect(result.flight.id).to.equal('');
                expect(result.flight.name).to.equal('');
                expect(result.flight.capacity).to.equal(0);
                expect(result.stats).to.be.instanceOf(FlightDetailStats);
                expect(result.pairs).to.deep.equal([]);
            });

            it('should create FlightDetailResult from flight document properties', () => {
                const data = {
                    _id: 'flight-123',
                    name: 'SSHF-Nov2024',
                    capacity: 100,
                    flight_date: '2024-11-05'
                };
                const result = new FlightDetailResult(data);
                expect(result.flight.id).to.equal('flight-123');
                expect(result.flight.name).to.equal('SSHF-Nov2024');
                expect(result.flight.capacity).to.equal(100);
            });

            it('should create FlightDetailResult from nested flight object', () => {
                const data = {
                    flight: {
                        id: 'flight-456',
                        name: 'SSHF-Dec2024',
                        capacity: 200,
                        flight_date: '2024-12-05'
                    }
                };
                const result = new FlightDetailResult(data);
                expect(result.flight.id).to.equal('flight-456');
                expect(result.flight.name).to.equal('SSHF-Dec2024');
            });

            it('should use provided FlightDetailStats instance', () => {
                const stats = new FlightDetailStats();
                stats.buses.Alpha1 = 5;
                const data = {
                    flight: { id: 'f1', name: 'Test' },
                    stats: stats
                };
                const result = new FlightDetailResult(data);
                expect(result.stats).to.equal(stats);  // Same instance
                expect(result.stats.buses.Alpha1).to.equal(5);
            });
        });

        describe('calculateStats', () => {
            it('should calculate bus counts', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1' }));
                pair.addPerson(new FlightDetailPerson({ type: 'Guardian', id: 'g1', bus: 'Alpha1' }));
                result.pairs = [pair];
                
                result.calculateStats();
                
                expect(result.stats.buses.Alpha1).to.equal(2);
                expect(result.stats.buses.None).to.equal(0);
            });

            it('should calculate tour counts', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair1 = new FlightDetailPair();
                pair1.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1' }));
                pair1.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v2', bus: 'Alpha3' }));
                const pair2 = new FlightDetailPair();
                pair2.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v3', bus: 'Bravo2' }));
                result.pairs = [pair1, pair2];
                
                result.calculateStats();
                
                expect(result.stats.tours.Alpha).to.equal(2);
                expect(result.stats.tours.Bravo).to.equal(1);
            });

            it('should calculate flight counts excluding nofly', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1', nofly: false }));
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v2', bus: 'Alpha1', nofly: true }));
                result.pairs = [pair];
                
                result.calculateStats();
                
                expect(result.stats.tours.Alpha).to.equal(2);  // Both counted in tours
                expect(result.stats.flight.Alpha).to.equal(1);  // Only non-nofly counted in flight
            });

            it('should deduplicate people by ID', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                // Same person appearing in multiple pairs
                const pair1 = new FlightDetailPair();
                pair1.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1' }));
                const pair2 = new FlightDetailPair();
                pair2.addPerson(new FlightDetailPerson({ type: 'Veteran', id: 'v1', bus: 'Alpha1' }));
                result.pairs = [pair1, pair2];
                
                result.calculateStats();
                
                expect(result.stats.buses.Alpha1).to.equal(1);  // Deduplicated
            });

            it('should handle empty pairs array', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                result.pairs = [];
                
                expect(() => result.calculateStats()).to.not.throw();
                expect(result.stats.tours.Alpha).to.equal(0);
            });

            it('should handle person with undefined bus (defaults to None)', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair = new FlightDetailPair();
                const person = new FlightDetailPerson({ type: 'Veteran', id: 'v1' });
                person.bus = undefined;  // Explicitly set to undefined
                pair.addPerson(person);
                result.pairs = [pair];
                
                result.calculateStats();
                
                expect(result.stats.buses.None).to.equal(1);
            });

            it('should handle person with null bus (defaults to None)', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair = new FlightDetailPair();
                const person = new FlightDetailPerson({ type: 'Veteran', id: 'v1' });
                person.bus = null;  // Explicitly set to null
                pair.addPerson(person);
                result.pairs = [pair];
                
                result.calculateStats();
                
                expect(result.stats.buses.None).to.equal(1);
            });
        });

        // stats.byType (issue #176, owner decision 2026-12-04).
        // buses, tours, and flight keep today's totals. byType repeats those keys.
        // Each value always has Veteran, Guardian, Crew, and Other, including 0.
        // Crew is a Guardian with a non-empty crew.crew_position string (no trim),
        // the same rule as the dashboard. Any other type is Other.
        // A person id counts once per bus; the first row's category wins.
        // flight excludes nofly. The four categories sum to the combined total.
        // calculateStats fills byType. toJSON includes it after that. A
        // FlightDetailStats that has not been calculated keeps the existing
        // toJSON keys: buses, tours, and flight.
        describe('calculateStats byType', () => {
            const CATEGORIES = ['Veteran', 'Guardian', 'Crew', 'Other'];
            const TOUR_KEYS = ['Alpha', 'Bravo', 'None'];

            function detailPerson(fields) {
                const data = {
                    type: fields.type,
                    id: fields.id,
                    bus: fields.bus
                };
                if (Object.prototype.hasOwnProperty.call(fields, 'nofly')) {
                    data.nofly = fields.nofly;
                }
                if (Object.prototype.hasOwnProperty.call(fields, 'crew')) {
                    data.crew = fields.crew;
                }
                return new FlightDetailPerson(data);
            }

            function resultWithPeople(people) {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                const pair = new FlightDetailPair();
                for (const person of people) {
                    pair.addPerson(person);
                }
                result.pairs = [pair];
                return result;
            }

            function resultWithPairs(pairPeople) {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                result.pairs = pairPeople.map((people) => {
                    const pair = new FlightDetailPair();
                    for (const person of people) {
                        pair.addPerson(person);
                    }
                    return pair;
                });
                return result;
            }

            function categoryCount(stats, scope, key) {
                expect(stats.byType, 'stats.byType').to.be.an('object');
                expect(stats.byType[scope], `stats.byType.${scope}`).to.be.an('object');
                return stats.byType[scope][key];
            }

            function expectCategories(actual, counts, label) {
                expect(actual, label).to.deep.equal({
                    Veteran: counts.Veteran,
                    Guardian: counts.Guardian,
                    Crew: counts.Crew,
                    Other: counts.Other
                });
            }

            function expectZeroCategories(actual, label) {
                expectCategories(actual, { Veteran: 0, Guardian: 0, Crew: 0, Other: 0 }, label);
            }

            function expectCategorySumsEqualTotals(stats) {
                expect(stats.byType, 'stats.byType').to.be.an('object');
                const scopes = {
                    buses: VALID_BUSES,
                    tours: TOUR_KEYS,
                    flight: TOUR_KEYS
                };
                for (const [scope, keys] of Object.entries(scopes)) {
                    expect(stats.byType[scope], `stats.byType.${scope}`).to.be.an('object');
                    for (const key of keys) {
                        const label = `stats.byType.${scope}.${key}`;
                        const counts = stats.byType[scope][key];
                        expect(counts, label).to.be.an('object');
                        expect(counts, label).to.have.all.keys(CATEGORIES);
                        const sum = CATEGORIES.reduce((total, category) => total + counts[category], 0);
                        expect(sum, `${scope}.${key} category sum`).to.equal(stats[scope][key]);
                    }
                }
            }

            it('should count veterans, guardians, crew, and other without changing combined totals', () => {
                const result = resultWithPeople([
                    detailPerson({ type: 'Veteran', id: 'v-a1', bus: 'Alpha1' }),
                    detailPerson({ type: 'Guardian', id: 'g-a1', bus: 'Alpha1', crew: { crew_position: '', comms_username: '' } }),
                    detailPerson({ type: 'Guardian', id: 'c-a1', bus: 'Alpha1', crew: { crew_position: 'Medical Team', comms_username: 'crew-a1' } }),
                    detailPerson({ type: 'Staff', id: 'o-a1', bus: 'Alpha1' }),
                    detailPerson({ type: 'Veteran', id: 'v-a3', bus: 'Alpha3', nofly: true }),
                    detailPerson({ type: 'Guardian', id: 'g-b2', bus: 'Bravo2' }),
                    detailPerson({ type: 'Guardian', id: 'c-b2', bus: 'Bravo2', nofly: 'nofly', crew: { crew_position: 'Medical Team', comms_username: 'crew-b2' } }),
                    detailPerson({ type: 'Veteran', id: 'v-none', bus: 'None' })
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(4);
                expect(result.stats.buses.Alpha3).to.equal(1);
                expect(result.stats.buses.Bravo2).to.equal(2);
                expect(result.stats.buses.None).to.equal(1);
                expect(result.stats.buses.Alpha2).to.equal(0);
                expect(result.stats.tours.Alpha).to.equal(5);
                expect(result.stats.tours.Bravo).to.equal(2);
                expect(result.stats.tours.None).to.equal(1);
                expect(result.stats.flight.Alpha).to.equal(4);
                expect(result.stats.flight.Bravo).to.equal(1);
                expect(result.stats.flight.None).to.equal(1);

                expectCategories(categoryCount(result.stats, 'buses', 'Alpha1'), { Veteran: 1, Guardian: 1, Crew: 1, Other: 1 }, 'buses.Alpha1');
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha3'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.Alpha3');
                expectCategories(categoryCount(result.stats, 'buses', 'Bravo2'), { Veteran: 0, Guardian: 1, Crew: 1, Other: 0 }, 'buses.Bravo2');
                expectCategories(categoryCount(result.stats, 'buses', 'None'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.None');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 2, Guardian: 1, Crew: 1, Other: 1 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'tours', 'Bravo'), { Veteran: 0, Guardian: 1, Crew: 1, Other: 0 }, 'tours.Bravo');
                expectCategories(categoryCount(result.stats, 'tours', 'None'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'tours.None');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 1, Crew: 1, Other: 1 }, 'flight.Alpha');
                expectCategories(categoryCount(result.stats, 'flight', 'Bravo'), { Veteran: 0, Guardian: 1, Crew: 0, Other: 0 }, 'flight.Bravo');
                expectCategories(categoryCount(result.stats, 'flight', 'None'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'flight.None');
            });

            it('should count a guardian with a non-empty crew position as Crew', () => {
                const result = resultWithPeople([
                    detailPerson({ type: 'Guardian', id: 'g-empty', bus: 'Alpha5', crew: { crew_position: '', comms_username: '' } }),
                    detailPerson({ type: 'Guardian', id: 'g-missing', bus: 'Alpha5' }),
                    detailPerson({ type: 'Guardian', id: 'g-null', bus: 'Alpha5', crew: null }),
                    detailPerson({ type: 'Guardian', id: 'g-space', bus: 'Alpha5', crew: { crew_position: ' ', comms_username: '' } }),
                    detailPerson({ type: 'Guardian', id: 'g-legacy', bus: 'Alpha5', crew: { crew_position: 'Medical Lead', comms_username: 'legacy-1' } }),
                    detailPerson({ type: 'Guardian', id: 'g-team', bus: 'Alpha5', crew: { crew_position: 'Medical Team', comms_username: 'team-1' } }),
                    detailPerson({ type: 'Veteran', id: 'v-crew', bus: 'Alpha5', crew: { crew_position: 'PR', comms_username: 'radio-1' } }),
                    detailPerson({ type: 'Guardian', id: 'g-number', bus: 'Alpha5', crew: { crew_position: 1, comms_username: '' } })
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha5).to.equal(8);
                expect(result.stats.tours.Alpha).to.equal(8);
                expect(result.stats.flight.Alpha).to.equal(8);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha5'), { Veteran: 1, Guardian: 4, Crew: 3, Other: 0 }, 'buses.Alpha5');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 1, Guardian: 4, Crew: 3, Other: 0 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 4, Crew: 3, Other: 0 }, 'flight.Alpha');
            });

            it('should count types other than Veteran or Guardian as Other', () => {
                const result = resultWithPeople([
                    detailPerson({ type: '', id: 'blank-type', bus: 'Bravo4' }),
                    detailPerson({ type: 'Staff', id: 'staff-1', bus: 'Bravo4' }),
                    detailPerson({ type: 'veteran', id: 'lower-vet', bus: 'Bravo4' }),
                    detailPerson({ type: 'Crew', id: 'fake-crew', bus: 'Bravo4' }),
                    detailPerson({ type: 'Guardian', id: 'g-keep', bus: 'Bravo4', crew: { crew_position: '', comms_username: '' } })
                ]);

                result.calculateStats();

                expect(result.stats.buses.Bravo4).to.equal(5);
                expect(result.stats.tours.Bravo).to.equal(5);
                expect(result.stats.flight.Bravo).to.equal(5);
                expectCategories(categoryCount(result.stats, 'buses', 'Bravo4'), { Veteran: 0, Guardian: 1, Crew: 0, Other: 4 }, 'buses.Bravo4');
                expectCategories(categoryCount(result.stats, 'tours', 'Bravo'), { Veteran: 0, Guardian: 1, Crew: 0, Other: 4 }, 'tours.Bravo');
                expectCategories(categoryCount(result.stats, 'flight', 'Bravo'), { Veteran: 0, Guardian: 1, Crew: 0, Other: 4 }, 'flight.Bravo');
            });

            it('should count a repeated person id once per bus and keep the first category', () => {
                const result = resultWithPairs([
                    [detailPerson({ type: 'Veteran', id: 'dup-1', bus: 'Alpha1' })],
                    [detailPerson({
                        type: 'Guardian',
                        id: 'dup-1',
                        bus: 'Alpha1',
                        crew: { crew_position: 'PR', comms_username: 'radio-1' }
                    })]
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(1);
                expect(result.stats.tours.Alpha).to.equal(1);
                expect(result.stats.flight.Alpha).to.equal(1);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha1'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.Alpha1');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'flight.Alpha');
            });

            it('should count the same person id on two buses in each bus total', () => {
                const result = resultWithPairs([
                    [detailPerson({ type: 'Veteran', id: 'shared-1', bus: 'Alpha1' })],
                    [detailPerson({ type: 'Veteran', id: 'shared-1', bus: 'Bravo1' })]
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(1);
                expect(result.stats.buses.Bravo1).to.equal(1);
                expect(result.stats.tours.Alpha).to.equal(1);
                expect(result.stats.tours.Bravo).to.equal(1);
                expect(result.stats.flight.Alpha).to.equal(1);
                expect(result.stats.flight.Bravo).to.equal(1);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha1'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.Alpha1');
                expectCategories(categoryCount(result.stats, 'buses', 'Bravo1'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.Bravo1');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'tours', 'Bravo'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'tours.Bravo');
            });

            it('should leave nofly people in bus and tour categories and drop them from flight', () => {
                const result = resultWithPeople([
                    detailPerson({ type: 'Veteran', id: 'v-fly', bus: 'Alpha2' }),
                    detailPerson({ type: 'Veteran', id: 'v-nofly', bus: 'Alpha2', nofly: true }),
                    detailPerson({ type: 'Guardian', id: 'c-nofly', bus: 'Alpha2', nofly: true, crew: { crew_position: 'Medical Team', comms_username: 'crew-nf' } }),
                    detailPerson({ type: 'Staff', id: 'o-nofly', bus: 'Alpha2', nofly: 'nofly' })
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha2).to.equal(4);
                expect(result.stats.tours.Alpha).to.equal(4);
                expect(result.stats.flight.Alpha).to.equal(1);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha2'), { Veteran: 2, Guardian: 0, Crew: 1, Other: 1 }, 'buses.Alpha2');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 2, Guardian: 0, Crew: 1, Other: 1 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'flight.Alpha');
            });

            it('should include all four categories as zero when there are no pairs', () => {
                const result = new FlightDetailResult({ flight: { capacity: 100 } });
                result.pairs = [];

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(0);
                expect(result.stats.tours.Alpha).to.equal(0);
                expect(result.stats.flight.None).to.equal(0);
                expect(result.stats.byType, 'stats.byType').to.be.an('object');
                for (const bus of VALID_BUSES) {
                    expectZeroCategories(categoryCount(result.stats, 'buses', bus), `buses.${bus}`);
                }
                for (const tour of TOUR_KEYS) {
                    expectZeroCategories(categoryCount(result.stats, 'tours', tour), `tours.${tour}`);
                    expectZeroCategories(categoryCount(result.stats, 'flight', tour), `flight.${tour}`);
                }
            });

            it('should keep unused categories and unused keys at zero', () => {
                const result = resultWithPeople([
                    detailPerson({ type: 'Veteran', id: 'v-only', bus: 'Alpha4' })
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha4).to.equal(1);
                expect(result.stats.buses.Alpha1).to.equal(0);
                expect(result.stats.tours.Alpha).to.equal(1);
                expect(result.stats.tours.Bravo).to.equal(0);
                expect(result.stats.flight.Alpha).to.equal(1);
                expect(result.stats.flight.Bravo).to.equal(0);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha4'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'buses.Alpha4');
                expectZeroCategories(categoryCount(result.stats, 'buses', 'Alpha1'), 'buses.Alpha1');
                expectZeroCategories(categoryCount(result.stats, 'tours', 'Bravo'), 'tours.Bravo');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'flight.Alpha');
                expectZeroCategories(categoryCount(result.stats, 'flight', 'Bravo'), 'flight.Bravo');
            });

            it('should make each byType sum equal the combined total for that key', () => {
                const result = resultWithPairs([
                    [
                        detailPerson({ type: 'Veteran', id: 's1', bus: 'Alpha1' }),
                        detailPerson({ type: 'Veteran', id: 's1', bus: 'Alpha1' })
                    ],
                    [detailPerson({ type: 'Veteran', id: 's1', bus: 'Alpha2' })],
                    [detailPerson({ type: 'Staff', id: 's2', bus: 'Bravo3', nofly: true })],
                    [detailPerson({ type: 'Guardian', id: 's3', bus: 'Bravo3', crew: { crew_position: 'Tour Lead', comms_username: 'lead-1' } })],
                    [detailPerson({ type: 'Guardian', id: 's4', bus: 'None', crew: { crew_position: '', comms_username: '' } })]
                ]);

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(1);
                expect(result.stats.buses.Alpha2).to.equal(1);
                expect(result.stats.buses.Bravo3).to.equal(2);
                expect(result.stats.buses.None).to.equal(1);
                expect(result.stats.tours.Alpha).to.equal(2);
                expect(result.stats.tours.Bravo).to.equal(2);
                expect(result.stats.tours.None).to.equal(1);
                expect(result.stats.flight.Alpha).to.equal(2);
                expect(result.stats.flight.Bravo).to.equal(1);
                expect(result.stats.flight.None).to.equal(1);
                expectCategorySumsEqualTotals(result.stats);
            });

            it('should copy byType from toJSON after calculateStats', () => {
                const result = resultWithPeople([
                    detailPerson({ type: 'Veteran', id: 'v-json', bus: 'Alpha1' })
                ]);

                result.calculateStats();
                const json = result.toJSON();

                expect(json.stats.buses.Alpha1).to.equal(1);
                expectCategories(categoryCount(json.stats, 'buses', 'Alpha1'), { Veteran: 1, Guardian: 0, Crew: 0, Other: 0 }, 'json buses.Alpha1');
                json.stats.byType.buses.Alpha1.Veteran = 999;
                json.stats.buses.Alpha1 = 999;
                expect(result.stats.buses.Alpha1).to.equal(1);
                expect(result.stats.byType.buses.Alpha1.Veteran).to.equal(1);
            });

            it('should count crew from the guardian document, not the view value', () => {
                const rows = [
                    {
                        key: ['SSHF-Test', 'v1', 0],
                        value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' },
                        doc: {}
                    },
                    {
                        key: ['SSHF-Test', 'v1', 1],
                        value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' },
                        doc: { crew: { crew_position: 'Tour Lead', comms_username: 'lead-1' } }
                    },
                    {
                        key: ['SSHF-Test', 'g2', 1],
                        value: { type: 'Guardian', id: 'g2', bus: 'Alpha1', pairing: '' },
                        doc: { crew: { crew_position: '', comms_username: '' } }
                    }
                ];
                expect(rows.every((row) => !Object.prototype.hasOwnProperty.call(row.value, 'crew'))).to.equal(true);

                const result = new FlightDetailResult({ flight: { capacity: 10 } });
                result.pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                const crewPerson = result.pairs.flatMap((pair) => pair.people).find((person) => person.id === 'g1');
                expect(crewPerson.crew).to.deep.equal({ crew_position: 'Tour Lead', comms_username: 'lead-1' });

                result.calculateStats();

                expect(result.stats.buses.Alpha1).to.equal(3);
                expect(result.stats.tours.Alpha).to.equal(3);
                expect(result.stats.flight.Alpha).to.equal(3);
                expectCategories(categoryCount(result.stats, 'buses', 'Alpha1'), { Veteran: 1, Guardian: 1, Crew: 1, Other: 0 }, 'buses.Alpha1');
                expectCategories(categoryCount(result.stats, 'tours', 'Alpha'), { Veteran: 1, Guardian: 1, Crew: 1, Other: 0 }, 'tours.Alpha');
                expectCategories(categoryCount(result.stats, 'flight', 'Alpha'), { Veteran: 1, Guardian: 1, Crew: 1, Other: 0 }, 'flight.Alpha');
            });
        });

        describe('buildPairsFromViewResults', () => {
            it('should use guardian ID as pairId when veteran is paired', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(1);
                expect(pairs[0].pairId).to.equal('g1');  // Guardian ID as pairId
                expect(pairs[0].people.length).to.equal(2);
            });

            it('should use veteran ID as pairId for unpaired veteran', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(1);
                expect(pairs[0].pairId).to.equal('v1');  // Veteran ID as pairId (unpaired)
                expect(pairs[0].people.length).to.equal(1);
            });

            it('should group multiple veterans with same guardian', () => {
                // Guardian g1 is paired with v1 and v2
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v2', 0], value: { type: 'Veteran', id: 'v2', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(1);  // One group for guardian g1
                expect(pairs[0].pairId).to.equal('g1');
                expect(pairs[0].people.length).to.equal(3);  // 2 veterans + 1 guardian
                
                const veteranCount = pairs[0].people.filter(p => p.type === 'Veteran').length;
                const guardianCount = pairs[0].people.filter(p => p.type === 'Guardian').length;
                expect(veteranCount).to.equal(2);
                expect(guardianCount).to.equal(1);
            });

            it('should detect bus mismatch across whole group', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v2', 0], value: { type: 'Veteran', id: 'v2', bus: 'Bravo2', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs[0].busMismatch).to.equal(true);  // v2 is on different bus
            });

            it('should detect missing paired person - veteran missing guardian', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g-missing' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs[0].pairId).to.equal('v1');  // Unpaired veteran
                expect(pairs[0].missingPairedPerson).to.equal(true);
            });

            it('should detect missing paired person - guardian missing veteran', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'g1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v-missing' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs[0].pairId).to.equal('g1');  // Guardian ID
                expect(pairs[0].missingPairedPerson).to.equal(true);
            });

            it('should not flag missingPairedPerson when paired person is present', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs[0].missingPairedPerson).to.equal(false);
            });

            it('should deduplicate guardians when view returns duplicates', () => {
                // Guardian g1 is paired with v1 and v2 - view returns g1 twice with different pairing values
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v2', 0], value: { type: 'Veteran', id: 'v2', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } },
                    { key: ['SSHF-Nov2024', 'v2', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v2' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(1);
                expect(pairs[0].people.length).to.equal(3);  // 2 veterans + 1 guardian (deduplicated)
                
                const guardianCount = pairs[0].people.filter(p => p.type === 'Guardian').length;
                expect(guardianCount).to.equal(1);
            });

            it('should handle empty rows array', () => {
                const pairs = FlightDetailResult.buildPairsFromViewResults([]);
                expect(pairs).to.deep.equal([]);
            });

            it('should not flag missingPairedPerson for empty pairing', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: '' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs[0].pairId).to.equal('v1');  // Unpaired veteran
                expect(pairs[0].missingPairedPerson).to.equal(false);
            });

            it('should handle guardian on flight with no veterans paired to them', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'g1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(1);
                expect(pairs[0].pairId).to.equal('g1');
                expect(pairs[0].people.length).to.equal(1);
            });

            it('should create separate groups for different guardians', () => {
                const rows = [
                    { key: ['SSHF-Nov2024', 'v1', 0], value: { type: 'Veteran', id: 'v1', bus: 'Alpha1', pairing: 'g1' } },
                    { key: ['SSHF-Nov2024', 'v1', 1], value: { type: 'Guardian', id: 'g1', bus: 'Alpha1', pairing: 'v1' } },
                    { key: ['SSHF-Nov2024', 'v2', 0], value: { type: 'Veteran', id: 'v2', bus: 'Bravo2', pairing: 'g2' } },
                    { key: ['SSHF-Nov2024', 'v2', 1], value: { type: 'Guardian', id: 'g2', bus: 'Bravo2', pairing: 'v2' } }
                ];
                
                const pairs = FlightDetailResult.buildPairsFromViewResults(rows);
                
                expect(pairs.length).to.equal(2);
                const pairIds = pairs.map(p => p.pairId);
                expect(pairIds).to.include('g1');
                expect(pairIds).to.include('g2');
            });
        });

        describe('toJSON', () => {
            it('should convert result to JSON', () => {
                const result = new FlightDetailResult({
                    flight: { id: 'f1', name: 'Test Flight', capacity: 50 }
                });
                result.pairs = [new FlightDetailPair({ pairId: 'p1' })];
                
                const json = result.toJSON();
                
                expect(json).to.have.property('flight');
                expect(json).to.have.property('stats');
                expect(json).to.have.property('pairs');
                expect(json.flight.name).to.equal('Test Flight');
                expect(json.pairs.length).to.equal(1);
            });

            it('should handle plain object pairs (non-FlightDetailPair)', () => {
                const result = new FlightDetailResult();
                result.pairs = [{ pairId: 'plain', people: [] }];
                
                const json = result.toJSON();
                
                expect(json.pairs[0]).to.deep.equal({ pairId: 'plain', people: [] });
            });

            it('should convert stats to JSON', () => {
                const result = new FlightDetailResult();
                result.stats.buses.Alpha1 = 5;
                
                const json = result.toJSON();
                
                expect(json.stats.buses.Alpha1).to.equal(5);
            });

            it('should handle stats that is not a FlightDetailStats instance', () => {
                const result = new FlightDetailResult();
                result.stats = { buses: { Alpha1: 10 }, tours: { Alpha: 10 }, flight: { Alpha: 10 } };
                
                const json = result.toJSON();
                
                expect(json.stats).to.deep.equal(result.stats);
            });
        });

        describe('fromFlightDoc', () => {
            it('should create FlightDetailResult from flight document', () => {
                const doc = {
                    _id: 'flight-abc',
                    name: 'SSHF-Spring2025',
                    capacity: 150,
                    flight_date: '2025-04-15'
                };
                
                const result = FlightDetailResult.fromFlightDoc(doc);
                
                expect(result).to.be.instanceOf(FlightDetailResult);
                expect(result.flight.id).to.equal('flight-abc');
                expect(result.flight.name).to.equal('SSHF-Spring2025');
                expect(result.flight.capacity).to.equal(150);
                expect(result.stats).to.be.instanceOf(FlightDetailStats);
            });
        });
    });
});
