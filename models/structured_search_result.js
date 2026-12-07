import { busLabel } from '../utils/bus_label.js';

/**
 * Shape a CouchDB document into a structured search results row.
 * @param {object} doc
 * @returns {object}
 */
export function shapeStructuredSearchRow(doc) {
    const type = doc.type || '';
    const first = doc.name?.first || '';
    const last = doc.name?.last || '';
    const name = `${first} ${last}`.trim();
    const nickname = doc.name?.nickname || '';
    const phone = doc.address?.phone_day || '-';
    const cityState = [doc.address?.city, doc.address?.state].filter(Boolean).join(', ');
    const city = cityState || '';
    const appdate = doc.app_date || '';
    const flight = doc.flight?.id || '-';
    const status = doc.flight?.status || '-';
    const bus = busLabel(doc.flight?.bus) || '';

    let pairing = '-';
    let pairingId = '';
    if (type === 'Veteran') {
        pairing = doc.guardian?.name || 'None';
        pairingId = doc.guardian?.id || '';
    } else if (type === 'Guardian') {
        pairing = 'None';
        const pairings = doc.veteran?.pairings;
        if (Array.isArray(pairings) && pairings.length > 0) {
            pairing = pairings[0]?.name || 'None';
            pairingId = pairings[0]?.id || '';
        }
    }

    return {
        id: doc._id,
        type,
        name,
        nickname,
        phone,
        city,
        appdate,
        flight,
        status,
        bus,
        pairing,
        pairingId
    };
}