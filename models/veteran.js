import { trimStringValues } from '../utils/trim_strings.js';

/**
 * Conflict eras stored on vet_type. Order matches the legacy app:
 * WWII, Korea, Vietnam, Cold War, Gulf War, Afghanistan, Iraq, Other.
 */
export const VET_TYPES = [
    'WWII',
    'Korea',
    'Vietnam',
    'Cold War',
    'Gulf War',
    'Afghanistan',
    'Iraq',
    'Other'
];

export const VETERAN_FLIGHT_STATUSES = Object.freeze([
    'Active', 'Flown', 'Deceased', 'Removed', 'Future-Spring', 'Future-Fall', 'Future-PostRestriction'
]);
export const FLIGHT_BUSES = Object.freeze([
    'None', 'Alpha1', 'Alpha2', 'Alpha3', 'Alpha4', 'Alpha5',
    'Bravo1', 'Bravo2', 'Bravo3', 'Bravo4', 'Bravo5'
]);
export const APPAREL_JACKET_SIZES = Object.freeze(['None', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL']);
export const APPAREL_SHIRT_SIZES = Object.freeze([
    'None', 'WXS', 'WS', 'WM', 'WL', 'WXL', 'W2XL', 'W3XL', 'W4XL', 'W5XL',
    'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'
]);
export const VETERAN_APPAREL_DELIVERIES = Object.freeze(['None', 'Mailed', 'Pickup', 'Delivered']);
export const APPAREL_ITEMS = Object.freeze(['None', 'Jacket', 'Polo', 'Both']);
export const VETERAN_MEDICAL_LEVELS = Object.freeze(['1', '2', '3', '3.5', '4']);
export const FOOD_RESTRICTIONS = Object.freeze(['None', 'Gluten Free', 'Vegetarian', 'Vegan']);
export const ROOM_TYPES = Object.freeze(['None', 'Double', 'Single']);
export const SERVICE_BRANCHES = Object.freeze(['Unknown', 'Army', 'Air Force', 'Navy', 'Marines', 'Coast Guard']);
export const MEDIA_PERMISSIONS = Object.freeze(['Yes', 'No', 'Unknown']);
/**
 * Group names are used as lookup keys when veterans are added to a flight,
 * so names that collide with Object.prototype members are rejected.
 */
export const RESERVED_FLIGHT_GROUP_NAMES = Object.freeze(Object.getOwnPropertyNames(Object.prototype));
export const HOW_HEARD_ABOUT = Object.freeze([
    'Unknown', 'VA or vet org', 'radio segment', 'tv interview or segment',
    'school or community event', 'an SSHF event or fundraiser',
    'newspaper or magazine ad or story', 'social media', 'family or friend',
    'airport signage or experience', 'Kwik Trip Pump ad', 'other'
]);
export const GENDERS = Object.freeze(['M', 'F']);

export class Veteran {
    constructor(data = {}) {
        data = trimStringValues(data);
        this._id = data._id || '';
        this._rev = data._rev || '';
        this.type = data.type || '';
        this.name = {
            first: data.name?.first || '',
            middle: data.name?.middle || '',
            last: data.name?.last || '',
            nickname: data.name?.nickname || ''
        };
        this.birth_date = data.birth_date || '';
        this.gender = data.gender || 'M';
        this.address = {
            street: data.address?.street || '',
            city: data.address?.city || '',
            state: data.address?.state || '',
            zip: data.address?.zip || '',
            county: data.address?.county || '',
            phone_day: data.address?.phone_day || '',
            phone_eve: data.address?.phone_eve || '',
            phone_mbl: data.address?.phone_mbl || '',
            email: data.address?.email || ''
        };
        this.service = {
            branch: data.service?.branch || '',
            rank: data.service?.rank || '',
            dates: data.service?.dates || '',
            activity: data.service?.activity || ''
        };
        this.flight = {
            id: data.flight?.id || 'None',
            status: data.flight?.status || 'Active',
            group: data.flight?.group || '',
            bus: data.flight?.bus || 'None',
            seat: data.flight?.seat || '',
            confirmed_date: data.flight?.confirmed_date || '',
            confirmed_by: data.flight?.confirmed_by || '',
            status_note: data.flight?.status_note || '',
            history: data.flight?.history || [],
            nofly: data.flight?.nofly || false,
            vaccinated: data.flight?.vaccinated || false,
            mediaWaiver: data.flight?.mediaWaiver || false,
            infection_test: data.flight?.infection_test || false,
            waiver: data.flight?.waiver || false
        };
        this.medical = {
            form: data.medical?.form || false,
            release: data.medical?.release || false,
            level: data.medical?.level || '',
            limitations: data.medical?.limitations || '',
            food_restriction: data.medical?.food_restriction || 'None',
            usesCane: data.medical?.usesCane || false,
            usesWalker: data.medical?.usesWalker || false,
            usesWheelchair: data.medical?.usesWheelchair || false,
            usesScooter: data.medical?.usesScooter || false,
            requiresOxygen: data.medical?.requiresOxygen || false,
            examRequired: data.medical?.examRequired || false,
            review: data.medical?.review || '',
            isWheelchairBound: data.medical?.isWheelchairBound || false,
            alt_level: data.medical?.alt_level || ''
        };
        this.guardian = {
            id: data.guardian?.id || '',
            name: data.guardian?.name || '',
            pref_notes: data.guardian?.pref_notes || '',
            history: data.guardian?.history || []
        };
        this.app_date = data.app_date || '';
        this.vet_type = data.vet_type || 'WWII';
        this.shirt = {
            size: data.shirt?.size || 'None'
        };
        this.metadata = {
            created_at: data.metadata?.created_at || '',
            created_by: data.metadata?.created_by || '',
            updated_at: data.metadata?.updated_at || '',
            updated_by: data.metadata?.updated_by || ''
        };
        this.weight = data.weight || '';
        
        this.alt_contact = {
            name: data.alt_contact?.name || '',
            relation: data.alt_contact?.relation || '',
            address: {
                street: data.alt_contact?.address?.street || '',
                city: data.alt_contact?.address?.city || '',
                state: data.alt_contact?.address?.state || '',
                zip: data.alt_contact?.address?.zip || '',
                phone: data.alt_contact?.address?.phone || '',
                phone_mbl: data.alt_contact?.address?.phone_mbl || '',
                phone_eve: data.alt_contact?.address?.phone_eve || '',
                email: data.alt_contact?.address?.email || ''
            }
        };

        this.emerg_contact = {
            name: data.emerg_contact?.name || '',
            relation: data.emerg_contact?.relation || '',
            address: {
                street: data.emerg_contact?.address?.street || '',
                city: data.emerg_contact?.address?.city || '',
                state: data.emerg_contact?.address?.state || '',
                zip: data.emerg_contact?.address?.zip || '',
                phone: data.emerg_contact?.address?.phone || '',
                phone_mbl: data.emerg_contact?.address?.phone_mbl || '',
                phone_eve: data.emerg_contact?.address?.phone_eve || '',
                email: data.emerg_contact?.address?.email || ''
            }
        };

        this.accommodations = {
            departure_time: data.accommodations?.departure_time || '',
            arrival_date: data.accommodations?.arrival_date || '',
            notes: data.accommodations?.notes || '',
            departure_date: data.accommodations?.departure_date || '',
            arrival_flight: data.accommodations?.arrival_flight || '',
            attend_banquette: data.accommodations?.attend_banquette || '',
            departure_flight: data.accommodations?.departure_flight || '',
            arrival_time: data.accommodations?.arrival_time || '',
            banquette_guest: data.accommodations?.banquette_guest || '',
            room_type: data.accommodations?.room_type || 'None',
            hotel_name: data.accommodations?.hotel_name || ''
        };

        this.mail_call = {
            received: data.mail_call?.received || '',
            name: data.mail_call?.name || '',
            notes: data.mail_call?.notes || '',
            adopt: data.mail_call?.adopt || '',
            relation: data.mail_call?.relation || '',
            address: {
                phone: data.mail_call?.address?.phone || '',
                email: data.mail_call?.address?.email || ''
            }
        };

        this.call = {
            fm_number: data.call?.fm_number || '',
            notes: data.call?.notes || '',
            email_sent: data.call?.email_sent || false,
            assigned_to: data.call?.assigned_to || '',
            how_heard_about: data.call?.how_heard_about || 'Unknown',
            mail_sent: data.call?.mail_sent || false,
            history: data.call?.history || []
        };

        this.media_interview_ok = data.media_interview_ok || 'Unknown';
        this.media_newspaper_ok = data.media_newspaper_ok || 'Unknown';

        this.homecoming = {
            destination: data.homecoming?.destination || ''
        };

        this.apparel = {
            jacket_size: data.apparel?.jacket_size || 'None',
            notes: data.apparel?.notes || '',
            delivery: data.apparel?.delivery || 'None',
            item: data.apparel?.item || 'None',
            shirt_size: data.apparel?.shirt_size || 'None',
            date: data.apparel?.date || '',
            by: data.apparel?.by || ''
        };
    }

    // Enhanced validation with specific field rules
    validate() {
        const errors = [];

        // Required fields and pattern validations from template
        if (!this.name.first || !/^[a-zA-Z'. ]{2,}$/.test(this.name.first)) {
            errors.push('First name is required and must contain only letters, periods, apostrophes and spaces (min 2 chars)');
        }
        if (!this.name.last || !/^[a-zA-Z'. -]{2,}$/.test(this.name.last)) {
            errors.push('Last name is required and must contain only letters, periods, apostrophes, hyphens and spaces (min 2 chars)');
        }
        if (this.name.middle && !/^[a-zA-Z' ]*$/.test(this.name.middle)) {
            errors.push('Middle name must contain only letters, apostrophes and spaces');
        }
        if (this.name.nickname && !/^[a-zA-Z'. ]*$/.test(this.name.nickname)) {
            errors.push('Nickname must contain only letters, periods, apostrophes and spaces');
        }

        // Address validations
        if (!this.address.street || !/^[a-zA-Z0-9.,# /-]{2,}$/.test(this.address.street)) {
            errors.push('Street address is required and must contain only letters, numbers, and basic punctuation (min 2 chars)');
        }
        if (!this.address.city || !/^[a-zA-Z. -]{2,}$/.test(this.address.city)) {
            errors.push('City is required and must contain only letters, periods, hyphens and spaces (min 2 chars)');
        }
        if (!this.address.county || !/^[a-zA-Z. ]{2,}$/.test(this.address.county)) {
            errors.push('County is required and must contain only letters, periods and spaces (min 2 chars)');
        }
        if (!this.address.state || !/^[a-zA-Z]{2}$/.test(this.address.state)) {
            errors.push('State is required and must be exactly 2 letters');
        }
        if (!this.address.zip || !/^[0-9 -]{5,}$/.test(this.address.zip)) {
            errors.push('ZIP code is required and must contain at least 5 digits');
        }
        if (!this.address.phone_day || !/^[0-9 -]{12,}$/.test(this.address.phone_day)) {
            errors.push('Day phone is required and must contain at least 12 digits/characters');
        }
        if (this.address.phone_eve && !/^[0-9 -]*$/.test(this.address.phone_eve)) {
            errors.push('Evening phone must contain only numbers, spaces and hyphens');
        }
        if (this.address.phone_mbl && !/^[0-9 -]*$/.test(this.address.phone_mbl)) {
            errors.push('Mobile phone must contain only numbers, spaces and hyphens');
        }
        if (this.address.email && !/^[^@]+@[^@]+\.[^@]+$/.test(this.address.email)) {
            errors.push('Email must be a valid email address');
        }

        // Service history validations
        if (this.service.rank && !/^[a-zA-Z0-9.,# /-]*$/.test(this.service.rank)) {
            errors.push('Rank must contain only letters, numbers, and basic punctuation');
        }
        if (typeof this.service.activity !== 'string') {
            errors.push('Service activity must be a string');
        }
        if (typeof this.guardian.name !== 'string') {
            errors.push('Paired guardian name must be a string');
        }

        // Type validation
        if (this.type !== 'Veteran') {
            errors.push('Document type must be Veteran');
        }

        // Weight validation (numeric string)
        if (this.weight && (!/^\d{1,3}$/.test(this.weight) || this.weight < 60 || this.weight > 450)) {
            errors.push('Weight must be a number between 60-450');
        }

        // Emergency Contact validations
        if (this.emerg_contact.name && !/^[a-zA-Z'. -]{2,}$/.test(this.emerg_contact.name)) {
            errors.push('Emergency contact name must contain only letters, periods, apostrophes, hyphens and spaces (min 2 chars)');
        }
        if (this.emerg_contact.phone && !/^[0-9 -]{12,}$/.test(this.emerg_contact.phone)) {
            errors.push('Emergency contact phone must contain at least 12 digits/characters');
        }

        // Alternate Contact validations
        if (this.alt_contact.name && !/^[a-zA-Z'. -]{2,}$/.test(this.alt_contact.name)) {
            errors.push('Alternate contact name must contain only letters, periods, apostrophes, hyphens and spaces (min 2 chars)');
        }
        if (this.alt_contact.phone && !/^[0-9 -]{12,}$/.test(this.alt_contact.phone)) {
            errors.push('Alternate contact phone must contain at least 12 digits/characters');
        }

        // Mail Call validations
        if (this.mail_call.name && !/^[a-zA-Z'. -]{2,}$/.test(this.mail_call.name)) {
            errors.push('Mail call name must contain only letters, periods, apostrophes, hyphens and spaces (min 2 chars)');
        }
        if (this.mail_call.address.phone && !/^[0-9 -]{12,}$/.test(this.mail_call.address.phone)) {
            errors.push('Mail call phone must contain at least 12 digits/characters');
        }
        if (this.mail_call.address.email && !/^[^@]+@[^@]+\.[^@]+$/.test(this.mail_call.address.email)) {
            errors.push('Mail call email must be a valid email address');
        }

        // Media permissions validation
        if (this.media_interview_ok && !MEDIA_PERMISSIONS.includes(this.media_interview_ok)) {
            errors.push('Media interview permission must be Yes, No, or Unknown');
        }
        if (this.media_newspaper_ok && !MEDIA_PERMISSIONS.includes(this.media_newspaper_ok)) {
            errors.push('Media newspaper permission must be Yes, No, or Unknown');
        }

        // Apparel validations
        if (this.apparel.jacket_size && !APPAREL_JACKET_SIZES.includes(this.apparel.jacket_size)) {
            errors.push('Invalid jacket size');
        }
        if (this.apparel.shirt_size && !APPAREL_SHIRT_SIZES.includes(this.apparel.shirt_size)) {
            errors.push('Invalid shirt size');
        }
        if (this.apparel.delivery && !VETERAN_APPAREL_DELIVERIES.includes(this.apparel.delivery)) {
            errors.push('Invalid delivery method');
        }

        // Medical validations (additional)
        if (this.medical.level && !VETERAN_MEDICAL_LEVELS.includes(this.medical.level)) {
            errors.push('Medical level must be 1, 2, 3, 3.5, or 4');
        }
        if (this.medical.alt_level && !VETERAN_MEDICAL_LEVELS.includes(this.medical.alt_level)) {
            errors.push('Medical level must be 1, 2, 3, 3.5, or 4');
        }

        // Validate call history entries if present
        if (this.call.history && Array.isArray(this.call.history)) {
            this.call.history.forEach((entry, index) => {
                if (!entry.id || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(entry.id)) {
                    errors.push(`Call history entry ${index + 1} has invalid timestamp format`);
                }
                if (!entry.change || typeof entry.change !== 'string') {
                    errors.push(`Call history entry ${index + 1} must have a change description`);
                }
            });
        }
        if (this.call.how_heard_about && !HOW_HEARD_ABOUT.includes(this.call.how_heard_about)) {
            errors.push('Invalid how heard about value');
        }

        // Gender validation
        if (this.gender && !GENDERS.includes(this.gender)) {
            errors.push('Gender must be M or F');
        }

        // Service branch validation
        if (this.service.branch && !SERVICE_BRANCHES.includes(this.service.branch)) {
            errors.push('Invalid service branch');
        }

        // Veteran type validation
        if (this.vet_type && !VET_TYPES.includes(this.vet_type)) {
            errors.push('Invalid veteran type');
        }

        // Medical food restriction validation
        if (this.medical.food_restriction && !FOOD_RESTRICTIONS.includes(this.medical.food_restriction)) {
            errors.push('Invalid food restriction');
        }

        // Flight status validation
        if (this.flight.status && !VETERAN_FLIGHT_STATUSES.includes(this.flight.status)) {
            errors.push('Invalid flight status');
        }

        // Flight group is indexed by waitlist_veteran_groups and sorted as text
        if (typeof this.flight.group !== 'string') {
            errors.push('Flight group must be a string');
        } else if (RESERVED_FLIGHT_GROUP_NAMES.includes(this.flight.group.trim())) {
            errors.push(`Flight group cannot be ${this.flight.group.trim()}`);
        }

        // Flight bus validation
        if (this.flight.bus && !FLIGHT_BUSES.includes(this.flight.bus)) {
            errors.push('Invalid bus assignment');
        }

        // Apparel item validation
        if (this.apparel.item && !APPAREL_ITEMS.includes(this.apparel.item)) {
            errors.push('Invalid apparel item');
        }

        // Birth date validation
        if (this.birth_date && !/^\d{4}-\d{2}-\d{2}$/.test(this.birth_date)) {
            errors.push('Birth date must be in YYYY-MM-DD format');
        }

        // Accommodations room type validation
        if (this.accommodations?.room_type && !ROOM_TYPES.includes(this.accommodations.room_type)) {
            errors.push('Invalid room type');
        }

        if (errors.length > 0) {
            throw new Error('Validation failed: ' + errors.join('; '));
        }
        
        return true;
    }

    // Update metadata before save
    prepareForSave(user) {
        const userName = user.firstName + ' ' + user.lastName;
        // Format timestamp as yyyy-MM-DDThh:mm:ssZ without milliseconds
        const now = new Date();
        const timestamp = now.toISOString().split('.')[0] + 'Z';
        
        this.metadata.updated_at = timestamp;
        this.metadata.updated_by = userName;
        if (!this.metadata.created_at) {
            this.metadata.created_at = timestamp;
            this.metadata.created_by = userName;
        }
    }

    // New documents never keep client-supplied creation metadata
    prepareForCreate(user) {
        this.metadata.created_at = '';
        this.metadata.created_by = '';
        this.prepareForSave(user);
    }

    // History lines are written only by the server; a new record starts with none.
    resetHistory() {
        this.flight.history = [];
        this.guardian.history = [];
        this.call.history = [];
    }

    /**
     * Updates history arrays when tracked properties change.
     * 
     * VETERAN HISTORY TRACKING DOCUMENTATION:
     * ========================================
     * 
     * flight.history tracks changes to:
     * ---------------------------------
     * | Property               | Display Name             |
     * |------------------------|--------------------------|
     * | flight.id              | flight                   |
     * | flight.bus             | bus                      |
     * | flight.status          | status                   |
     * | flight.seat            | seat                     |
     * | flight.confirmed_date  | confirmed date           |
     * | flight.group           | group                    |
     * | flight.waiver          | flight waiver received   |
     * | flight.mediaWaiver     | media waiver received    |
     * | flight.vaccinated      | vaccinated               |
     * | flight.infection_test  | infection test           |
     * | flight.nofly           | flight nofly             |
     * | medical.release        | medical release received |
     * | medical.form           | medical form received    |
     * 
     * call.history tracks changes to:
     * -------------------------------
     * | Property               | Display Name             |
     * |------------------------|--------------------------|
     * | call.assigned_to       | assigned caller          |
     * | call.fm_number         | FM #                     |
     * | call.how_heard_about   | how heard about          |
     * | call.mail_sent         | veteran mail sent        |
     * | call.email_sent        | mail call email sent     |
     * | mail_call.received     | mail call received       |
     * | mail_call.adopt        | mail call adopt          |
     * 
     * guardian.history tracks pairing changes (handled in routes/guardians.js):
     * -------------------------------------------------------------------------
     * | Event                  | Format                                        |
     * |------------------------|-----------------------------------------------|
     * | Guardian paired        | "paired to: {guardianName} by: {userName}"    |
     * | Guardian unpaired      | "unpaired from: {guardianName} by: {userName}"|
     * 
     * @param {Veteran} currentVeteran - The current veteran document from the database
     * @param {Object} user - The user making the change (with firstName and lastName)
     */
    updateHistory(currentVeteran, user) {
        const userName = user.firstName + ' ' + user.lastName;
        // Format timestamp as yyyy-MM-DDThh:mm:ssZ without milliseconds
        const now = new Date();
        const timestamp = now.toISOString().split('.')[0] + 'Z';

        const historyMapping = [
            {
                'historyProperty': 'flight.history',
                'trackedProperties': [
                    { 'property': 'flight.id', 'name': 'flight' },
                    { 'property': 'flight.bus', 'name': 'bus' },
                    { 'property': 'flight.status', 'name': 'status' },
                    { 'property': 'flight.seat', 'name': 'seat' },
                    { 'property': 'flight.confirmed_date', 'name': 'confirmed date' },
                    { 'property': 'flight.group', 'name': 'group' },
                    { 'property': 'flight.waiver', 'name': 'flight waiver received' },
                    { 'property': 'flight.mediaWaiver', 'name': 'media waiver received' },
                    { 'property': 'flight.vaccinated', 'name': 'vaccinated' },
                    { 'property': 'flight.infection_test', 'name': 'infection test' },
                    { 'property': 'flight.nofly', 'name': 'flight nofly' },
                    { 'property': 'medical.release', 'name': 'medical release received' },
                    { 'property': 'medical.form', 'name': 'medical form received' }
                ]
            },
            {
                'historyProperty': 'call.history',
                'trackedProperties': [
                    { 'property': 'call.assigned_to', 'name': 'assigned caller' },
                    { 'property': 'call.fm_number', 'name': 'FM #' },
                    { 'property': 'call.how_heard_about', 'name': 'how heard about' },
                    { 'property': 'call.mail_sent', 'name': 'veteran mail sent' },
                    { 'property': 'call.email_sent', 'name': 'mail call email sent' },
                    { 'property': 'mail_call.received', 'name': 'mail call received' },
                    { 'property': 'mail_call.adopt', 'name': 'mail call adopt' }
                ]
            }
        ];

        historyMapping.forEach(mapping => {
            mapping.trackedProperties.forEach(trackedProperty => {
                this.checkForChanges(currentVeteran, mapping.historyProperty, trackedProperty, userName, timestamp);
            });
        });
    }
    
    getValue(obj, path) {
        const keys = path.split('.');
        let result = obj;
      
        for (const key of keys) {
          if (result && typeof result === 'object' && key in result) {
            result = result[key];
          } else {
            return undefined;
          }
        }
        return result;
      }

    checkForChanges(currentVeteran, historyProperty, trackedProperty, userName, timestamp) {
        const currentValue = this.getValue(currentVeteran, trackedProperty.property);
        const newValue = this.getValue(this, trackedProperty.property);
        if (currentValue !== newValue) {
            this.getValue(this, historyProperty).push({
                id: timestamp,
                change: `changed ${trackedProperty.name} from: ${currentValue} to: ${newValue} by: ${userName}`
            });
        }
    }
    
    toJSON() {
        return {
            _id: this._id,
            _rev: this._rev,
            type: this.type,
            name: this.name,
            birth_date: this.birth_date,
            gender: this.gender,
            address: this.address,
            service: this.service,
            flight: this.flight,
            medical: this.medical,
            guardian: this.guardian,
            app_date: this.app_date,
            vet_type: this.vet_type,
            shirt: this.shirt,
            metadata: this.metadata,
            weight: this.weight,
            alt_contact: this.alt_contact,
            emerg_contact: this.emerg_contact,
            accommodations: this.accommodations,
            mail_call: this.mail_call,
            call: this.call,
            media_interview_ok: this.media_interview_ok,
            media_newspaper_ok: this.media_newspaper_ok,
            homecoming: this.homecoming,
            apparel: this.apparel
        };
    }

    static fromJSON(json) {
        return new Veteran(json);
    }
}