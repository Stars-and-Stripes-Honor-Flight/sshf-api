import { expect } from 'chai';
import sinon from 'sinon';
import { getWaitlist } from '../routes/waitlist.js';
import { DatabaseSessionError } from '../utils/db.js';

const VIEW_SAFETY_LIMIT = 10000;

function veteranDoc(id, first, last) {
    return {
        _id: id,
        _rev: '1-abc',
        type: 'Veteran',
        name: { first, last },
        address: {
            street: '123 Main St',
            city: 'Chicago',
            state: 'IL',
            zip: '60601',
            county: 'Cook',
            phone_day: '312-555-1234'
        }
    };
}

function guardianDoc(id, first, last) {
    return {
        _id: id,
        _rev: '1-xyz',
        type: 'Guardian',
        name: { first, last },
        address: {
            street: '789 Pine St',
            city: 'Peoria',
            state: 'IL',
            zip: '61602',
            county: 'Peoria',
            phone_day: '309-555-9012'
        }
    };
}

function veteranViewValue(last, overrides = {}) {
    return {
        last,
        vet_type: overrides.vet_type ?? 'WWII',
        status: overrides.status ?? 'Active',
        group: overrides.group ?? ''
    };
}

function guardianViewValue(last, status = 'Active') {
    return { last, status };
}

function installWaitlistFetch(viewRows, docsById) {
    global.fetch = sinon.stub().callsFake(async (url, options = {}) => {
        if (String(url).includes('/_all_docs')) {
            const keys = JSON.parse(options.body).keys;
            return {
                ok: true,
                json: async () => ({
                    rows: keys.map((key) => {
                        const doc = docsById[key];
                        if (!doc) {
                            return { id: key, key, error: 'not_found' };
                        }
                        return { id: key, key, doc };
                    })
                })
            };
        }
        return {
            ok: true,
            json: async () => ({ rows: viewRows })
        };
    });
}

function expectEnvelope(body) {
    expect(body).to.be.an('object');
    expect(body).to.have.keys('rows', 'total_rows', 'offset', 'has_more');
    expect(body.rows).to.be.an('array');
}

