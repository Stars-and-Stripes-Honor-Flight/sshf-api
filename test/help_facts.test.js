/**
 * Live help facts contract (issue #250, plan item 37).
 *
 * utils/help_facts.js exports:
 * - visibleHelpReports(permissions)
 */
import { expect } from 'chai';
import { permissionsForRoles } from '../utils/permissions.js';
import { loadModule } from './help_helpers.js';

async function loadFacts() {
    const mod = await loadModule('../utils/help_facts.js', 'utils/help_facts.js');
    expect(mod.visibleHelpReports, 'visibleHelpReports').to.be.a('function');
    return mod;
}

function reportIds(reports) {
    expect(reports).to.be.an('array');
    return reports.map((report) => report.id ?? report);
}

describe('Help live facts', () => {
    it('returns no reports for empty, missing, or non-array permissions', async () => {
        const { visibleHelpReports } = await loadFacts();
        expect(reportIds(visibleHelpReports([]))).to.deep.equal([]);
        expect(reportIds(visibleHelpReports(undefined))).to.deep.equal([]);
        expect(reportIds(visibleHelpReports(null))).to.deep.equal([]);
        expect(reportIds(visibleHelpReports('exports:read'))).to.deep.equal([]);
        expect(reportIds(visibleHelpReports({}))).to.deep.equal([]);
    });

    it('hides flight-packet from REVIEW-only and MEDICAL-only users and shows it to READ', async () => {
        const { visibleHelpReports } = await loadFacts();
        expect(reportIds(visibleHelpReports(permissionsForRoles(['REVIEW'])))).to.not.include('flight-packet');
        expect(reportIds(visibleHelpReports(permissionsForRoles(['MEDICAL'])))).to.not.include('flight-packet');
        expect(reportIds(visibleHelpReports(permissionsForRoles(['READ'])))).to.include('flight-packet');
    });
});
