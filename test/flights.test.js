import { expect } from 'chai';
import sinon from 'sinon';
import { listFlights, createFlight, retrieveFlight, updateFlight } from '../routes/flights.js';
import { DatabaseSessionError } from '../utils/db.js';

describe('Flights Route Handlers', () => {
    let req, res;
    const baseSampleData = {
        type: 'Flight',
        name: 'SSHF-Nov2011',
        flight_date: '2011-11-05',
        capacity: 448,
        completed: true
    };

    beforeEach(() => {
        // Deep clone the sample data for each test
        const sampleFlightData = JSON.parse(JSON.stringify(baseSampleData));
        
        req = {
            params: { id: 'test-id' },
            body: sampleFlightData,
            user: { firstName: 'Admin', lastName: 'User' },
            dbCookie: 'auth-cookie'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        global.fetch = sinon.stub();
    });

    afterEach(() => {
        sinon.restore();
    });

    describe('listFlights', () => {
        it('should return a list of flights', async () => {
            const mockViewResult = {
                total_rows: 2,
                offset: 0,
                rows: [
                    {
                        id: 'flight1',
                        key: 'SSHF-Nov2011',
                        value: null,
                        doc: {
                            _id: 'flight1',
                            _rev: '1-abc',
                            type: 'Flight',
                            name: 'SSHF-Nov2011',
                            flight_date: '2011-11-05',
                            capacity: 448,
                            completed: true
                        }
                    },
                    {
                        id: 'flight2',
                        key: 'SSHF-Dec2011',
                        value: null,
                        doc: {
                            _id: 'flight2',
                            _rev: '1-def',
                            type: 'Flight',
                            name: 'SSHF-Dec2011',
                            flight_date: '2011-12-05',
                            capacity: 500,
                            completed: false
                        }
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response).to.be.an('array');
            expect(response.length).to.equal(2);
            expect(response[0]).to.have.property('_id');
            expect(response[0]).to.have.property('name');
            expect(response[0]).to.have.property('flight_date');
            expect(response[0]).to.have.property('capacity');
            expect(response[0]).to.have.property('completed');
            expect(response[0]._id).to.equal('flight1');
            expect(response[0].name).to.equal('SSHF-Nov2011');
            expect(response[0].capacity).to.equal(448);
        });

        it('should handle empty results', async () => {
            const mockViewResult = {
                total_rows: 0,
                offset: 0,
                rows: []
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response).to.be.an('array');
            expect(response.length).to.equal(0);
        });

        it('should handle view results with value instead of doc', async () => {
            const mockViewResult = {
                total_rows: 1,
                offset: 0,
                rows: [
                    {
                        id: 'flight1',
                        key: 'SSHF-Nov2011',
                        value: {
                            name: 'SSHF-Nov2011',
                            flight_date: '2011-11-05',
                            capacity: 448,
                            completed: true
                        },
                        doc: null
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response).to.be.an('array');
            expect(response.length).to.equal(1);
            expect(response[0]).to.have.property('_id');
            expect(response[0]._id).to.equal('flight1'); // Should use row.id as fallback
            expect(response[0].name).to.equal('SSHF-Nov2011');
        });

        it('should handle view results with empty doc and value (fallback to empty object)', async () => {
            const mockViewResult = {
                total_rows: 1,
                offset: 0,
                rows: [
                    {
                        id: 'flight1',
                        key: 'SSHF-Nov2011',
                        value: null,
                        doc: null
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response).to.be.an('array');
            expect(response.length).to.equal(1);
            expect(response[0]._id).to.equal('flight1'); // Should use row.id
            expect(response[0].name).to.equal(''); // Should default to empty string
            expect(response[0].flight_date).to.equal(''); // Should default to empty string
            expect(response[0].capacity).to.equal(0); // Should default to 0
            expect(response[0].completed).to.equal(false); // Should default to false
        });

        it('should handle view results with doc missing _id (use row.id)', async () => {
            const mockViewResult = {
                total_rows: 1,
                offset: 0,
                rows: [
                    {
                        id: 'flight1',
                        key: 'SSHF-Nov2011',
                        doc: {
                            // Missing _id field
                            name: 'SSHF-Nov2011',
                            flight_date: '2011-11-05',
                            capacity: 448,
                            completed: true
                        }
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response[0]._id).to.equal('flight1'); // Should use row.id
            expect(response[0].name).to.equal('SSHF-Nov2011');
        });

        it('should handle view results with missing _id in both doc and row.id (empty string fallback)', async () => {
            const mockViewResult = {
                total_rows: 1,
                offset: 0,
                rows: [
                    {
                        id: '', // Empty id
                        key: 'SSHF-Nov2011',
                        doc: {
                            // Missing _id field
                            name: 'SSHF-Nov2011',
                            flight_date: '2011-11-05',
                            capacity: 448,
                            completed: true
                        }
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response[0]._id).to.equal(''); // Should default to empty string
            expect(response[0].name).to.equal('SSHF-Nov2011');
        });

        it('should handle view results with missing properties in doc (use defaults)', async () => {
            const mockViewResult = {
                total_rows: 1,
                offset: 0,
                rows: [
                    {
                        id: 'flight1',
                        key: 'SSHF-Nov2011',
                        doc: {
                            _id: 'flight1',
                            // Missing name, flight_date, capacity, completed
                            type: 'Flight'
                        }
                    }
                ]
            };

            global.fetch.resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await listFlights(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response[0]._id).to.equal('flight1');
            expect(response[0].name).to.equal(''); // Should default to empty string
            expect(response[0].flight_date).to.equal(''); // Should default to empty string
            expect(response[0].capacity).to.equal(0); // Should default to 0
            expect(response[0].completed).to.equal(false); // Should default to false
        });

        it('should handle database errors', async () => {
            global.fetch.resolves({
                ok: false,
                json: async () => ({ reason: 'Database error' })
            });

            await listFlights(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to retrieve flights');
            expect(res.json.firstCall.args[0].error).to.not.include('Database error');
        });

        it('should handle database errors without reason', async () => {
            global.fetch.resolves({
                ok: false,
                json: async () => ({})
            });

            await listFlights(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to retrieve flights');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await listFlights(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        describe('seat counts', () => {
            function stubFlightsAndSeatCounts({ flightRows, countResponse }) {
                global.fetch.callsFake(async (url) => {
                    const href = String(url);
                    if (href.includes('/_design/basic/_view/flights?')) {
                        return {
                            ok: true,
                            json: async () => ({ rows: flightRows })
                        };
                    }
                    if (href.includes('/_design/basic/_view/flight_seat_counts?')) {
                        if (typeof countResponse === 'function') {
                            return countResponse(href);
                        }
                        return countResponse;
                    }
                    throw new Error(`Unexpected fetch URL: ${href}`);
                });
            }

            it('queries flight_seat_counts with reduce=true&group_level=2 and merges counts onto active and completed flights', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [
                        {
                            id: 'flight-active',
                            key: ['2026-04-18', 'SSHF-Apr2026'],
                            doc: {
                                _id: 'flight-active',
                                type: 'Flight',
                                name: 'SSHF-Apr2026',
                                flight_date: '2026-04-18',
                                capacity: 180,
                                completed: false
                            }
                        },
                        {
                            id: 'flight-past',
                            key: ['2011-11-05', 'SSHF-Nov2011'],
                            doc: {
                                _id: 'flight-past',
                                type: 'Flight',
                                name: 'SSHF-Nov2011',
                                flight_date: '2011-11-05',
                                capacity: 448,
                                completed: true
                            }
                        }
                    ],
                    countResponse: {
                        ok: true,
                        json: async () => ({
                            rows: [
                                { key: ['SSHF-Apr2026', 'veterans'], value: 82 },
                                { key: ['SSHF-Apr2026', 'guardians'], value: 74 },
                                { key: ['SSHF-Apr2026', 'crew'], value: 8 },
                                { key: ['SSHF-Nov2011', 'veterans'], value: 190 },
                                { key: ['SSHF-Nov2011', 'guardians'], value: 180 },
                                { key: ['SSHF-Nov2011', 'crew'], value: 12 }
                            ]
                        })
                    }
                });

                await listFlights(req, res);

                expect(global.fetch.calledTwice).to.equal(true);
                const countUrl = new URL(global.fetch.secondCall.args[0], 'http://localhost');
                expect(countUrl.pathname).to.include('/_design/basic/_view/flight_seat_counts');
                expect(countUrl.searchParams.get('reduce')).to.equal('true');
                expect(countUrl.searchParams.get('group_level')).to.equal('2');

                const response = res.json.firstCall.args[0];
                expect(response).to.deep.equal([
                    {
                        _id: 'flight-active',
                        name: 'SSHF-Apr2026',
                        flight_date: '2026-04-18',
                        capacity: 180,
                        completed: false,
                        veterans: 82,
                        guardians: 74,
                        crew: 8
                    },
                    {
                        _id: 'flight-past',
                        name: 'SSHF-Nov2011',
                        flight_date: '2011-11-05',
                        capacity: 448,
                        completed: true,
                        veterans: 190,
                        guardians: 180,
                        crew: 12
                    }
                ]);
            });

            it('zero-fills missing categories and flights with no seat count rows', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [
                        {
                            id: 'flight-partial',
                            key: ['2026-05-01', 'SSHF-May2026'],
                            doc: {
                                _id: 'flight-partial',
                                type: 'Flight',
                                name: 'SSHF-May2026',
                                flight_date: '2026-05-01',
                                capacity: 180,
                                completed: false
                            }
                        },
                        {
                            id: 'flight-empty',
                            key: ['2026-06-01', 'SSHF-Jun2026'],
                            doc: {
                                _id: 'flight-empty',
                                type: 'Flight',
                                name: 'SSHF-Jun2026',
                                flight_date: '2026-06-01',
                                capacity: 180,
                                completed: false
                            }
                        }
                    ],
                    countResponse: {
                        ok: true,
                        json: async () => ({
                            rows: [
                                { key: ['SSHF-May2026', 'veterans'], value: 15 }
                            ]
                        })
                    }
                });

                await listFlights(req, res);

                const response = res.json.firstCall.args[0];
                expect(response[0]).to.include({ veterans: 15, guardians: 0, crew: 0 });
                expect(response[1]).to.include({ veterans: 0, guardians: 0, crew: 0 });
            });

            it('keeps prefix-sharing flight names distinct and ignores counts for unlisted flights', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [
                        {
                            id: 'flight-a',
                            key: ['2026-04-18', 'SSHF-Apr2026'],
                            doc: {
                                _id: 'flight-a',
                                type: 'Flight',
                                name: 'SSHF-Apr2026',
                                flight_date: '2026-04-18',
                                capacity: 180,
                                completed: false
                            }
                        },
                        {
                            id: 'flight-b',
                            key: ['2026-04-25', 'SSHF-Apr2026-B'],
                            doc: {
                                _id: 'flight-b',
                                type: 'Flight',
                                name: 'SSHF-Apr2026-B',
                                flight_date: '2026-04-25',
                                capacity: 180,
                                completed: false
                            }
                        }
                    ],
                    countResponse: {
                        ok: true,
                        json: async () => ({
                            rows: [
                                { key: ['SSHF-Apr2026', 'veterans'], value: 40 },
                                { key: ['SSHF-Apr2026-B', 'veterans'], value: 10 },
                                { key: ['SSHF-Apr2026-B', 'crew'], value: 3 },
                                { key: ['SSHF-Unknown', 'veterans'], value: 99 }
                            ]
                        })
                    }
                });

                await listFlights(req, res);

                const response = res.json.firstCall.args[0];
                expect(response[0]).to.include({ name: 'SSHF-Apr2026', veterans: 40, guardians: 0, crew: 0 });
                expect(response[1]).to.include({ name: 'SSHF-Apr2026-B', veterans: 10, guardians: 0, crew: 3 });
            });

            it('does not query flight_seat_counts when there are no flights', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [],
                    countResponse: {
                        ok: true,
                        json: async () => ({ rows: [] })
                    }
                });

                await listFlights(req, res);

                expect(global.fetch.calledOnce).to.equal(true);
                expect(res.json.firstCall.args[0]).to.deep.equal([]);
            });

            it('returns 500 without leaking raw CouchDB reason when flight_seat_counts fails', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [
                        {
                            id: 'flight-1',
                            key: ['2026-04-18', 'SSHF-Apr2026'],
                            doc: {
                                _id: 'flight-1',
                                type: 'Flight',
                                name: 'SSHF-Apr2026',
                                flight_date: '2026-04-18',
                                capacity: 180,
                                completed: false
                            }
                        }
                    ],
                    countResponse: {
                        ok: false,
                        status: 500,
                        json: async () => ({ error: 'view_error', reason: 'secret couchdb details' })
                    }
                });

                await listFlights(req, res);

                expect(res.status.calledWith(500)).to.equal(true);
                expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve flight seat counts');
                expect(res.json.firstCall.args[0].error).to.not.include('secret couchdb details');
            });

            it('returns 503 when flight_seat_counts fails with DatabaseSessionError', async () => {
                stubFlightsAndSeatCounts({
                    flightRows: [
                        {
                            id: 'flight-1',
                            key: ['2026-04-18', 'SSHF-Apr2026'],
                            doc: {
                                _id: 'flight-1',
                                type: 'Flight',
                                name: 'SSHF-Apr2026',
                                flight_date: '2026-04-18',
                                capacity: 180,
                                completed: false
                            }
                        }
                    ],
                    countResponse: {
                        ok: false,
                        status: 401
                    }
                });

                await listFlights(req, res);

                expect(res.status.calledWith(503)).to.equal(true);
                expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
            });
        });
    });

    describe('createFlight', () => {
        it('should create a new flight record', async () => {
            global.fetch.resolves({
                ok: true,
                json: async () => ({ id: 'new-id', rev: '1-abc' })
            });

            await createFlight(req, res);

            expect(res.status.calledWith(201)).to.be.true;
            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response._id).to.equal('new-id');
            expect(response.type).to.equal('Flight');
        });

        it('should trim padded flight name before saving', async () => {
            req.body = {
                ...baseSampleData,
                name: '  SSHF-Nov2011  '
            };

            let savedBody = null;
            global.fetch.callsFake(async (url, options) => {
                if (options?.method === 'POST') {
                    savedBody = JSON.parse(options.body);
                }
                return { ok: true, json: async () => ({ id: 'new-id', rev: '1-abc' }) };
            });

            await createFlight(req, res);

            expect(res.status.calledWith(201)).to.be.true;
            expect(savedBody.name).to.equal('SSHF-Nov2011');
            expect(res.json.firstCall.args[0].name).to.equal('SSHF-Nov2011');
        });

        it('should set completed to false by default for new flights', async () => {
            // Remove completed from request body
            req.body = {
                type: 'Flight',
                name: 'SSHF-Nov2011',
                flight_date: '2011-11-05',
                capacity: 448
            };

            global.fetch.resolves({
                ok: true,
                json: async () => ({ id: 'new-id', rev: '1-abc' })
            });

            await createFlight(req, res);

            expect(res.status.calledWith(201)).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.completed).to.equal(false);
        });

        it('should handle validation errors - missing name', async () => {
            req.body = {
                type: 'Flight',
                flight_date: '2011-11-05',
                capacity: 448
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(res.json.firstCall.args[0].error).to.include('Name is required');
        });

        it('should reject the reserved flight name None before any database write', async () => {
            req.body = {
                type: 'Flight',
                name: 'None',
                flight_date: '2026-01-15',
                capacity: 20
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Name None is reserved');
            expect(global.fetch.called).to.be.false;
        });

        it('should handle validation errors - invalid flight_date format', async () => {
            req.body = {
                type: 'Flight',
                name: 'SSHF-Nov2011',
                flight_date: '11-05-2011', // Wrong format
                capacity: 448
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(res.json.firstCall.args[0].error).to.include('Flight date must be in YYYY-MM-DD format');
        });

        it('should handle validation errors - invalid capacity', async () => {
            req.body = {
                type: 'Flight',
                name: 'SSHF-Nov2011',
                flight_date: '2011-11-05',
                capacity: -10 // Invalid: negative
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(res.json.firstCall.args[0].error).to.include('Capacity must be a positive integer');
        });

        it('should handle validation errors - non-integer capacity', async () => {
            req.body = {
                type: 'Flight',
                name: 'SSHF-Nov2011',
                flight_date: '2011-11-05',
                capacity: 448.5 // Invalid: not an integer
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(res.json.firstCall.args[0].error).to.include('Capacity must be a positive integer');
        });

        it('should handle validation errors - wrong type', async () => {
            req.body = {
                type: 'Veteran', // Wrong type
                name: 'SSHF-Nov2011',
                flight_date: '2011-11-05',
                capacity: 448
            };

            await createFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(res.json.firstCall.args[0].error).to.include('Document type must be Flight');
        });

        it('should handle database errors', async () => {
            global.fetch.resolves({
                ok: false,
                json: async () => ({ reason: 'Database error' })
            });

            await createFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
        });

        it('should handle database errors without reason', async () => {
            global.fetch.resolves({
                ok: false,
                json: async () => ({})
            });

            await createFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Failed to create flight document');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await createFlight(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });
    });

    describe('retrieveFlight', () => {
        it('should retrieve an existing flight', async () => {
            const mockFlight = JSON.parse(JSON.stringify(baseSampleData));
            mockFlight._id = 'test-id';
            mockFlight._rev = '1-abc';
            mockFlight.type = 'Flight';

            global.fetch.resolves({
                ok: true,
                json: async () => mockFlight
            });

            await retrieveFlight(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.name).to.equal('SSHF-Nov2011');
            expect(response.type).to.equal('Flight');
        });

        it('should handle non-flight documents', async () => {
            global.fetch.resolves({
                ok: true,
                json: async () => ({ _id: 'test-id', type: 'Veteran' })
            });

            await retrieveFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('not a flight record');
        });

        it('should handle not found errors', async () => {
            global.fetch.resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });

            await retrieveFlight(req, res);

            expect(res.status.calledWith(404)).to.be.true;
        });

        it('should handle database errors during retrieval', async () => {
            global.fetch.resolves({
                ok: false,
                status: 500,
                json: async () => ({ reason: 'Database error' })
            });

            await retrieveFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight');
            expect(res.json.firstCall.args[0].error).to.not.include('Database error');
        });

        it('should handle database errors without reason during retrieval', async () => {
            global.fetch.resolves({
                ok: false,
                status: 500,
                json: async () => ({})
            });

            await retrieveFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await retrieveFlight(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });
    });

    describe('updateFlight', () => {
        beforeEach(() => {
            const mockFlight = JSON.parse(JSON.stringify(baseSampleData));
            mockFlight._id = 'test-id';
            mockFlight._rev = '1-abc';
            mockFlight.type = 'Flight';

            // Mock the initial GET request
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlight
            });
        });

        it('should update an existing flight', async () => {
            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => ({ id: 'test-id', rev: '2-def' })
            });

            await updateFlight(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response._rev).to.equal('2-def');
        });

        it('should trim padded flight name on update', async () => {
            req.body.name = '  SSHF-Updated  ';

            let savedBody = null;
            global.fetch.onSecondCall().callsFake(async (url, options) => {
                savedBody = JSON.parse(options.body);
                return { ok: true, json: async () => ({ id: 'test-id', rev: '2-def' }) };
            });

            await updateFlight(req, res);

            expect(savedBody.name).to.equal('SSHF-Updated');
            expect(res.json.firstCall.args[0].name).to.equal('SSHF-Updated');
        });

        it('should handle validation errors', async () => {
            req.body.name = ''; // Invalid: empty name

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
        });

        it('should reject renaming a flight to the reserved name None without saving', async () => {
            req.body.name = 'None';

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Name None is reserved');
            expect(global.fetch.calledOnce).to.be.true;
            expect(global.fetch.firstCall.args[1]?.method).to.not.equal('PUT');
        });

        it('should reject design document IDs', async () => {
            req.params.id = '_design/mydesign';

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.calledOnce).to.be.true;
            expect(global.fetch.called).to.be.false;
        });

        it('should handle not found errors', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(404)).to.be.true;
        });

        it('should handle non-flight documents during update', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => ({ 
                    _id: 'test-id',
                    type: 'Veteran'
                })
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('not a flight record');
        });

        it('should preserve metadata.created_at and metadata.created_by', async () => {
            // Mock current document with server-controlled fields
            const currentDoc = {
                _id: 'test-id',
                _rev: '1-abc',
                type: 'Flight',
                name: 'SSHF-Nov2011',
                flight_date: '2011-11-05',
                capacity: 448,
                completed: true,
                metadata: {
                    created_at: '2023-01-01T12:00:00Z',
                    created_by: 'Original User',
                    updated_at: '2023-01-01T12:00:00Z',
                    updated_by: 'Original User'
                }
            };

            // Client tries to overwrite server-controlled fields
            req.body = {
                type: 'Veteran', // Try to change type
                metadata: {
                    created_at: '2024-01-01T12:00:00Z', // Try to change creation metadata
                    created_by: 'Hacker User'
                },
                name: 'SSHF-Dec2011', // Valid change
                flight_date: '2011-12-05',
                capacity: 500,
                completed: false
            };

            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => currentDoc
            });

            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => ({ id: 'test-id', rev: '2-def' })
            });

            await updateFlight(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            
            // Verify server-controlled fields are preserved
            expect(response.type).to.equal('Flight'); // Should remain "Flight"
            expect(response.metadata.created_at).to.equal('2023-01-01T12:00:00Z'); // Should be preserved
            expect(response.metadata.created_by).to.equal('Original User'); // Should be preserved
            
            // Verify client changes are applied to non-server-controlled fields
            expect(response.name).to.equal('SSHF-Dec2011');
            expect(response.capacity).to.equal(500);
            
            // Verify updated_at and updated_by are set by prepareForSave
            expect(response.metadata.updated_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
            expect(response.metadata.updated_by).to.equal('Admin User');
        });

        it('should handle database update errors', async () => {
            global.fetch.onSecondCall().resolves({
                ok: false,
                json: async () => ({ reason: 'Update failed' })
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to update flight');
            expect(res.json.firstCall.args[0].error).to.not.include('Update failed');
        });

        it('should handle database update errors when no reason is provided', async () => {
            global.fetch.onSecondCall().resolves({
                ok: false,
                json: async () => ({ reason: '' })
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to update flight');
        });

        it('should handle database errors during initial get', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({ reason: 'Database error' })
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight for update');
        });

        it('should handle database errors without reason during initial get', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({})
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight for update');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await updateFlight(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });
    });

    describe('stops', () => {
        const storedStops = {
            alpha: ['TBD', 'IAD'],
            bravo: ['ANC', '911']
        };

        function putCall() {
            return global.fetch.getCalls().find((call) => call.args[1]?.method === 'PUT');
        }

        function stubCurrentFlight(stops) {
            const current = {
                ...JSON.parse(JSON.stringify(baseSampleData)),
                _id: 'test-id',
                _rev: '1-abc',
                type: 'Flight'
            };
            if (stops !== undefined) {
                current.stops = stops;
            }
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => current
            });
        }

        it('returns stored stops from GET /flights/:id', async () => {
            const mockFlight = {
                ...JSON.parse(JSON.stringify(baseSampleData)),
                _id: 'test-id',
                _rev: '1-abc',
                type: 'Flight',
                stops: storedStops
            };
            global.fetch.resolves({
                ok: true,
                json: async () => mockFlight
            });

            await retrieveFlight(req, res);

            expect(res.json.firstCall.args[0].stops).to.deep.equal(storedStops);
        });

        it('returns empty stop lists when the stored flight has no stops', async () => {
            const mockFlight = {
                ...JSON.parse(JSON.stringify(baseSampleData)),
                _id: 'test-id',
                _rev: '1-abc',
                type: 'Flight'
            };
            global.fetch.resolves({
                ok: true,
                json: async () => mockFlight
            });

            await retrieveFlight(req, res);

            expect(res.json.firstCall.args[0].stops).to.deep.equal({ alpha: [], bravo: [] });
        });

        it('replaces both stop lists when PUT sends stops', async () => {
            stubCurrentFlight();
            global.fetch.onSecondCall().callsFake(async (url, options) => {
                expect(options.method).to.equal('PUT');
                return { ok: true, json: async () => ({ id: 'test-id', rev: '2-def' }) };
            });
            req.body = {
                ...baseSampleData,
                stops: {
                    alpha: ['  IAD  ', 911, 'L/K/V'],
                    bravo: ['FDR/MLK']
                }
            };

            await updateFlight(req, res);

            const saved = JSON.parse(putCall().args[1].body);
            expect(saved.stops).to.deep.equal({
                alpha: ['IAD', '911', 'L/K/V'],
                bravo: ['FDR/MLK']
            });
            expect(res.json.firstCall.args[0].stops).to.deep.equal(saved.stops);
        });

        it('keeps the stored stop lists when PUT omits stops', async () => {
            stubCurrentFlight(storedStops);
            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => ({ id: 'test-id', rev: '2-def' })
            });
            req.body = {
                ...baseSampleData,
                name: 'SSHF-Updated'
            };

            await updateFlight(req, res);

            const saved = JSON.parse(putCall().args[1].body);
            expect(saved.name).to.equal('SSHF-Updated');
            expect(saved.stops).to.deep.equal(storedStops);
            expect(saved.stops).to.not.deep.equal({ alpha: [], bravo: [] });
            expect(res.json.firstCall.args[0].stops).to.deep.equal(storedStops);
        });

        it('returns 400 and does not PUT when a stop label is $', async () => {
            stubCurrentFlight(storedStops);
            req.body = {
                ...baseSampleData,
                stops: { alpha: ['$'], bravo: [] }
            };

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(putCall()).to.equal(undefined);
        });

        it('returns 400 and does not PUT when stops is null', async () => {
            stubCurrentFlight(storedStops);
            req.body = {
                ...baseSampleData,
                stops: null
            };

            await updateFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Validation failed');
            expect(putCall()).to.equal(undefined);
        });

        it('does not add stops to the flight list', async () => {
            global.fetch.resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        {
                            id: 'flight1',
                            key: 'SSHF-Nov2011',
                            doc: {
                                _id: 'flight1',
                                _rev: '1-abc',
                                type: 'Flight',
                                name: 'SSHF-Nov2011',
                                flight_date: '2011-11-05',
                                capacity: 448,
                                completed: true,
                                stops: storedStops
                            }
                        }
                    ]
                })
            });

            await listFlights(req, res);

            const flight = res.json.firstCall.args[0][0];
            expect(flight).to.not.have.property('stops');
            expect(flight).to.have.keys('_id', 'name', 'flight_date', 'capacity', 'completed', 'veterans', 'guardians', 'crew');
        });

        it('keeps not-found responses at 404 when the request mentions stops', async () => {
            global.fetch.resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });
            await retrieveFlight(req, res);
            expect(res.status.calledWith(404)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Flight not found' });

            res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
            global.fetch = sinon.stub().resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });
            req.body = { ...baseSampleData, stops: storedStops };
            await updateFlight(req, res);
            expect(res.status.calledWith(404)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Flight not found' });
            expect(putCall()).to.equal(undefined);
        });

        it('keeps a non-flight document at 400', async () => {
            global.fetch.resolves({
                ok: true,
                json: async () => ({ _id: 'test-id', type: 'Veteran', stops: storedStops })
            });
            await retrieveFlight(req, res);
            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Document is not a flight record' });

            res = { status: sinon.stub().returnsThis(), json: sinon.spy() };
            global.fetch = sinon.stub().onFirstCall().resolves({
                ok: true,
                json: async () => ({ _id: 'test-id', type: 'Veteran' })
            });
            req.body = { ...baseSampleData, stops: storedStops };
            await updateFlight(req, res);
            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0]).to.deep.equal({ error: 'Document is not a flight record' });
            expect(putCall()).to.equal(undefined);
        });
    });
});

