/**
 * One complete veteran row the route tests hand to the CSV formatters.
 * The frozen CouchDB lists read nested fields without guards, so this
 * document has every object those lists touch.
 */
export function sampleExportRows(flightName, key) {
    const doc = {
        _id: 'vet-1',
        _rev: '1-abc',
        type: 'Veteran',
        app_date: '2020-01-02',
        birth_date: '1930-05-06',
        gender: 'M',
        vet_type: 'Korea',
        name: { first: 'Ada', middle: 'M', last: 'Lovelace', nickname: 'Al' },
        address: {
            street: '1 Main',
            city: 'Dayton',
            county: 'Montgomery',
            state: 'OH',
            zip: '45402',
            phone_day: '111',
            phone_eve: '222',
            phone_mbl: '333',
            email: 'a@b.c'
        },
        shirt: { size: 'M' },
        flight: {
            id: flightName,
            status: 'Active',
            status_note: 'note',
            confirmed_date: '2026-01-01',
            confirmed_by: 'sam',
            training: '',
            training_complete: false,
            training_notes: '',
            paid: false,
            exempt: false,
            seat: '12A',
            nofly: false,
            group: 'G1',
            waiver: 'Yes',
            booksOrdered: '',
            bus: 'Alpha4'
        },
        medical: {
            review: 'ok',
            experience: '',
            form: 'Yes',
            level: '1',
            alt_level: '2',
            food_restriction: 'None',
            examRequired: '',
            usesCane: 0,
            usesWalker: 0,
            usesWheelchair: 0,
            usesScooter: 0,
            isWheelchairBound: 0,
            requiresOxygen: 0
        },
        call: {
            assigned_to: 'pat',
            how_heard_about: 'web',
            fm_number: 'FM1',
            mail_sent: false,
            email_sent: false,
            notes: ''
        },
        guardian: { id: 'grd-1', name: 'Mary Jane Watson' },
        service: { branch: 'Army', rank: 'Sgt', dates: '1942-1945', activity: '' },
        mail_call: {
            name: 'MC',
            address: { phone: '444', email: 'mc@b.c' },
            received: '',
            adopt: '',
            notes: ''
        },
        homecoming: { destination: 'Home' },
        apparel: {
            item: '',
            jacket_size: '',
            shirt_size: 'XL',
            date: '2026-02-01',
            delivery: 'mail',
            notes: '',
            by: ''
        },
        emerg_contact: {
            name: 'Em',
            relation: 'child',
            address: { phone: '555', phone_eve: '', phone_mbl: '', email: 'em@b.c' }
        },
        alt_contact: {
            name: '',
            relation: '',
            address: { phone: '', phone_eve: '', phone_mbl: '', email: '' }
        },
        media_ok: '',
        media_interview_ok: '',
        metadata: { created_at: 'c', updated_at: 'u', created_by: 'cb', updated_by: 'ub' }
    };

    return [{
        id: doc._id,
        key,
        value: null,
        doc
    }];
}
