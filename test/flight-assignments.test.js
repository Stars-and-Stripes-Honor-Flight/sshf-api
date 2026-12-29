import { expect } from 'chai';
import sinon from 'sinon';
import { getFlightAssignments, addVeteransToFlight } from '../routes/flight-assignments.js';

describe('Flight Assignments Route Handlers', () => {
    let req, res;

    beforeEach(() => {
        req = {
            params: { id: 'flight-123' },
            body: { veteranCount: 5 },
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

    describe('getFlightAssignments', () => {
        const mockFlightDoc = {
            _id: 'flight-123',
            _rev: '1-abc',
            type: 'Flight',
            name: 'SSHF-Nov2024',
            capacity: 100,
            flight_date: '2024-11-05'
        };

        it('should return flight assignment data with pairs', async () => {
            // Mock flight document fetch
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            // Mock flight_assignment view
            const mockViewResult = {
                rows: [
                    { 
                        value: { 
                            pair: 'pair-1', 
                            type: 'Veteran', 
                            id: 'vet-1', 
                            name_first: 'John',
                            name_last: 'Doe',
                            group: ' ',
                            appdate: '2024-01-15',
                            nofly: ' ',
                            confirmed: 'confirmed',
                            paired_with: 'guard-1'
                        } 
                    },
                    { 
                        value: { 
                            pair: 'pair-1', 
                            type: 'Guardian', 
                            id: 'guard-1',
                            name_first: 'Jane',
                            name_last: 'Smith',
                            nofly: ' ',
                            confirmed: ' '
                        } 
                    }
                ]
            };

            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await getFlightAssignments(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.flight.name).to.equal('SSHF-Nov2024');
            expect(response.flight.capacity).to.equal(100);
            expect(response.pairs.length).to.equal(1);
            expect(response.pairs[0].people.length).to.equal(2);
            expect(response.counts.veterans).to.equal(1);
            expect(response.counts.guardians).to.equal(1);
            expect(response.counts.remaining).to.equal(98);
        });

        it('should return empty pairs for flight with no assignments', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => ({ rows: [] })
            });

            await getFlightAssignments(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.pairs.length).to.equal(0);
            expect(response.counts.veterans).to.equal(0);
            expect(response.counts.guardians).to.equal(0);
            expect(response.counts.remaining).to.equal(100);
        });

        it('should return 404 when flight not found', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(404)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Flight not found');
        });

        it('should return 400 when document is not a flight', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => ({ _id: 'doc-1', type: 'Veteran' })
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('not a flight record');
        });

        it('should return 500 when flight fetch fails', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({ reason: 'Database error' })
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight');
            expect(res.json.firstCall.args[0].error).to.not.include('Database error');
        });

        it('should return 500 when flight fetch fails without reason', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({})
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight');
        });

        it('should return 500 when view fetch fails', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onSecondCall().resolves({
                ok: false,
                json: async () => ({ reason: 'View error' })
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to retrieve flight assignments');
            expect(res.json.firstCall.args[0].error).to.not.include('View error');
        });

        it('should return 500 when view fetch fails without reason', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onSecondCall().resolves({
                ok: false,
                json: async () => ({})
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to retrieve flight assignments');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await getFlightAssignments(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        it('should exclude nofly people from counts', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            const mockViewResult = {
                rows: [
                    { value: { pair: 'p1', type: 'Veteran', id: 'v1', nofly: true } },
                    { value: { pair: 'p2', type: 'Veteran', id: 'v2', nofly: false } }
                ]
            };

            global.fetch.onSecondCall().resolves({
                ok: true,
                json: async () => mockViewResult
            });

            await getFlightAssignments(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.counts.veterans).to.equal(1); // Only v2 counted
            expect(response.counts.remaining).to.equal(99);
        });
    });

    describe('addVeteransToFlight', () => {
        const mockFlightDoc = {
            _id: 'flight-123',
            _rev: '1-abc',
            type: 'Flight',
            name: 'SSHF-Nov2024',
            capacity: 100,
            flight_date: '2024-11-05'
        };

        const waitlistVeteran = {
            rows: [{
                id: 'vet-1',
                value: '',
                doc: {
                    _id: 'vet-1',
                    _rev: '1-xyz',
                    type: 'Veteran',
                    flight: { id: 'None', history: [] },
                    guardian: { id: '' },
                    metadata: {}
                }
            }]
        };

        it('returns 409 for a completed flight and does not read the waitlist or write documents', async () => {
            for (const completed of [true, 'true']) {
                res = {
                    status: sinon.stub().returnsThis(),
                    json: sinon.spy()
                };
                global.fetch.resetHistory();
                global.fetch.resolves({
                    ok: true,
                    json: async () => ({ ...mockFlightDoc, completed })
                });

                await addVeteransToFlight(req, res);

                expect(res.status.calledWith(409), String(completed)).to.equal(true);
                expect(res.json.firstCall.args[0], String(completed)).to.deep.equal({
                    error: 'Flight is completed; people cannot be added'
                });
                expect(global.fetch.callCount, String(completed)).to.equal(1);

                const [url, options] = global.fetch.firstCall.args;
                expect(String(url), String(completed)).to.include('flight-123');
                expect(String(url), String(completed)).to.not.include('waitlist');
                expect(String(url), String(completed)).to.not.include('_view');
                expect(options?.method, String(completed)).to.equal(undefined);
            }
        });

        it('should still assign veterans when the flight is not completed', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => ({ ...mockFlightDoc, completed: false })
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => waitlistVeteran
            });

            let savedDoc;
            global.fetch.onCall(2).callsFake(async (_url, options) => {
                savedDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' }) };
            });

            await addVeteransToFlight(req, res);

            expect(res.status.called).to.equal(false);
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.errors).to.deep.equal([]);
            expect(savedDoc.flight.id).to.equal('SSHF-Nov2024');
            expect(String(global.fetch.getCall(1).args[0])).to.include('waitlist_veterans_active');
            expect(global.fetch.getCall(2).args[1].method).to.equal('PUT');
        });

        it('should add veterans to flight successfully', async () => {
            // Mock flight document fetch
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            // Mock waitlist view
            const mockWaitlistResult = {
                rows: [{
                    id: 'vet-1',
                    value: '',
                    doc: {
                        _id: 'vet-1',
                        _rev: '1-xyz',
                        type: 'Veteran',
                        flight: { id: 'None', history: [] },
                        guardian: { id: '' },
                        metadata: {}
                    }
                }]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            // Mock veteran save
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });

            await addVeteransToFlight(req, res);

            expect(res.json.called).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.errors.length).to.equal(0);
        });

        it('should add veterans with paired guardians', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            // Veteran with guardian
            const mockWaitlistResult = {
                rows: [{
                    id: 'vet-1',
                    value: '',
                    doc: {
                        _id: 'vet-1',
                        _rev: '1-xyz',
                        type: 'Veteran',
                        flight: { id: 'None', history: [] },
                        guardian: { id: 'guard-1'.padEnd(32, '0') }, // 32 char ID
                        metadata: {}
                    }
                }]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            // Save veteran
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });

            // Get guardian
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    _rev: '1-grd',
                    type: 'Guardian',
                    flight: { id: 'None', history: [] },
                    metadata: {}
                })
            });

            // Save guardian
            global.fetch.onCall(4).resolves({
                ok: true,
                json: async () => ({ ok: true, rev: '2-grd' })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.added.guardians).to.equal(1);
        });

        it('should not add guardian if already on the same flight', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            const mockWaitlistResult = {
                rows: [{
                    id: 'vet-1',
                    value: '',
                    doc: {
                        _id: 'vet-1',
                        _rev: '1-xyz',
                        flight: { id: 'None', history: [] },
                        guardian: { id: 'guard-1'.padEnd(32, '0') },
                        metadata: {}
                    }
                }]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            // Guardian already on this flight
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    type: 'Guardian',
                    flight: { id: 'SSHF-Nov2024' } // Same flight
                })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.guardians).to.equal(0); // Not incremented
        });

        it('should handle veteran groups', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            // First veteran has a group
            const mockWaitlistResult = {
                rows: [{
                    id: 'vet-1',
                    value: 'GroupA',
                    doc: {
                        _id: 'vet-1',
                        _rev: '1-xyz',
                        flight: { id: 'None', group: 'GroupA', history: [] },
                        guardian: { id: '' },
                        metadata: {}
                    }
                }]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            // Group view returns another member
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        key: 'GroupA',
                        id: 'vet-2',
                        doc: {
                            _id: 'vet-2',
                            _rev: '1-abc',
                            flight: { id: 'None', group: 'GroupA', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            // Save first veteran
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            // Save group member
            global.fetch.onCall(4).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(2);
        });

        it('should not add group member already on a flight', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            const mockWaitlistResult = {
                rows: [{
                    id: 'vet-1',
                    value: 'GroupA',
                    doc: {
                        _id: 'vet-1',
                        flight: { id: 'None', history: [] },
                        guardian: { id: '' },
                        metadata: {}
                    }
                }]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            // Group member already on a flight
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        key: 'GroupA',
                        id: 'vet-2',
                        doc: {
                            _id: 'vet-2',
                            flight: { id: 'OtherFlight' } // Already assigned
                        }
                    }]
                })
            });

            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1); // Only first vet
        });

        it('should not duplicate group members already in selection', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            // Both vets from same group in initial waitlist
            const mockWaitlistResult = {
                rows: [
                    { id: 'vet-1', value: 'GroupA', doc: { _id: 'vet-1', flight: { id: 'None', history: [] }, guardian: { id: '' }, metadata: {} } },
                    { id: 'vet-2', value: 'GroupA', doc: { _id: 'vet-2', flight: { id: 'None', history: [] }, guardian: { id: '' }, metadata: {} } }
                ]
            };

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => mockWaitlistResult
            });

            // Group view also returns them
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        { key: 'GroupA', id: 'vet-1', doc: { _id: 'vet-1', flight: { id: 'None' } } },
                        { key: 'GroupA', id: 'vet-2', doc: { _id: 'vet-2', flight: { id: 'None' } } }
                    ]
                })
            });

            global.fetch.onCall(3).resolves({ ok: true, json: async () => ({ ok: true }) });
            global.fetch.onCall(4).resolves({ ok: true, json: async () => ({ ok: true }) });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(2); // Each counted once
        });

        it('should return 400 for invalid veteranCount (too low)', async () => {
            req.body.veteranCount = 0;

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('veteranCount must be between 1 and 100');
        });

        it('should return 400 for invalid veteranCount (too high)', async () => {
            req.body.veteranCount = 101;

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
        });

        it('should return 400 for missing veteranCount', async () => {
            req.body = {};

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
        });

        it('should return 404 when flight not found', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 404,
                json: async () => ({ error: 'not_found' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(404)).to.be.true;
        });

        it('should return 400 when document is not a flight', async () => {
            global.fetch.onFirstCall().resolves({
                ok: true,
                json: async () => ({ _id: 'doc-1', type: 'Veteran' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
        });

        it('should return 500 when flight fetch fails', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({ reason: 'Database error' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
        });

        it('should return 500 when flight fetch fails without reason', async () => {
            global.fetch.onFirstCall().resolves({
                ok: false,
                status: 500,
                json: async () => ({})
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to get flight');
        });

        it('should return 500 when waitlist fetch fails', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: false,
                json: async () => ({ reason: 'Waitlist error' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
        });

        it('should return 500 when waitlist fetch fails without reason', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: false,
                json: async () => ({})
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Failed to retrieve waitlist');
        });

        it('should handle veteran save failure', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({
                ok: false,
                json: async () => ({ reason: 'Conflict' })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(0);
            expect(response.errors.length).to.equal(1);
            expect(response.errors[0]).to.include('Failed to save veteran');
        });

        it('should handle veteran save failure without reason', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: { _id: 'vet-1', flight: { id: 'None', history: [] }, guardian: { id: '' }, metadata: {} }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({
                ok: false,
                json: async () => ({})
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.errors[0]).to.include('Unknown error');
        });

        it('should handle guardian save failure', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            // Veteran save succeeds
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            // Guardian fetch succeeds
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    type: 'Guardian',
                    flight: { id: 'None', history: [] },
                    metadata: {}
                })
            });

            // Guardian save fails
            global.fetch.onCall(4).resolves({
                ok: false,
                json: async () => ({ reason: 'Guardian conflict' })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.added.guardians).to.equal(0);
            expect(response.errors.length).to.equal(1);
            expect(response.errors[0]).to.include('Failed to save guardian');
        });

        it('should handle guardian save failure without reason', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({ type: 'Guardian', _id: 'guard-1'.padEnd(32, '0'), flight: { id: 'None', history: [] }, metadata: {} })
            });
            global.fetch.onCall(4).resolves({
                ok: false,
                json: async () => ({})
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.errors[0]).to.include('Unknown error');
        });

        it('should handle guardian fetch error', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });
            
            // Guardian fetch throws error
            global.fetch.onCall(3).rejects(new Error('Network error'));

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.errors[0]).to.include('Error processing guardian');
        });

        it('should skip row without doc', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        { id: 'vet-1', value: '', doc: null },
                        { id: 'vet-2', value: '', doc: { _id: 'vet-2', flight: { id: 'None', history: [] }, guardian: { id: '' }, metadata: {} } }
                    ]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1); // Only vet-2
        });

        it('should handle veteran processing exception', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: null, // Will cause error when accessing flight.id
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.errors.length).to.equal(1);
            expect(response.errors[0]).to.include('Error processing veteran');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch.resolves({
                ok: false,
                status: 401
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        it('should skip guardian with short ID', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'short-id' }, // Less than 32 chars
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.added.guardians).to.equal(0); // Guardian not processed
        });

        it('should initialize flight.history if not present', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None' }, // No history array
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            let savedDoc = null;
            global.fetch.onCall(2).callsFake(async (url, options) => {
                savedDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true }) };
            });

            await addVeteransToFlight(req, res);

            expect(savedDoc.flight.history).to.be.an('array');
            expect(savedDoc.flight.history.length).to.equal(1);
        });

        it('should handle group view failure gracefully', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: 'GroupA',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            // Group view fails
            global.fetch.onCall(2).resolves({
                ok: false,
                json: async () => ({ error: 'view error' })
            });

            // Should still process the veteran from initial waitlist
            global.fetch.onCall(3).resolves({ ok: true, json: async () => ({ ok: true }) });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
        });

        it('should not add same guardian twice (dedup with processedGuardians)', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            const guardianId = 'guard-1'.padEnd(32, '0');
            
            // Two veterans with same guardian
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        { id: 'vet-1', value: '', doc: { _id: 'vet-1', flight: { id: 'None', history: [] }, guardian: { id: guardianId }, metadata: {} } },
                        { id: 'vet-2', value: '', doc: { _id: 'vet-2', flight: { id: 'None', history: [] }, guardian: { id: guardianId }, metadata: {} } }
                    ]
                })
            });

            // Save vet-1
            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Get guardian (for vet-1)
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({ type: 'Guardian', _id: guardianId, flight: { id: 'None', history: [] }, metadata: {} })
            });

            // Save guardian
            global.fetch.onCall(4).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Save vet-2
            global.fetch.onCall(5).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Guardian should NOT be fetched again for vet-2

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(2);
            expect(response.added.guardians).to.equal(1); // Only counted once
        });

        it('should initialize guardian flight.history if not present', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Guardian without flight.history
            let savedGuardianDoc = null;
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    type: 'Guardian',
                    flight: { id: 'None' }, // No history array
                    metadata: {}
                })
            });

            global.fetch.onCall(4).callsFake(async (url, options) => {
                savedGuardianDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true }) };
            });

            await addVeteransToFlight(req, res);

            expect(savedGuardianDoc.flight.history).to.be.an('array');
            expect(savedGuardianDoc.flight.history.length).to.equal(1);
            expect(savedGuardianDoc.flight.history[0].change).to.include('changed flight from');
        });

        it('should initialize veteran metadata if not present', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            let savedVetDoc = null;
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' }
                            // No metadata property
                        }
                    }]
                })
            });

            global.fetch.onCall(2).callsFake(async (url, options) => {
                savedVetDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true }) };
            });

            await addVeteransToFlight(req, res);

            expect(savedVetDoc.metadata).to.be.an('object');
            expect(savedVetDoc.metadata.updated_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
            expect(savedVetDoc.metadata.updated_by).to.equal('Admin User');
        });

        it('should handle guardian with no flight object at all', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Guardian with no flight object and no metadata
            let savedGuardianDoc = null;
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    type: 'Guardian'
                    // No flight property at all, no metadata
                })
            });

            global.fetch.onCall(4).callsFake(async (url, options) => {
                savedGuardianDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true }) };
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.guardians).to.equal(1);
            expect(savedGuardianDoc.flight).to.be.an('object');
            expect(savedGuardianDoc.flight.id).to.equal('SSHF-Nov2024');
            expect(savedGuardianDoc.flight.history).to.be.an('array');
            expect(savedGuardianDoc.flight.history[0].change).to.include('changed flight from: None to');
            expect(savedGuardianDoc.metadata).to.be.an('object');
            expect(savedGuardianDoc.metadata.updated_at).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        });

        it('should return a non-200 response listing saved and failed ids when a guardian save fails after the veteran save', async () => {
            const guardianId = 'guard-1'.padEnd(32, '0');

            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: guardianId },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({
                ok: true,
                status: 201,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });

            global.fetch.onCall(3).resolves({
                ok: true,
                status: 200,
                json: async () => ({
                    _id: guardianId,
                    type: 'Guardian',
                    _rev: '1-grd',
                    flight: { id: 'None', history: [] },
                    metadata: {}
                })
            });

            global.fetch.onCall(4).resolves({
                ok: false,
                status: 500,
                json: async () => ({ error: 'internal_server_error', reason: 'disk full' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(200)).to.be.false;
            expect(res.status.calledWith(500)).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.added.guardians).to.equal(0);
            expect(response.saved.veterans).to.deep.equal(['vet-1']);
            expect(response.saved.guardians).to.deep.equal([]);
            expect(response.failed).to.deep.equal([{
                id: guardianId,
                type: 'guardian',
                status: 500,
                error: response.errors[0]
            }]);
            expect(response.errors[0]).to.include('Failed to save guardian');
            expect(response.errors[0]).to.include(guardianId);
        });

        it('should re-read a veteran once after CouchDB returns 409 and report 409 when the retry still conflicts', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({
                ok: false,
                status: 409,
                json: async () => ({ error: 'conflict', reason: 'Document update conflict.' })
            });

            global.fetch.onCall(3).resolves({
                ok: true,
                status: 200,
                json: async () => ({
                    _id: 'vet-1',
                    _rev: '2-current',
                    flight: { id: 'None', history: [] },
                    guardian: { id: '' },
                    metadata: {}
                })
            });

            global.fetch.onCall(4).resolves({
                ok: false,
                status: 409,
                json: async () => ({ error: 'conflict', reason: 'Document update conflict.' })
            });

            await addVeteransToFlight(req, res);

            const puts = global.fetch.getCalls().filter((call) => call.args[1]?.method === 'PUT');
            expect(puts).to.have.length(2);
            expect(JSON.parse(puts[0].args[1].body)._rev).to.equal('1-xyz');
            const retryBody = JSON.parse(puts[1].args[1].body);
            expect(retryBody._rev).to.equal('2-current');
            expect(retryBody.flight.id).to.equal('SSHF-Nov2024');

            expect(res.status.calledWith(409)).to.be.true;
            expect(res.status.calledWith(200)).to.be.false;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(0);
            expect(response.saved.veterans).to.deep.equal([]);
            expect(response.failed).to.deep.equal([{
                id: 'vet-1',
                type: 'veteran',
                status: 409,
                error: response.errors[0]
            }]);
            expect(response.errors[0]).to.include('Failed to save veteran');
            expect(response.errors[0]).to.include('vet-1');
            expect(response.errors[0]).to.include('Document update conflict.');
        });

        it('should save the veteran when a 409 retry with the current revision succeeds', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({
                ok: false,
                status: 409,
                json: async () => ({ error: 'conflict', reason: 'Document update conflict.' })
            });

            global.fetch.onCall(3).resolves({
                ok: true,
                status: 200,
                json: async () => ({
                    _id: 'vet-1',
                    _rev: '2-current',
                    flight: { id: 'None', history: [{ id: 'earlier', change: 'other edit' }] },
                    guardian: { id: '' },
                    metadata: { updated_by: 'Someone Else' }
                })
            });

            global.fetch.onCall(4).resolves({
                ok: true,
                status: 201,
                json: async () => ({ ok: true, id: 'vet-1', rev: '3-saved' })
            });

            await addVeteransToFlight(req, res);

            const puts = global.fetch.getCalls().filter((call) => call.args[1]?.method === 'PUT');
            expect(puts).to.have.length(2);
            const retryBody = JSON.parse(puts[1].args[1].body);
            expect(retryBody._rev).to.equal('2-current');
            expect(retryBody.flight.id).to.equal('SSHF-Nov2024');
            expect(retryBody.flight.history.some((entry) => entry.change === 'other edit')).to.be.true;
            expect(retryBody.flight.history.some((entry) => entry.change.includes('changed flight from: None to: SSHF-Nov2024'))).to.be.true;

            expect(res.status.called).to.be.false;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.saved.veterans).to.deep.equal(['vet-1']);
            expect(response.failed).to.deep.equal([]);
            expect(response.errors).to.deep.equal([]);
        });

        it('should handle guardian with flight object but no id property', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });

            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            flight: { id: 'None', history: [] },
                            guardian: { id: 'guard-1'.padEnd(32, '0') },
                            metadata: {}
                        }
                    }]
                })
            });

            global.fetch.onCall(2).resolves({ ok: true, json: async () => ({ ok: true }) });

            // Guardian with flight object but no id
            let savedGuardianDoc = null;
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: 'guard-1'.padEnd(32, '0'),
                    type: 'Guardian',
                    flight: { history: [] }, // flight exists but no id
                    metadata: {}
                })
            });

            global.fetch.onCall(4).callsFake(async (url, options) => {
                savedGuardianDoc = JSON.parse(options.body);
                return { ok: true, json: async () => ({ ok: true }) };
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.guardians).to.equal(1);
            expect(savedGuardianDoc.flight.id).to.equal('SSHF-Nov2024');
            // The old flight should be 'None' since flight.id was undefined
            expect(savedGuardianDoc.flight.history[0].change).to.include('changed flight from: None to');
        });

        it('should return 400 for an invalid flight id before reading CouchDB', async () => {
            req.params.id = 'foo/bar';

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Invalid document id');
            expect(global.fetch.called).to.be.false;
        });

        it('should record a failure when a waitlist veteran id is not a valid document id', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'bad/vet',
                        value: '',
                        doc: {
                            _id: 'bad/vet',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(0);
            expect(response.failed[0]).to.include({
                id: 'bad/vet',
                type: 'veteran',
                status: 400
            });
            expect(response.failed[0].error).to.include('Invalid document id');
            expect(global.fetch.callCount).to.equal(2);
        });

        it('should record a failure when a paired guardian id is not a valid document id', async () => {
            const guardianId = 'bad/guardian'.padEnd(32, 'x');
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: guardianId },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.failed[0]).to.include({
                id: guardianId,
                type: 'guardian',
                status: 400
            });
            expect(response.failed[0].error).to.include('Invalid document id');
        });

        it('should report the re-read status when a veteran save conflicts and the current document cannot be loaded', async () => {
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: false,
                status: 409,
                json: async () => ({ error: 'conflict', reason: 'Document update conflict.' })
            });
            global.fetch.onCall(3).resolves({
                ok: false,
                status: 500,
                json: async () => ({ reason: 'unavailable' })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.calledWith(500)).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(0);
            expect(response.failed[0].id).to.equal('vet-1');
            expect(response.failed[0].status).to.equal(500);
            expect(response.failed[0].error).to.include('Unknown error');
        });

        it('should count a guardian as saved when a conflict retry finds the guardian already on the flight', async () => {
            const guardianId = 'g'.padEnd(32, '1');
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            flight: { id: 'None', history: [] },
                            guardian: { id: guardianId },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: guardianId,
                    type: 'Guardian',
                    flight: { id: 'None', history: [] },
                    metadata: {}
                })
            });
            global.fetch.onCall(4).resolves({
                ok: false,
                status: 409,
                json: async () => ({ error: 'conflict', reason: 'Document update conflict.' })
            });
            global.fetch.onCall(5).resolves({
                ok: true,
                json: async () => ({
                    _id: guardianId,
                    type: 'Guardian',
                    _rev: '3-current',
                    flight: { id: 'SSHF-Nov2024', history: [] },
                    metadata: {}
                })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.called).to.be.false;
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(1);
            expect(response.added.guardians).to.equal(1);
            expect(response.errors).to.deep.equal([]);
        });

        it('keeps an existing crew object when assigning a paired guardian to a flight', async () => {
            const guardianId = 'guard-1'.padEnd(32, '0');
            const storedCrew = { crew_position: 'Tour Lead', comms_username: 'TourLead1' };

            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-1',
                        value: '',
                        doc: {
                            _id: 'vet-1',
                            _rev: '1-xyz',
                            type: 'Veteran',
                            flight: { id: 'None', history: [] },
                            guardian: { id: guardianId },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true, id: 'vet-1', rev: '2-abc' })
            });
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({
                    _id: guardianId,
                    _rev: '1-grd',
                    type: 'Guardian',
                    crew: storedCrew,
                    flight: { id: 'None', history: [] },
                    metadata: {}
                })
            });
            global.fetch.onCall(4).resolves({
                ok: true,
                json: async () => ({ ok: true, rev: '2-grd' })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.guardians).to.equal(1);
            const savedGuardian = JSON.parse(global.fetch.getCall(4).args[1].body);
            expect(savedGuardian.crew).to.deep.equal(storedCrew);
            expect(savedGuardian.flight.id).to.equal('SSHF-Nov2024');
        });

        it('reads waitlist_veterans_active with the current limit, descending, and include_docs parameters', async () => {
            req.body.veteranCount = 12;
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({ rows: [] })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.called).to.equal(false);
            expect(global.fetch.callCount).to.equal(2);
            const url = String(global.fetch.getCall(1).args[0]);
            expect(url).to.include('/_design/basic/_view/waitlist_veterans_active?');
            const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
            expect(Object.fromEntries(query.entries())).to.deep.equal({
                limit: '12',
                descending: 'false',
                include_docs: 'true'
            });
        });

        it('adds flight-group mates of a selected veteran regardless of tier', async () => {
            req.body.veteranCount = 1;
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-wwii',
                        value: 'GroupA',
                        doc: {
                            _id: 'vet-wwii',
                            _rev: '1-xyz',
                            type: 'Veteran',
                            vet_type: 'WWII',
                            app_date: '2020-01-01',
                            flight: { id: 'None', group: 'GroupA', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        key: 'GroupA',
                        id: 'vet-gulf',
                        doc: {
                            _id: 'vet-gulf',
                            _rev: '1-gulf',
                            type: 'Veteran',
                            vet_type: 'Gulf War',
                            app_date: '2024-06-01',
                            flight: { id: 'None', group: 'GroupA', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(3).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });
            global.fetch.onCall(4).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            await addVeteransToFlight(req, res);

            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(2);
            expect(response.errors).to.deep.equal([]);
            const waitlistUrl = String(global.fetch.getCall(1).args[0]);
            expect(waitlistUrl).to.include('/_design/basic/_view/waitlist_veterans_active?');
            expect(waitlistUrl).to.include('limit=1');
            expect(String(global.fetch.getCall(2).args[0])).to.include('/_design/basic/_view/waitlist_veteran_groups');
            const saved = [3, 4].map((index) => JSON.parse(global.fetch.getCall(index).args[1].body));
            expect(saved.map((doc) => doc._id)).to.deep.equal(['vet-wwii', 'vet-gulf']);
            expect(saved[1].vet_type).to.equal('Gulf War');
            expect(saved[1].flight.id).to.equal('SSHF-Nov2024');
        });

        it('posts deduplicated group keys to waitlist_veteran_groups and keeps matched group members together', async () => {
            req.body.veteranCount = 3;
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        {
                            id: 'vet-a1',
                            value: 'GroupA',
                            doc: {
                                _id: 'vet-a1',
                                _rev: '1-a1',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupA', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        },
                        {
                            id: 'vet-a2',
                            value: 'GroupA',
                            doc: {
                                _id: 'vet-a2',
                                _rev: '1-a2',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupA', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        },
                        {
                            id: 'vet-b1',
                            value: 'GroupB',
                            doc: {
                                _id: 'vet-b1',
                                _rev: '1-b1',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupB', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        }
                    ]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({
                    rows: [
                        {
                            key: 'GroupA',
                            id: 'vet-a1',
                            doc: {
                                _id: 'vet-a1',
                                _rev: '1-a1',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupA', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        },
                        {
                            key: 'GroupA',
                            id: 'vet-a3',
                            doc: {
                                _id: 'vet-a3',
                                _rev: '1-a3',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupA', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        },
                        {
                            key: 'GroupB',
                            id: 'vet-b2-assigned',
                            doc: {
                                _id: 'vet-b2-assigned',
                                _rev: '1-b2',
                                type: 'Veteran',
                                flight: { id: 'OtherFlight', group: 'GroupB', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        },
                        {
                            key: 'GroupB',
                            id: 'vet-b3',
                            doc: {
                                _id: 'vet-b3',
                                _rev: '1-b3',
                                type: 'Veteran',
                                flight: { id: 'None', group: 'GroupB', history: [] },
                                guardian: { id: '' },
                                metadata: {}
                            }
                        }
                    ]
                })
            });
            for (let callIndex = 3; callIndex <= 7; callIndex += 1) {
                global.fetch.onCall(callIndex).resolves({
                    ok: true,
                    json: async () => ({ ok: true })
                });
            }

            await addVeteransToFlight(req, res);

            expect(res.status.called).to.equal(false);
            const response = res.json.firstCall.args[0];
            expect(response.added.veterans).to.equal(5);
            expect(response.errors).to.deep.equal([]);

            const [groupsUrl, groupsOptions] = global.fetch.getCall(2).args;
            const groupsUrlText = String(groupsUrl);
            const queryIndex = groupsUrlText.indexOf('?');
            expect(queryIndex).to.be.greaterThan(-1);
            expect(groupsUrlText.slice(0, queryIndex)).to.match(/\/_design\/basic\/_view\/waitlist_veteran_groups$/);
            const groupsQuery = new URLSearchParams(groupsUrlText.slice(queryIndex + 1));
            expect(Object.fromEntries(groupsQuery.entries())).to.deep.equal({
                descending: 'false',
                include_docs: 'true'
            });
            expect(groupsOptions.method).to.equal('POST');
            expect(groupsOptions.headers['Content-Type']).to.equal('application/json');
            expect(JSON.parse(groupsOptions.body)).to.deep.equal({
                keys: ['GroupA', 'GroupB']
            });

            const savedIds = [3, 4, 5, 6, 7].map((index) => JSON.parse(global.fetch.getCall(index).args[1].body)._id);
            expect(savedIds).to.deep.equal(['vet-a1', 'vet-a2', 'vet-b1', 'vet-a3', 'vet-b3']);
        });

        it('does not query waitlist_veteran_groups when no selected veterans have a group', async () => {
            req.body.veteranCount = 1;
            global.fetch.onCall(0).resolves({
                ok: true,
                json: async () => mockFlightDoc
            });
            global.fetch.onCall(1).resolves({
                ok: true,
                json: async () => ({
                    rows: [{
                        id: 'vet-solo',
                        value: '',
                        doc: {
                            _id: 'vet-solo',
                            _rev: '1-solo',
                            type: 'Veteran',
                            flight: { id: 'None', group: '', history: [] },
                            guardian: { id: '' },
                            metadata: {}
                        }
                    }]
                })
            });
            global.fetch.onCall(2).resolves({
                ok: true,
                json: async () => ({ ok: true })
            });

            await addVeteransToFlight(req, res);

            expect(res.status.called).to.equal(false);
            expect(global.fetch.callCount).to.equal(3);
            const calledUrls = global.fetch.getCalls().map((call) => String(call.args[0]));
            expect(calledUrls.some((url) => url.includes('waitlist_veteran_groups'))).to.equal(false);
        });
    });
});

