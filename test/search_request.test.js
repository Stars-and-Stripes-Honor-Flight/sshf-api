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

    describe('removed query helpers', () => {
        it('does not expose getViewName or toQueryParams', () => {
            const request = new SearchRequest();
            expect(Object.prototype.hasOwnProperty.call(SearchRequest.prototype, 'getViewName')).to.equal(false);
            expect(Object.prototype.hasOwnProperty.call(SearchRequest.prototype, 'toQueryParams')).to.equal(false);
            expect(request.getViewName).to.equal(undefined);
            expect(request.toQueryParams).to.equal(undefined);
        });
    });

    describe('plan view', () => {
        it('plans all_by_status_type_and_name when status is not All', () => {
            const request = new SearchRequest({ status: 'Active' });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_status_type_and_name');
        });

        it('plans all_by_scope_and_phone when phone_num is provided', () => {
            const request = new SearchRequest({
                phone_num: '(312) 555-1212',
                status: 'All',
                flight: 'All'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('phone');
            expect(plan.view).to.equal('all_by_scope_and_phone');
        });

        it('plans all_by_flight_type_and_name when flight is not All', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_flight_type_and_name');
        });

        it('plans all_by_type_and_name when both status and flight are All', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'All'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_type_and_name');
        });
    });

    describe('plan name-list query', () => {
        it('plans status name-list keys, reduce false, and limit plus one', () => {
            const request = new SearchRequest({
                status: 'Active',
                lastname: 'Smith'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listStart).to.deep.equal(['Active', '*', 'smith']);
            expect(plan.listEnd).to.deep.equal(['Active', '*', 'smith\ufff0']);
            expect(plan.listReduce).to.equal(false);
            expect(plan.couchLimit).to.equal(26);
            expect(plan.limit).to.equal(25);
        });

        it('plans a phone read instead of name-list keys when phone_num is set', () => {
            const request = new SearchRequest({
                lastname: 'Smith',
                phone_num: '(312) 555-1212',
                status: 'All',
                flight: 'All'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('phone');
            expect(plan.view).to.equal('all_by_scope_and_phone');
            expect(plan.listView).to.equal(undefined);
            expect(plan.listStart).to.equal(undefined);
            expect(plan.couchLimit).to.equal(undefined);
        });

        it('plans couchLimit as the page size plus one for name list reads', () => {
            const request = new SearchRequest({
                phone_num: '',
                status: 'Active',
                flight: 'All',
                limit: 5
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.limit).to.equal(5);
            expect(plan.couchLimit).to.equal(6);
        });

        it('plans phone reads that do not use lastname when phone_num is set', () => {
            const request = new SearchRequest({
                lastname: 'CompletelyIgnored',
                phone_num: '999-8888'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('phone');
            expect(plan.view).to.equal('all_by_scope_and_phone');
            expect(JSON.stringify(plan.reads)).to.not.include('CompletelyIgnored');
            expect(JSON.stringify(plan.reads)).to.not.include('completelyignored');
        });

        it('plans flight name-list keys', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024',
                lastname: 'Smith'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_flight_type_and_name');
            expect(plan.listStart).to.deep.equal(['SSHF-Nov2024', '*', 'smith']);
            expect(plan.listEnd).to.deep.equal(['SSHF-Nov2024', '*', 'smith\ufff0']);
        });

        it('plans all-scope name-list keys and limit plus one', () => {
            const request = new SearchRequest({
                status: 'All',
                flight: 'All',
                lastname: 'Smith'
            });
            const plan = request.plan();
            expect(plan.path).to.equal('name');
            expect(plan.listView).to.equal('all_by_type_and_name');
            expect(plan.listStart).to.deep.equal(['*', 'smith']);
            expect(plan.listEnd).to.deep.equal(['*', 'smith\ufff0']);
            expect(plan.couchLimit).to.equal(26);
        });

        it('plans lowercased prefix keys for spaced and mixed-case last names', () => {
            const cases = [
                {
                    label: 'Le Roy',
                    status: 'Active',
                    flight: 'All',
                    start: ['Active', '*', 'leroy'],
                    end: ['Active', '*', 'leroy\ufff0']
                },
                {
                    label: 'le roy',
                    status: 'All',
                    flight: 'All',
                    start: ['*', 'leroy'],
                    end: ['*', 'leroy\ufff0']
                },
                {
                    label: 'LeRoy',
                    status: 'Active',
                    flight: 'All',
                    start: ['Active', '*', 'leroy'],
                    end: ['Active', '*', 'leroy\ufff0']
                },
                {
                    label: 'leroy',
                    status: 'All',
                    flight: 'SSHF-Nov2024',
                    start: ['SSHF-Nov2024', '*', 'leroy'],
                    end: ['SSHF-Nov2024', '*', 'leroy\ufff0']
                }
            ];

            cases.forEach(({ label, status, flight, start, end }) => {
                const request = new SearchRequest({
                    status,
                    flight,
                    lastname: label
                });
                const plan = request.plan();
                expect(plan.listStart, label).to.deep.equal(start);
                expect(plan.listEnd, label).to.deep.equal(end);
                expect(request.lastname, label).to.equal(label);
                expect(request.lastnameKey, label).to.equal(prefixRange(label).startkey);
            });
        });

        it('plans start keys with apostrophes and periods stripped and hyphens kept', () => {
            const obrien = new SearchRequest({
                status: 'All',
                flight: 'All',
                lastname: "O'Brien"
            });
            expect(obrien.plan().listStart).to.deep.equal(['*', 'obrien']);

            const stJohn = new SearchRequest({
                status: 'Active',
                lastname: 'St. John'
            });
            expect(stJohn.plan().listStart).to.deep.equal(['Active', '*', 'stjohn']);

            const hyphenated = new SearchRequest({
                status: 'All',
                flight: 'SSHF-Nov2024',
                lastname: 'Smith-Jones'
            });
            expect(hyphenated.plan().listStart).to.deep.equal(['SSHF-Nov2024', '*', 'smith-jones']);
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