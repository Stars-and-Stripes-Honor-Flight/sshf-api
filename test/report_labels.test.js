import { expect } from 'chai';

// utils/report_labels.js exports conflictCode, branchCode, medLevelLabel, and
// three frozen tables: CONFLICT_CODES, BRANCH_CODES, and MED_LEVEL_LABELS.
const labelsModule = await loadOptional('../utils/report_labels.js');

async function loadOptional(specifier) {
    try {
        return await import(specifier);
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') {
            return { error: new Error('utils/report_labels.js is not implemented') };
        }
        throw error;
    }
}

function labels() {
    if (labelsModule.error) {
        throw labelsModule.error;
    }
    for (const name of ['conflictCode', 'branchCode', 'medLevelLabel', 'CONFLICT_CODES', 'BRANCH_CODES', 'MED_LEVEL_LABELS']) {
        expect(labelsModule[name], `utils/report_labels.js must export ${name}`).to.not.equal(undefined);
    }
    return labelsModule;
}

describe('report labels', () => {
    it('exports the decision 6 conflict, branch, and med-level tables frozen', () => {
        const { CONFLICT_CODES, BRANCH_CODES, MED_LEVEL_LABELS } = labels();

        expect(CONFLICT_CODES).to.deep.equal({
            Vietnam: 'VN',
            Korea: 'K',
            'Cold War': 'CW',
            'Gulf War': 'GW'
        });
        expect(Object.isFrozen(CONFLICT_CODES)).to.equal(true);

        expect(BRANCH_CODES).to.deep.equal({
            Army: 'A',
            'Air Force': 'AF',
            Navy: 'N',
            Marines: 'M',
            'Coast Guard': 'CG'
        });
        expect(Object.isFrozen(BRANCH_CODES)).to.equal(true);

        expect(MED_LEVEL_LABELS).to.deep.equal({
            1: '1.0',
            2: '2.0',
            3: '3.0',
            4: '4.0',
            3.5: '3.5'
        });
        expect(Object.isFrozen(MED_LEVEL_LABELS)).to.equal(true);
    });

    it('maps the four conflict names and prints any other stored value', () => {
        const { conflictCode } = labels();
        expect(conflictCode('Vietnam')).to.equal('VN');
        expect(conflictCode('Korea')).to.equal('K');
        expect(conflictCode('Cold War')).to.equal('CW');
        expect(conflictCode('Gulf War')).to.equal('GW');
        expect(conflictCode('WWII')).to.equal('WWII');
        expect(conflictCode('Afghanistan')).to.equal('Afghanistan');
        expect(conflictCode('Iraq')).to.equal('Iraq');
        expect(conflictCode('Other')).to.equal('Other');
        expect(conflictCode('vietnam')).to.equal('vietnam');
        expect(conflictCode('')).to.equal('');
    });

    it('maps the five branches and prints any other stored value, including Unknown', () => {
        const { branchCode } = labels();
        expect(branchCode('Army')).to.equal('A');
        expect(branchCode('Air Force')).to.equal('AF');
        expect(branchCode('Navy')).to.equal('N');
        expect(branchCode('Marines')).to.equal('M');
        expect(branchCode('Coast Guard')).to.equal('CG');
        expect(branchCode('Unknown')).to.equal('Unknown');
        expect(branchCode('Space Force')).to.equal('Space Force');
        expect(branchCode('')).to.equal('');
    });

    it('prints a numeric med level with one decimal and leaves a non-numeric string as stored', () => {
        const { medLevelLabel } = labels();
        expect(medLevelLabel('1')).to.equal('1.0');
        expect(medLevelLabel('2')).to.equal('2.0');
        expect(medLevelLabel('3')).to.equal('3.0');
        expect(medLevelLabel('3.5')).to.equal('3.5');
        expect(medLevelLabel('4')).to.equal('4.0');
        expect(medLevelLabel('6')).to.equal('6.0');
        expect(medLevelLabel('2.5')).to.equal('2.5');
        expect(medLevelLabel('1.0')).to.equal('1.0');
        expect(medLevelLabel('Main')).to.equal('Main');
        expect(medLevelLabel('Level A')).to.equal('Level A');
        expect(medLevelLabel('')).to.equal('');
    });
});
