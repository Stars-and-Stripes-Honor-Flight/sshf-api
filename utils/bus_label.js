const BUS_COLORS = Object.freeze(['Red', 'White', 'Blue', 'Green', 'Gold']);

const VALID_BUS_PATTERN = /^(Alpha|Bravo)([1-5])$/;

/**
 * Map Alpha1–Alpha5 and Bravo1–Bravo5 to color labels (lanyard order).
 * @param {unknown} bus
 * @returns {string}
 */
export function busLabel(bus) {
    if (bus === null || bus === undefined) {
        return '';
    }
    if (typeof bus !== 'string') {
        return '';
    }
    const trimmed = bus.trim();
    const match = VALID_BUS_PATTERN.exec(trimmed);
    if (!match) {
        return '';
    }
    const index = Number(match[2]) - 1;
    const color = BUS_COLORS[index];
    return `${match[1]} ${color}`;
}