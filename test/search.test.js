import { expect } from 'chai';
import sinon from 'sinon';
import { getSearch } from '../routes/search.js';
import { PHONE_FETCH_LIMIT, SearchRequest } from '../models/search_request.js';

describe('Search Route', () => {
    let req, res, next;

    beforeEach(() => {
        req = {
            query: {
                status: 'Active',
                flight: 'All',
                lastname: 'Smith',
                limit: 25
            },
            dbCookie: 'auth-cookie'
        };
        res = {
            status: sinon.stub().returnsThis(),
            json: sinon.spy()
        };
        next = sinon.spy();
    });

    afterEach(() => {
        sinon.restore();
    });

    function stubNameSearch(listRows, count = listRows.length) {
        global.fetch = sinon.stub();
        global.fetch.onCall(0).resolves({
            ok: true,
            json: async () => ({ rows: listRows })
        });
        global.fetch.onCall(1).resolves({
            ok: true,
            json: async () => ({ rows: [{ value: count }] })
        });
    }

    function stubPhoneReads(rowsByRead) {
        global.fetch = sinon.stub();
        rowsByRead.forEach((rows, index) => {
            global.fetch.onCall(index).resolves({
                ok: true,
                json: async () => ({ rows })
            });
        });
    }

    describe('getSearch', () => {
        it('should return 400 when phone_num has fewer than 3 numeric digits', async () => {
            req.query = {
                ...req.query,
                phone_num: '12'
            };

            global.fetch = sinon.stub();

            await getSearch(req, res, next);

            expect(res.status.calledWith(400)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('phone_num must contain at least 3 numeric digits');
            expect(global.fetch.called).to.be.false;
        });

        it('should query the name index with a lowercased prefix', async () => {
            req.query.lastname = 'Le Roy';
            stubNameSearch([{
                id: '1',
                key: ['Active', '*', 'leroy'],
                value: {
                    type: 'veteran',
                    name: 'Jean Le Roy',
                    phone: '217-555-1234',
                    city: 'Springfield',
                    status: 'Active'
                }
            }]);

            await getSearch(req, res, next);

            expect(res.json.calledOnce).to.be.true;
            const fetchUrl = global.fetch.firstCall.args[0];
            expect(fetchUrl).to.include('/_design/basic/_view/all_by_status_type_and_name?');
            expect(fetchUrl).to.include(`startkey=${encodeURIComponent('["Active","*","leroy"]')}`);
        });

        it('should return search results', async () => {
            stubNameSearch([{
                id: '1',
                key: ['Active', '*', 'smith'],
                value: {
                    type: 'veteran',
                    name: 'John Smith',
                    phone: '217-555-1234',
                    city: 'Springfield',
                    status: 'Active'
                }
            }]);

            await getSearch(req, res, next);

            expect(res.json.calledOnce).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.total_rows).to.equal(1);
            expect(response.has_more).to.equal(false);
            expect(response.rows[0].value.name).to.equal('John Smith');
        });

        it('reads the Active status phone scope with a 1000-row cap', async () => {
            req.query = {
                limit: 5,
                lastname: 'Ignored',
                status: 'Active',
                flight: 'All',
                phone_num: '(312) 555-1212'
            };

            const veteranRow = {
                id: '6',
                key: ['status', 'Active', 'Veteran', 'prefix', '3125551212'],
                value: {
                    type: 'veteran',
                    name: 'Active Match',
                    phone: '(312) 555-1212',
                    matched_phone: '(312) 555-1212',
                    matched_phone_type: 'day',
                    status: 'Active',
                    flight: 'SSHF-Nov2024'
                }
            };
            stubPhoneReads([[veteranRow], []]);

            await getSearch(req, res, next);

            expect(res.json.calledOnce).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.total_rows).to.equal(1);
            expect(response.rows).to.have.lengthOf(1);
            expect(response.rows[0].value.name).to.equal('Active Match');

            const fetchUrl = global.fetch.firstCall.args[0];
            expect(PHONE_FETCH_LIMIT).to.equal(1000);
            expect(fetchUrl).to.include('/_design/basic/_view/all_by_scope_and_phone?');
            expect(fetchUrl).to.include('limit=1000');
            expect(fetchUrl).to.include(encodeURIComponent('["status","Active","Veteran","prefix","3125551212"]'));
        });

        it('should apply user limit after merging phone scope reads', async () => {
            req.query = {
                limit: 1,
                lastname: 'Ignored',
                status: 'Active',
                flight: 'All',
                phone_num: '(312) 555-1212'
            };

            const veteranRows = [
                {
                    id: '1',
                    key: ['status', 'Active', 'Veteran', 'prefix', '3125551212'],
                    value: {
                        type: 'veteran',
                        name: 'Active One',
                        phone: '(312) 555-1212',
                        matched_phone: '(312) 555-1212',
                        matched_phone_type: 'day',
                        status: 'Active',
                        flight: 'SSHF-Nov2024'
                    }
                },
                {
                    id: '2',
                    key: ['status', 'Active', 'Veteran', 'prefix', '3125551212'],
                    value: {
                        type: 'veteran',
                        name: 'Active Two',
                        phone: '(312) 555-1212',
                        matched_phone: '(312) 555-1212',
                        matched_phone_type: 'day',
                        status: 'Active',
                        flight: 'SSHF-Oct2024'
                    }
                }
            ];
            stubPhoneReads([veteranRows, []]);

            await getSearch(req, res, next);

            const response = res.json.firstCall.args[0];
            expect(response.total_rows).to.equal(2);
            expect(response.rows).to.have.lengthOf(1);
            expect(response.rows[0].value.name).to.equal('Active One');
            expect(response.has_more).to.equal(true);
        });

        it('uses the status phone scope and ignores flight when status and flight are both set', async () => {
            req.query = {
                limit: 25,
                lastname: 'Ignored',
                status: 'Active',
                flight: 'SSHF-Nov2024',
                phone_num: '(312) 555-1212'
            };

            const veteranRows = [
                {
                    id: '1',
                    key: ['status', 'Active', 'Veteran', 'prefix', '3125551212'],
                    value: {
                        type: 'veteran',
                        name: 'John Smith',
                        phone: '(312) 555-1212',
                        matched_phone: '(312) 555-1212',
                        matched_phone_type: 'day',
                        flight: 'SSHF-Nov2024',
                        status: 'Active'
                    }
                },
                {
                    id: '3',
                    key: ['status', 'Active', 'Veteran', 'prefix', '3125551212'],
                    value: {
                        type: 'veteran',
                        name: 'Bob Example',
                        phone: '(312) 555-1212',
                        matched_phone: '(312) 555-1212',
                        matched_phone_type: 'day',
                        flight: 'SSHF-Oct2024',
                        status: 'Active'
                    }
                }
            ];
            stubPhoneReads([veteranRows, []]);

            await getSearch(req, res, next);

            expect(new SearchRequest(req.query).flight).to.equal('All');
            expect(global.fetch.firstCall.args[0]).to.include(encodeURIComponent('["status","Active","Veteran","prefix","3125551212"]'));
            expect(global.fetch.firstCall.args[0]).to.not.include('SSHF-Nov2024');

            const response = res.json.firstCall.args[0];
            expect(response.total_rows).to.equal(2);
            expect(response.rows).to.have.lengthOf(2);
            expect(response.rows.map((row) => row.value.name)).to.deep.equal(['Bob Example', 'John Smith']);
            expect(response.rows.every((row) => row.value.status === 'Active')).to.equal(true);
        });

        it('should handle phone search responses with missing rows', async () => {
            req.query = {
                limit: 25,
                lastname: 'Ignored',
                status: 'All',
                flight: 'All',
                phone_num: '(312) 555-1212'
            };

            stubPhoneReads([[], []]);

            await getSearch(req, res, next);

            expect(res.json.calledOnce).to.be.true;
            const response = res.json.firstCall.args[0];
            expect(response.total_rows).to.equal(0);
            expect(response.rows).to.deep.equal([]);
        });

        it('should handle database errors', async () => {
            // Network errors are now retried, and after 3 retries result in 503
            global.fetch = sinon.stub().rejects(new Error('Database error'));

            await getSearch(req, res, next);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        it('should return 503 when database session cannot be established', async () => {
            global.fetch = sinon.stub().resolves({
                ok: false,
                status: 401
            });

            await getSearch(req, res, next);

            expect(res.status.calledWith(503)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.include('Database session could not be established');
        });

        it('should return 500 for non-session errors', async () => {
            // Simulate a successful fetch but json() throws an error
            global.fetch = sinon.stub().resolves({
                ok: true,
                status: 200,
                json: async () => { throw new Error('Invalid JSON response'); }
            });

            await getSearch(req, res, next);

            expect(res.status.calledWith(500)).to.be.true;
            expect(res.json.firstCall.args[0].error).to.equal('Invalid JSON response');
        });
    });
}); 