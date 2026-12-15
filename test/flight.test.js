import { expect } from 'chai';
import * as flightModule from '../models/flight.js';
const { Flight } = flightModule;

describe('Flight Model', () => {
    let baseSampleData;

    beforeEach(() => {
        baseSampleData = {
            type: 'Flight',
            name: 'SSHF-Nov2011',
            flight_date: '2011-11-05',
            capacity: 448,
            completed: true
        };
    });

    describe('constructor', () => {
        it('should create a valid flight instance with provided data', () => {
            const flight = new Flight(baseSampleData);
            expect(flight.type).to.equal('Flight');
            expect(flight.name).to.equal('SSHF-Nov2011');
            expect(flight.flight_date).to.equal('2011-11-05');
            expect(flight.capacity).to.equal(448);
            expect(flight.completed).to.equal(true);
        });

        it('should trim leading and trailing whitespace from string fields', () => {
            const flight = new Flight({ ...baseSampleData, name: '  Spring 2026  ' });
            expect(flight.name).to.equal('Spring 2026');
            expect(flight.toJSON().name).to.equal('Spring 2026');
        });

        it('should create a flight instance with default values when no data provided', () => {
            const flight = new Flight();
            expect(flight._id).to.equal('');
            expect(flight._rev).to.equal('');
            expect(flight.type).to.equal('Flight');
            expect(flight.name).to.equal('');
            expect(flight.flight_date).to.equal('');
            expect(flight.capacity).to.equal(0);
            expect(flight.completed).to.equal(false);
        });

        it('should initialize metadata fields with default values', () => {
            const flight = new Flight();
            expect(flight.metadata.created_at).to.equal('');
            expect(flight.metadata.created_by).to.equal('');
            expect(flight.metadata.updated_at).to.equal('');
            expect(flight.metadata.updated_by).to.equal('');
        });

        it('should initialize metadata fields with provided values', () => {
            const data = {
                ...baseSampleData,
                metadata: {
                    created_at: '2023-01-01T12:00:00Z',
                    created_by: 'Test User',
                    updated_at: '2023-01-02T12:00:00Z',
                    updated_by: 'Test User 2'
                }
            };
            const flight = new Flight(data);
            expect(flight.metadata.created_at).to.equal('2023-01-01T12:00:00Z');
            expect(flight.metadata.created_by).to.equal('Test User');
        });
    });

    describe('validate', () => {
        it('should validate a properly formed flight', () => {
            const flight = new Flight(baseSampleData);
            expect(() => flight.validate()).to.not.throw();
        });

        it('should reject invalid type', () => {
            const flight = new Flight({ ...baseSampleData, type: 'Veteran' });
            expect(() => flight.validate()).to.throw('Document type must be Flight');
        });

        it('should reject missing name', () => {
            const flight = new Flight({ ...baseSampleData, name: '' });
            expect(() => flight.validate()).to.throw('Name is required');
        });

        it('should reject non-string name', () => {
            const flight = new Flight({ ...baseSampleData, name: 123 });
            expect(() => flight.validate()).to.throw('Name is required');
        });

        it('should reject name with only whitespace', () => {
            const flight = new Flight({ ...baseSampleData, name: '   ' });
            expect(() => flight.validate()).to.throw('Name is required');
        });

        it('should reject the reserved unassigned flight name None', () => {
            const flight = new Flight({ ...baseSampleData, name: 'None' });
            expect(() => flight.validate()).to.throw('Name None is reserved for people not assigned to a flight');
        });

        it('should reject None after trimming surrounding whitespace', () => {
            const flight = new Flight({ ...baseSampleData, name: '  None  ' });
            expect(() => flight.validate()).to.throw('Name None is reserved');
        });

        it('should accept names that only contain None', () => {
            const flight = new Flight({ ...baseSampleData, name: 'None-2026' });
            expect(() => flight.validate()).to.not.throw();
        });

        it('should reject missing flight_date (empty string)', () => {
            const flight = new Flight({ ...baseSampleData, flight_date: '' });
            expect(() => flight.validate()).to.throw('Flight date is required');
        });

        it('should reject missing flight_date (undefined)', () => {
            const flight = new Flight({ ...baseSampleData, flight_date: undefined });
            expect(() => flight.validate()).to.throw('Flight date is required');
        });

        it('should reject invalid flight_date format', () => {
            const flight = new Flight({ ...baseSampleData, flight_date: '11-05-2011' });
            expect(() => flight.validate()).to.throw('Flight date must be in YYYY-MM-DD format');
        });

        it('should reject missing capacity (null)', () => {
            const flight = new Flight({ ...baseSampleData, capacity: null });
            expect(() => flight.validate()).to.throw('Capacity is required');
        });

        it('should reject missing capacity (undefined)', () => {
            const flight = new Flight(baseSampleData);
            // Directly set to undefined to test that branch (constructor sets default to 0)
            flight.capacity = undefined;
            expect(() => flight.validate()).to.throw('Capacity is required');
        });

        it('should reject negative capacity', () => {
            const flight = new Flight({ ...baseSampleData, capacity: -10 });
            expect(() => flight.validate()).to.throw('Capacity must be a positive integer');
        });

        it('should reject zero capacity', () => {
            const flight = new Flight({ ...baseSampleData, capacity: 0 });
            expect(() => flight.validate()).to.throw('Capacity must be a positive integer');
        });

        it('should reject non-integer capacity', () => {
            const flight = new Flight({ ...baseSampleData, capacity: 448.5 });
            expect(() => flight.validate()).to.throw('Capacity must be a positive integer');
        });

        it('should reject non-boolean completed (string)', () => {
            const flight = new Flight({ ...baseSampleData, completed: 'true' });
            expect(() => flight.validate()).to.throw('Completed must be a boolean value');
        });

        it('should reject non-boolean completed (number)', () => {
            const flight = new Flight({ ...baseSampleData, completed: 1 });
            expect(() => flight.validate()).to.throw('Completed must be a boolean value');
        });

        it('should reject null completed', () => {
            const flight = new Flight({ ...baseSampleData, completed: null });
            expect(() => flight.validate()).to.throw('Completed must be a boolean value');
        });

        it('should accept boolean false for completed', () => {
            const flight = new Flight({ ...baseSampleData, completed: false });
            expect(() => flight.validate()).to.not.throw();
        });
    });

    describe('prepareForSave', () => {
        it('should update metadata with user information', () => {
            const flight = new Flight(baseSampleData);
            const user = { firstName: 'John', lastName: 'Doe' };
            
            flight.prepareForSave(user);
            
            expect(flight.metadata.updated_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
            expect(flight.metadata.updated_by).to.equal('John Doe');
        });

        it('should set created_at and created_by if not present', () => {
            const flight = new Flight(baseSampleData);
            const user = { firstName: 'John', lastName: 'Doe' };
            
            flight.prepareForSave(user);
            
            expect(flight.metadata.created_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
            expect(flight.metadata.created_by).to.equal('John Doe');
        });

        it('should not overwrite existing created_at and created_by', () => {
            const flight = new Flight({
                ...baseSampleData,
                metadata: {
                    created_at: '2023-01-01T12:00:00Z',
                    created_by: 'Original User',
                    updated_at: '',
                    updated_by: ''
                }
            });
            const user = { firstName: 'John', lastName: 'Doe' };
            
            flight.prepareForSave(user);
            
            expect(flight.metadata.created_at).to.equal('2023-01-01T12:00:00Z');
            expect(flight.metadata.created_by).to.equal('Original User');
            expect(flight.metadata.updated_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
            expect(flight.metadata.updated_by).to.equal('John Doe');
        });
    });

    describe('toJSON', () => {
        it('should convert flight to JSON format', () => {
            const flight = new Flight(baseSampleData);
            const json = flight.toJSON();
            
            expect(json).to.have.property('_id');
            expect(json).to.have.property('_rev');
            expect(json).to.have.property('type');
            expect(json).to.have.property('name');
            expect(json).to.have.property('flight_date');
            expect(json).to.have.property('capacity');
            expect(json).to.have.property('completed');
            expect(json).to.have.property('metadata');
        });

        it('should include all flight properties in JSON', () => {
            const flight = new Flight(baseSampleData);
            const json = flight.toJSON();
            
            expect(json.type).to.equal('Flight');
            expect(json.name).to.equal('SSHF-Nov2011');
            expect(json.flight_date).to.equal('2011-11-05');
            expect(json.capacity).to.equal(448);
            expect(json.completed).to.equal(true);
        });
    });

    describe('fromJSON', () => {
        it('should create flight instance from JSON', () => {
            const json = {
                _id: 'test-id',
                _rev: '1-abc',
                ...baseSampleData
            };
            const flight = Flight.fromJSON(json);
            
            expect(flight).to.be.instanceOf(Flight);
            expect(flight._id).to.equal('test-id');
            expect(flight._rev).to.equal('1-abc');
            expect(flight.name).to.equal('SSHF-Nov2011');
        });

        it('should populate all fields from complete JSON', () => {
            const json = {
                _id: 'test-id',
                _rev: '1-abc',
                type: 'Flight',
                name: 'SSHF-Dec2011',
                flight_date: '2011-12-05',
                capacity: 500,
                completed: false,
                metadata: {
                    created_at: '2023-01-01T12:00:00Z',
                    created_by: 'Test User',
                    updated_at: '2023-01-02T12:00:00Z',
                    updated_by: 'Test User 2'
                }
            };
            const flight = Flight.fromJSON(json);
            
            expect(flight._id).to.equal('test-id');
            expect(flight.name).to.equal('SSHF-Dec2011');
            expect(flight.capacity).to.equal(500);
            expect(flight.completed).to.equal(false);
            expect(flight.metadata.created_at).to.equal('2023-01-01T12:00:00Z');
        });
    });

    describe('stops', () => {
        it('defaults omitted stops to empty alpha and bravo lists and writes them in toJSON', () => {
            const flight = new Flight(baseSampleData);
            expect(flight.stops, 'omitted stops').to.deep.equal({ alpha: [], bravo: [] });
            expect(flight.toJSON().stops).to.deep.equal({ alpha: [], bravo: [] });
        });

        it('accepts an explicit empty stops object', () => {
            const flight = new Flight({
                ...baseSampleData,
                stops: { alpha: [], bravo: [] }
            });
            expect(() => flight.validate()).to.not.throw();
            expect(flight.toJSON().stops).to.deep.equal({ alpha: [], bravo: [] });
        });

        it('keeps label order, trims padding, and stores a numeric 911 as a string', () => {
            const flight = new Flight({
                ...baseSampleData,
                stops: {
                    alpha: [' TBD ', 911, 'L/K/V'],
                    bravo: ['FDR/MLK', ' IAD ']
                }
            });
            expect(() => flight.validate()).to.not.throw();
            expect(flight.toJSON().stops).to.deep.equal({
                alpha: ['TBD', '911', 'L/K/V'],
                bravo: ['FDR/MLK', 'IAD']
            });
        });

        it('allows duplicate labels because column identity is the index', () => {
            const flight = new Flight({
                ...baseSampleData,
                stops: { alpha: ['IAD', 'IAD'], bravo: ['911', '911'] }
            });
            expect(() => flight.validate()).to.not.throw();
            expect(flight.toJSON().stops).to.deep.equal({
                alpha: ['IAD', 'IAD'],
                bravo: ['911', '911']
            });
        });

        it('accepts 10 labels and a 16-character label', () => {
            const ten = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
            const sixteen = 'A'.repeat(16);
            const flight = new Flight({
                ...baseSampleData,
                stops: { alpha: ten, bravo: [sixteen] }
            });
            expect(() => flight.validate()).to.not.throw();
            expect(flight.toJSON().stops).to.deep.equal({ alpha: ten, bravo: [sixteen] });
        });

        it('rejects 11 labels, a 17-character label, and a dollar sign', () => {
            const rejected = [
                { alpha: Array.from({ length: 11 }, (_, index) => `S${index}`), bravo: ['IAD'] },
                { alpha: ['A'.repeat(17)], bravo: [] },
                { alpha: ['$'], bravo: [] }
            ];
            for (const stops of rejected) {
                const flight = new Flight({ ...baseSampleData, stops });
                expect(() => flight.validate(), JSON.stringify(stops)).to.throw('Validation failed');
            }
        });

        it('rejects empty, non-string, non-array, extra-key, missing-key, and non-object stops', () => {
            const invalidItems = ['', '   ', true, null, { label: 'IAD' }];
            for (const item of invalidItems) {
                const flight = new Flight({
                    ...baseSampleData,
                    stops: { alpha: [item], bravo: [] }
                });
                expect(() => flight.validate(), `item ${JSON.stringify(item)}`).to.throw('Validation failed');
            }

            const invalidShapes = [
                { alpha: 'IAD', bravo: [] },
                { alpha: { 0: 'IAD' }, bravo: [] },
                { bravo: [] },
                { alpha: [] },
                { alpha: [], bravo: [], gamma: [] }
            ];
            for (const stops of invalidShapes) {
                const flight = new Flight({ ...baseSampleData, stops });
                expect(() => flight.validate(), JSON.stringify(stops)).to.throw('Validation failed');
            }

            for (const stops of [null, [], 'IAD', 911]) {
                const flight = new Flight({ ...baseSampleData, stops });
                expect(() => flight.validate(), JSON.stringify(stops)).to.throw('Validation failed');
            }
        });

        it('still validates a flight that was valid before stops existed', () => {
            const flight = new Flight(baseSampleData);
            expect(() => flight.validate()).to.not.throw();
        });
    });

    describe('foldFlightSeatCounts', () => {
        function requireFoldFlightSeatCounts() {
            expect(flightModule.foldFlightSeatCounts).to.be.a('function');
            return flightModule.foldFlightSeatCounts;
        }

        it('returns an empty Map for empty, null, or undefined rows', () => {
            const foldFlightSeatCounts = requireFoldFlightSeatCounts();
            for (const input of [[], null, undefined]) {
                const result = foldFlightSeatCounts(input);
                expect(result).to.be.instanceOf(Map);
                expect(result.size).to.equal(0);
            }
        });

        it('aggregates [flightName, category] reduce rows, zero-filling missing categories and keeping prefix-sharing names distinct', () => {
            const foldFlightSeatCounts = requireFoldFlightSeatCounts();
            const result = foldFlightSeatCounts([
                { key: ['SSHF-Apr2026', 'veterans'], value: 82 },
                { key: ['SSHF-Apr2026', 'guardians'], value: 74 },
                { key: ['SSHF-Apr2026', 'crew'], value: 8 },
                { key: ['SSHF-Apr2026-B', 'veterans'], value: 12 },
                { key: ['SSHF-Nov2011', 'crew'], value: 4 }
            ]);

            expect(result).to.be.instanceOf(Map);
            expect(result.get('SSHF-Apr2026')).to.deep.equal({
                veterans: 82,
                guardians: 74,
                crew: 8
            });
            expect(result.get('SSHF-Apr2026-B')).to.deep.equal({
                veterans: 12,
                guardians: 0,
                crew: 0
            });
            expect(result.get('SSHF-Nov2011')).to.deep.equal({
                veterans: 0,
                guardians: 0,
                crew: 4
            });
            expect(result.size).to.equal(3);
        });

        it('ignores malformed rows without throwing', () => {
            const foldFlightSeatCounts = requireFoldFlightSeatCounts();
            const result = foldFlightSeatCounts([
                null,
                undefined,
                {},
                { key: 'SSHF-Apr2026', value: 5 },
                { key: ['SSHF-Apr2026'], value: 5 },
                { key: ['SSHF-Apr2026', 'veterans', 'extra'], value: 5 },
                { key: ['', 'veterans'], value: 5 },
                { key: [123, 'veterans'], value: 5 },
                { key: ['SSHF-Apr2026', 'other'], value: 5 },
                { key: ['SSHF-Apr2026', 'veterans'], value: '5' },
                { key: ['SSHF-Apr2026', 'guardians'], value: Number.NaN },
                { key: ['SSHF-Apr2026', 'crew'], value: Number.POSITIVE_INFINITY },
                { key: ['SSHF-Apr2026', 'veterans'], value: 3 }
            ]);

            expect(result.size).to.equal(1);
            expect(result.get('SSHF-Apr2026')).to.deep.equal({
                veterans: 3,
                guardians: 0,
                crew: 0
            });
        });
    });
});

