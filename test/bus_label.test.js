import { expect } from 'chai';

// utils/bus_label.js exports busLabel(bus). The module is loaded dynamically so
// this file still runs, and each test fails, while the implementation is absent.
const busLabelModule = await loadOptional('../utils/bus_label.js');

async function loadOptional(specifier) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error('utils/bus_label.js is not implemented') };
        }
        throw error;
    }
}

function busLabel(bus) {
    if (busLabelModule.error) {
        throw busLabelModule.error;
    }
    if (typeof busLabelModule.busLabel !== 'function') {
        throw new Error('utils/bus_label.js must export busLabel(bus)');
    }
    return busLabelModule.busLabel(bus);
}

describe('busLabel', () => {
    it('maps Alpha1-Alpha5 and Bravo1-Bravo5 to Red, White, Blue, Green, Gold', () => {
        const colors = ['Red', 'White', 'Blue', 'Green', 'Gold'];
        for (const company of ['Alpha', 'Bravo']) {
            colors.forEach((color, index) => {
                const bus = `${company}${index + 1}`;
                expect(busLabel(bus), bus).to.equal(`${company} ${color}`);
            });
        }
        expect(busLabel('Alpha4')).to.equal('Alpha Green');
    });

    it('trims surrounding whitespace before matching', () => {
        expect(busLabel(' Alpha4 ')).to.equal('Alpha Green');
        expect(busLabel('\tBravo2\n')).to.equal('Bravo White');
    });

    it('returns an empty string for None, blank, null, and unrecognized buses', () => {
        for (const bus of ['None', '', null, undefined, 'alpha4', 'Alpha 4', 'Alpha6', 'bravo1', 'Shuttle']) {
            expect(busLabel(bus), JSON.stringify(bus)).to.equal('');
        }
    });
});
