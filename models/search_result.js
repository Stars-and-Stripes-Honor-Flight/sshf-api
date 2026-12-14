export class SearchResult {
    constructor(data) {
        this.type = data.type;
        this.name = data.name;
        this.phone = data.phone;
        this.city = data.city;
        this.appdate = data.appdate;
        this.flight = data.flight;
        this.status = data.status;
        this.pairing = data.pairing;
        this.pairingId = data.pairingId;
        if (data.matched_phone !== undefined) {
            this.matched_phone = data.matched_phone;
        }
        if (data.matched_phone_type !== undefined) {
            this.matched_phone_type = data.matched_phone_type;
        }
    }

    // Getter methods
    getType() { return this.type; }
    getName() { return this.name; }
    getPhone() { return this.phone; }
    getCity() { return this.city; }
    getAppDate() { return this.appdate; }
    getFlight() { return this.flight; }
    getStatus() { return this.status; }
    getPairing() { return this.pairing; }
    getPairingId() { return this.pairingId; }

    // Convert to JSON object
    toJSON() {
        const json = {
            type: this.type,
            name: this.name,
            phone: this.phone,
            city: this.city,
            appdate: this.appdate,
            flight: this.flight,
            status: this.status,
            pairing: this.pairing,
            pairingId: this.pairingId
        };
        if (this.matched_phone !== undefined) {
            json.matched_phone = this.matched_phone;
        }
        if (this.matched_phone_type !== undefined) {
            json.matched_phone_type = this.matched_phone_type;
        }
        return json;
    }
} 