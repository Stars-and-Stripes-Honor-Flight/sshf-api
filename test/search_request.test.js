import { expect } from 'chai';
import { SearchRequest } from '../models/search_request.js';
import { prefixRange } from '../models/paged_response.js';

describe('SearchRequest', () => {
    describe('constructor', () => {
        it('should use default values when no data provided', () => {
            const request = new SearchRequest();
            expect(request.limit).to.equal(25);
            expect(request.lastname).to.equal('');
            expect(request.offset).to.equal(0);
            expect(request.type).to.equal(null);
            expect(request.status).to.equal('Active');
            expect(request.flight).to.equal('All');
            expect(request.phone_num).to.equal('');
        });

        it('should use provided values', () => {
            const data = {
                limit: 50,
                lastname: 'Smith',
                status: 'Flown',
                flight: 'SSHF-Nov2024',
                phone_num: ''
            };
            const request = new SearchRequest(data);
            expect(request.limit).to.equal(50);
            expect(request.lastname).to.equal('Smith');
            expect(request.status).to.equal('Flown');
            expect(request.flight).to.equal('All');
            expect(request.phone_num).to.equal('');
        });
    });

    describe('validateAndNormalize', () => {
        it('should force flight to All when status is not All', () => {
            const request = new SearchRequest({
                status: 'Active',
                flight: 'SSHF-Nov2024'
            });
            expect(request.flight).to.equal('All');
        });

        it('forces flight to All when phone_num is provided and status is not All', () => {
            const request = new SearchRequest({
                status: 'Active',
                flight: 'SSHF-Nov2024',
                phone_num: '555-1212'
            });
            expect(request.flight).to.equal('All');
        });

        it('should throw validation error when phone_num has fewer than 3 digits', () => {
            expect(() => new SearchRequest({
                phone_num: '5-5'
            })).to.throw('Validation failed: phone_num must contain at least 3 numeric digits');
        });
    });

    describe('getViewName', () => {
        it('should return all_by_status_type_and_name when status is not All', () => {
            const request = new SearchRequest({ status: 'Active' });
            expect(request.getViewName()).to.equal('all_by_status_type_and_name');
        });

        it('should return all_by_scope_and_phone when phone_num is provided', () => {
            const request = new SearchRequest({
                phone_num: '(312) 555-1212',
                status: 'All',
                flight: 'All'
            });
            expect(request.getViewName()).to.equal('all_by_scope_and_phone');
        });

        it('should return all_by_flight_type_and_name when flight is not All', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024'
            });
            expect(request.getViewName()).to.equal('all_by_flight_type_and_name');
        });

        it('should return all_by_type_and_name when both status and flight are All', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'All'
            });
            expect(request.getViewName()).to.equal('all_by_type_and_name');
        });
    });

    describe('toQueryParams', () => {
        it('should generate correct params for status search', () => {
            const request = new SearchRequest({
                status: 'Active',
                lastname: 'Smith'
            });
            const params = new URLSearchParams(request.toQueryParams());
            expect(params.get('startkey')).to.equal('["Active","*","smith"]');
            expect(params.get('endkey')).to.equal('["Active","*","smith\ufff0"]');
            expect(params.get('reduce')).to.equal('false');
            expect(params.get('limit')).to.equal('26');
        });

        it('should describe the name list read for an all-scope phone-free search only', () => {
            const request = new SearchRequest({
                lastname: 'Smith',
                phone_num: '(312) 555-1212',
                status: 'All',
                flight: 'All'
            });
            const params = request.toQueryParams();
            expect(params).to.equal('');
        });

        it('should use limit plus one for name list reads', () => {
            const request = new SearchRequest({
                phone_num: '',
                status: 'Active',
                flight: 'All',
                limit: 5
            });
            const params = new URLSearchParams(request.toQueryParams());
            expect(params.get('limit')).to.equal('6');
        });

        it('should ignore lastname for key generation when phone_num is provided', () => {
            const request = new SearchRequest({
                lastname: 'CompletelyIgnored',
                phone_num: '999-8888'
            });
            expect(request.toQueryParams()).to.equal('');
        });

        it('should generate correct params for flight search', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024',
                lastname: 'Smith'
            });
            const params = new URLSearchParams(request.toQueryParams());
            expect(params.get('startkey')).to.equal('["SSHF-Nov2024","*","smith"]');
            expect(params.get('endkey')).to.equal('["SSHF-Nov2024","*","smith\ufff0"]');
        });

        it('should generate correct params for name-only search', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'All',
                lastname: 'Smith'
            });
            const params = new URLSearchParams(request.toQueryParams());
            expect(params.get('startkey')).to.equal('["*","smith"]');
            expect(params.get('endkey')).to.equal('["*","smith\ufff0"]');
            expect(params.get('limit')).to.equal('26');
        });

        it('normalizes lastname keys to a lowercased prefix', () => {
            const cases = [
                {
                    label: 'Le Roy',
                    status: 'Active',
                    flight: 'All',
                    startkey: '["Active","*","leroy"]',
                    endkey: '["Active","*","leroy\ufff0"]'
                },
                {
                    label: 'le roy',
                    status: 'All',
                    flight: 'All',
                    startkey: '["*","leroy"]',
                    endkey: '["*","leroy\ufff0"]'
                },
                {
                    label: 'LeRoy',
                    status: 'Active',
                    flight: 'All',
                    startkey: '["Active","*","leroy"]',
                    endkey: '["Active","*","leroy\ufff0"]'
                },
                {
                    label: 'leroy',
                    status: 'All',
                    flight: 'SSHF-Nov2024',
                    startkey: '["SSHF-Nov2024","*","leroy"]',
                    endkey: '["SSHF-Nov2024","*","leroy\ufff0"]'
                }
            ];

            cases.forEach(({ label, status, flight, startkey, endkey }) => {
                const request = new SearchRequest({
                    status,
                    flight,
                    lastname: label
                });
                const params = new URLSearchParams(request.toQueryParams());
                expect(params.get('startkey'), label).to.equal(startkey);
                expect(params.get('endkey'), label).to.equal(endkey);
                expect(request.lastname, label).to.equal(label);
                expect(request.lastnameKey, label).to.equal(prefixRange(label).startkey);
            });
        });

        it('should strip apostrophes and periods from lastname startkeys and keep other characters', () => {
            const obrien = new SearchRequest({
                status: 'All',
                flight: 'All',
                lastname: "O'Brien"
            });
            expect(new URLSearchParams(obrien.toQueryParams()).get('startkey')).to.equal('["*","obrien"]');

            const stJohn = new SearchRequest({
                status: 'Active',
                lastname: 'St. John'
            });
            expect(new URLSearchParams(stJohn.toQueryParams()).get('startkey')).to.equal('["Active","*","stjohn"]');

            const hyphenated = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024',
                lastname: 'Smith-Jones'
            });
            expect(new URLSearchParams(hyphenated.toQueryParams()).get('startkey'))
                .to.equal('["SSHF-Nov2024","*","smith-jones"]');
        });
    });

    describe('toJSON', () => {
        it('should return correct JSON representation', () => {
            const request = new SearchRequest({
                limit: 50,
                lastname: 'Smith',
                status: 'Active',
                flight: 'All',
                phone_num: ''
            });

            const json = request.toJSON();

            expect(json).to.deep.equal({
                limit: 50,
                offset: 0,
                lastname: 'Smith',
                type: null,
                status: 'Active',
                flight: 'All',
                phone_num: '',
                viewName: 'all_by_status_type_and_name'
            });
        });

        it('should keep the typed lastname when spaces are removed only for the index key', () => {
            const request = new SearchRequest({
                lastname: 'Le Roy',
                status: 'Active'
            });

            expect(request.toJSON().lastname).to.equal('Le Roy');
        });
    });
});