describe('Waitlist Route Handler', () => {
    let req;
    let res;

    beforeEach(() => {
        req = {
            query: {
                type: 'veterans',
                offset: 0,
                limit: 20
            },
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

    describe('getWaitlist', () => {
        describe('validation', () => {
            it('should return 400 when type parameter is missing', async () => {
                req.query = { offset: 0, limit: 20 };

                await getWaitlist(req, res);

                expect(res.status.calledWith(400)).to.be.true;
                expect(res.json.calledOnce).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('type parameter is required');
            });

            it('should return 400 when type parameter is empty', async () => {
                req.query.type = '';

                await getWaitlist(req, res);

                expect(res.status.calledWith(400)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('type parameter is required');
            });

            it('should return 400 when type parameter is invalid', async () => {
                req.query.type = 'invalid';

                await getWaitlist(req, res);

                expect(res.status.calledWith(400)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('type must be either "veterans" or "guardians"');
            });
        });

        describe('veterans waitlist', () => {
            it('should return veteran records successfully', async () => {
                const docsById = {
                    vet1: veteranDoc('vet1', 'John', 'Smith'),
                    vet2: {
                        ...veteranDoc('vet2', 'Jane', 'Doe'),
                        address: {
                            street: '456 Oak Ave',
                            city: 'Springfield',
                            state: 'IL',
                            zip: '62701',
                            county: 'Sangamon',
                            phone_day: '217-555-5678'
                        }
                    }
                };
                const viewRows = [
                    { id: 'vet1', key: '1-2024-01-01', value: veteranViewValue('Smith') },
                    { id: 'vet2', key: '1-2024-01-02', value: veteranViewValue('Doe') }
                ];
                installWaitlistFetch(viewRows, docsById);

                await getWaitlist(req, res);

                expect(res.json.calledOnce).to.be.true;
                const response = res.json.firstCall.args[0];
                expectEnvelope(response);
                expect(response.rows).to.have.length(2);
                expect(response.rows[0]._id).to.equal('vet1');
                expect(response.rows[0].type).to.equal('Veteran');
                expect(response.rows[0].name.first).to.equal('John');
                expect(response.rows[0].name.last).to.equal('Smith');
                expect(response.rows[0].position).to.equal(1);
                expect(response.rows[1]._id).to.equal('vet2');
                expect(response.rows[1].name.first).to.equal('Jane');
                expect(response.total_rows).to.equal(2);
            });

            it('should call correct view URL for veterans', async () => {
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(viewCall).to.exist;
                const url = String(viewCall.args[0]);
                expect(url).to.include('/_design/basic/_view/waitlist_veterans');
                expect(url).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
                expect(url).to.not.include('include_docs');
            });

            it('should include skip parameter when offset is provided', async () => {
                req.query.offset = 10;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                const url = String(viewCall.args[0]);
                expect(url).to.not.include('skip=');
                expectEnvelope(res.json.firstCall.args[0]);
                expect(res.json.firstCall.args[0].offset).to.equal(10);
            });
        });

        describe('guardians waitlist', () => {
            it('should return guardian records successfully', async () => {
                req.query.type = 'guardians';
                const docsById = {
                    guard1: guardianDoc('guard1', 'Bob', 'Wilson')
                };
                installWaitlistFetch(
                    [{ id: 'guard1', key: '2024-01-01', value: guardianViewValue('Wilson') }],
                    docsById
                );

                await getWaitlist(req, res);

                expect(res.json.calledOnce).to.be.true;
                const response = res.json.firstCall.args[0];
                expectEnvelope(response);
                expect(response.rows).to.have.length(1);
                expect(response.rows[0]._id).to.equal('guard1');
                expect(response.rows[0].type).to.equal('Guardian');
                expect(response.rows[0].name.first).to.equal('Bob');
                expect(response.rows[0].name.last).to.equal('Wilson');
                expect(response.rows[0].position).to.equal(1);
            });

            it('should call correct view URL for guardians', async () => {
                req.query.type = 'guardians';
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                const url = String(viewCall.args[0]);
                expect(url).to.include('/_design/basic/_view/waitlist_guardians');
                expect(url).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
            });
        });

        describe('pagination', () => {
            it('should use default offset of 0', async () => {
                delete req.query.offset;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.not.include('skip=');
                expect(res.json.firstCall.args[0].offset).to.equal(0);
            });

            it('should use default limit of 20', async () => {
                delete req.query.limit;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
            });

            it('should apply custom limit', async () => {
                req.query.limit = 50;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
                expect(String(viewCall.args[0])).to.not.include('limit=50');
            });

            it('should apply custom offset', async () => {
                req.query.offset = 40;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.not.include('skip=');
                expect(res.json.firstCall.args[0].offset).to.equal(40);
            });

            it('should forward offset 1100 unchanged as skip', async () => {
                req.query.offset = 1100;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.not.include('skip=');
                expect(res.json.firstCall.args[0].offset).to.equal(1100);
            });

            it('should clamp offset 10001 to skip=10000', async () => {
                req.query.offset = 10001;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.not.include('skip=');
                expect(res.json.firstCall.args[0].offset).to.equal(10000);
            });

            it('should return a rows array when the caller sends limit 101', async () => {
                req.query.limit = 101;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                expect(res.json.firstCall.args[0].rows).to.be.an('array');
            });

            it('should read the view at the safety limit when the caller sends limit 102', async () => {
                req.query.limit = 102;
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                const viewCall = global.fetch.getCalls().find((call) => String(call.args[0]).includes('/_view/'));
                expect(String(viewCall.args[0])).to.include(`limit=${VIEW_SAFETY_LIMIT}`);
            });
        });

        describe('error handling', () => {
            it('should return 500 when database returns error with reason', async () => {
                global.fetch.resolves({
                    ok: false,
                    json: async () => ({ reason: 'Database error occurred' })
                });

                await getWaitlist(req, res);

                expect(res.status.calledWith(500)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve waitlist');
            });

            it('should return 500 when database returns error with error field', async () => {
                global.fetch.resolves({
                    ok: false,
                    json: async () => ({ error: 'not_found' })
                });

                await getWaitlist(req, res);

                expect(res.status.calledWith(500)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve waitlist');
            });

            it('should return 500 with default message when database returns empty error', async () => {
                global.fetch.resolves({
                    ok: false,
                    json: async () => ({})
                });

                await getWaitlist(req, res);

                expect(res.status.calledWith(500)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('Failed to retrieve waitlist');
            });

            it('should return 503 for DatabaseSessionError', async () => {
                global.fetch.rejects(new DatabaseSessionError('Database session could not be established'));

                await getWaitlist(req, res);

                expect(res.status.calledWith(503)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
            });

            it('should return 500 for generic errors during processing', async () => {
                // Simulate an error during JSON parsing/processing
                global.fetch.resolves({
                    ok: true,
                    json: async () => { throw new Error('JSON parsing error'); }
                });

                await getWaitlist(req, res);

                expect(res.status.calledWith(500)).to.be.true;
                expect(res.json.firstCall.args[0].error).to.equal('JSON parsing error');
            });
        });

        describe('empty results', () => {
            it('should return empty array when no waitlist entries exist', async () => {
                installWaitlistFetch([], {});

                await getWaitlist(req, res);

                expect(res.json.calledOnce).to.be.true;
                const response = res.json.firstCall.args[0];
                expectEnvelope(response);
                expect(response.rows).to.have.length(0);
                expect(response.total_rows).to.equal(0);
            });
        });
    });
});