import { FlightDetailPair, FlightDetailPerson, VALID_BUSES } from '../models/flight_detail.js';
import { VALID_CREW_POSITIONS } from '../models/guardian.js';
import { busLabel } from '../utils/bus_label.js';
import { branchCode, conflictCode, medLevelLabel } from '../utils/report_labels.js';

const BUS_ORDER = VALID_BUSES.filter((bus) => bus !== 'None');

const BASE_ROSTER_COLUMNS = [
    { id: 'conflict', label: 'Conflict', type: 'string' },
    { id: 'branch', label: 'Branch', type: 'string' },
    { id: 'seat', label: 'Seat', type: 'string' },
    { id: 'medLevel', label: 'Med Level', type: 'string' },
    { id: 'veteranLast', label: 'Veteran Last', type: 'string' },
    { id: 'veteranFirst', label: 'Veteran First', type: 'string' },
    { id: 'guardianLast', label: 'Guardian Last', type: 'string' },
    { id: 'guardianFirst', label: 'Guardian First', type: 'string' },
    { id: 'tip', label: '$', type: 'string' }
];

const CELL_COLUMNS = [
    { id: 'seat', label: 'Seat', type: 'string' },
    { id: 'last', label: 'Guardian Last', type: 'string' },
    { id: 'first', label: 'Guardian First', type: 'string' },
    { id: 'cellPhone', label: 'Cell number', type: 'string' },
    { id: 'notes', label: 'Notes', type: 'string' }
];

const CREW_COLUMNS = [
    { id: 'position', label: 'Position', type: 'string' },
    { id: 'last', label: 'Last', type: 'string' },
    { id: 'first', label: 'First', type: 'string' }
];

function comparePeople(lastA, firstA, lastB, firstB) {
    const normLastA = typeof lastA === 'string' ? lastA : '';
    const normLastB = typeof lastB === 'string' ? lastB : '';
    const normFirstA = typeof firstA === 'string' ? firstA : '';
    const normFirstB = typeof firstB === 'string' ? firstB : '';

    const emptyA = normLastA.trim() === '';
    const emptyB = normLastB.trim() === '';
    if (emptyA !== emptyB) {
        return emptyA ? 1 : -1;
    }

    const lastCmp = normLastA.localeCompare(normLastB, undefined, { sensitivity: 'accent' });
    if (lastCmp !== 0) {
        return lastCmp;
    }
    return normFirstA.localeCompare(normFirstB, undefined, { sensitivity: 'accent' });
}

function busParts(bus) {
    const label = busLabel(bus);
    if (!label) {
        return { busLabel: '', company: '', color: '' };
    }
    const pieces = label.split(' ');
    const company = pieces[0] || '';
    const color = pieces.slice(1).join(' ') || '';
    return { busLabel: label, company, color };
}

function isColoredBus(bus) {
    return typeof bus === 'string' && bus !== 'None' && VALID_BUSES.includes(bus) && busLabel(bus) !== '';
}

function personBus(doc) {
    const bus = doc?.flight?.bus;
    return typeof bus === 'string' ? bus.trim() : '';
}

function isExcluded(doc) {
    const status = doc?.flight?.status;
    return status === 'Removed' || status === 'Deceased';
}

function displayFirst(doc) {
    const first = typeof doc?.name?.first === 'string' ? doc.name.first.trim() : '';
    const nickname = typeof doc?.name?.nickname === 'string' ? doc.name.nickname.trim() : '';
    if (nickname && nickname.toLowerCase() !== first.toLowerCase()) {
        return `${first} (${nickname})`;
    }
    return first;
}

function seatValue(doc) {
    const seat = doc?.flight?.seat;
    if (seat === null || seat === undefined) {
        return '';
    }
    return typeof seat === 'string' ? seat : String(seat);
}

function guardianNotes(doc) {
    const experience = doc?.medical?.experience;
    if (typeof experience !== 'string') {
        return '';
    }
    const trimmed = experience.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'false') {
        return '';
    }
    return trimmed;
}

function guardianPhone(doc) {
    const phone = doc?.address?.phone_mbl;
    return typeof phone === 'string' ? phone : '';
}

function busDisplay(bus) {
    const label = busLabel(bus);
    return label || bus;
}

function rosterColumns(stops) {
    const columns = [...BASE_ROSTER_COLUMNS];
    for (let index = 0; index < stops.length; index += 1) {
        columns.push({
            id: `stop_${index + 1}`,
            label: stops[index],
            type: 'string'
        });
    }
    columns.push({ id: 'warning', label: 'Warning', type: 'string' });
    return columns;
}

function emptyRosterCells(columns) {
    const row = {};
    for (const column of columns) {
        if (column.id !== 'kind') {
            row[column.id] = '';
        }
    }
    return row;
}

function companyStops(flight, bus) {
    const stopsRoot = flight?.stops;
    if (!stopsRoot || typeof stopsRoot !== 'object') {
        return [];
    }
    if (bus.startsWith('Alpha')) {
        return Array.isArray(stopsRoot.alpha) ? [...stopsRoot.alpha] : [];
    }
    if (bus.startsWith('Bravo')) {
        return Array.isArray(stopsRoot.bravo) ? [...stopsRoot.bravo] : [];
    }
    return [];
}

function buildMeta(flight, bus, busCaptain) {
    const { busLabel: label, company, color } = busParts(bus);
    return {
        flightDate: flight?.flight_date || '',
        flightName: flight?.name || '',
        bus,
        busLabel: label,
        company,
        color,
        stops: companyStops(flight, bus),
        busDriver: '',
        busCaptain,
        returnTime: ''
    };
}

function collectPeople(flight, rows) {
    const veterans = new Map();
    const guardians = new Map();
    const veteransByBus = new Map();
    const guardiansByBus = new Map();
    const seen = new Set();

    for (const bus of BUS_ORDER) {
        veteransByBus.set(bus, []);
        guardiansByBus.set(bus, []);
    }

    for (const entry of rows) {
        const doc = entry?.doc;
        if (!doc) {
            continue;
        }
        if (doc.type !== 'Veteran' && doc.type !== 'Guardian') {
            continue;
        }
        if (doc.flight?.id !== flight.name) {
            continue;
        }
        if (isExcluded(doc)) {
            continue;
        }
        if (!doc._id || seen.has(doc._id)) {
            continue;
        }
        seen.add(doc._id);

        const bus = personBus(doc);
        if (doc.type === 'Veteran') {
            veterans.set(doc._id, { doc, bus });
            if (isColoredBus(bus)) {
                veteransByBus.get(bus).push({ doc, bus });
            }
        } else {
            guardians.set(doc._id, { doc, bus });
            if (isColoredBus(bus)) {
                guardiansByBus.get(bus).push({ doc, bus });
            }
        }
    }

    return { veterans, guardians, veteransByBus, guardiansByBus };
}

function busCaptainNames(guardiansOnBus) {
    const captains = guardiansOnBus
        .filter((item) => item.doc?.crew?.crew_position === 'Bus Captain')
        .sort((left, right) => comparePeople(
            left.doc?.name?.last,
            left.doc?.name?.first,
            right.doc?.name?.last,
            right.doc?.name?.first
        ));
    return captains
        .map((item) => `${displayFirst(item.doc)} ${item.doc?.name?.last || ''}`.trim())
        .join(', ');
}

function crewSortPosition(position) {
    const index = VALID_CREW_POSITIONS.indexOf(position);
    if (index > 0) {
        return [index, ''];
    }
    return [VALID_CREW_POSITIONS.length + 1, position];
}

function buildCrewRows(guardiansOnBus) {
    const crew = guardiansOnBus
        .map((item) => item.doc)
        .filter((doc) => {
            const position = doc?.crew?.crew_position || '';
            return position !== '' && position !== 'Bus Captain';
        })
        .sort((left, right) => {
            const leftKey = crewSortPosition(left.crew?.crew_position || '');
            const rightKey = crewSortPosition(right.crew?.crew_position || '');
            if (leftKey[0] !== rightKey[0]) {
                return leftKey[0] - rightKey[0];
            }
            return String(leftKey[1]).localeCompare(String(rightKey[1]));
        });
    return crew.map((doc) => ({
        position: doc.crew?.crew_position || '',
        last: doc.name?.last || '',
        first: displayFirst(doc)
    }));
}

function mismatchWarning(veteran, guardian) {
    const vetBus = busDisplay(personBus(veteran));
    const guardBus = busDisplay(personBus(guardian));
    const vetLast = veteran?.name?.last || '';
    const guardLast = guardian?.name?.last || '';
    return `${vetLast} is on ${vetBus} but paired guardian ${guardLast} is on ${guardBus}.`;
}

function pairUsesGuardian(guardianId, guardians) {
    return guardians.has(guardianId) ? guardians.get(guardianId).doc : null;
}

/**
 * Pure builder: flight document + flight_pairings rows → report body.
 * @param {object} flight
 * @param {object[]} rows
 * @returns {object}
 */
export function buildFlightPacket(flight, rows) {
    const warnings = [];
    const warningSet = new Set();
    const sections = [];
    const { veterans, guardians, veteransByBus, guardiansByBus } = collectPeople(flight, rows);

    for (const bus of BUS_ORDER) {
        const veteransOnBus = veteransByBus.get(bus) || [];
        const guardiansOnBus = guardiansByBus.get(bus) || [];
        if (veteransOnBus.length === 0 && guardiansOnBus.length === 0) {
            continue;
        }

        const meta = buildMeta(flight, bus, busCaptainNames(guardiansOnBus));
        const stopLabels = meta.stops;
        const columns = rosterColumns(stopLabels);

        const pairedGuardianIds = new Set();
        const rosterRows = [];

        const sortedVeterans = [...veteransOnBus].sort((left, right) => comparePeople(
            left.doc?.name?.last,
            left.doc?.name?.first,
            right.doc?.name?.last,
            right.doc?.name?.first
        ));

        for (const { doc: veteran } of sortedVeterans) {
            const row = emptyRosterCells(columns);
            row.kind = 'pair';
            row.conflict = conflictCode(veteran.vet_type);
            row.branch = branchCode(veteran.service?.branch);
            row.seat = seatValue(veteran);
            row.medLevel = medLevelLabel(veteran.medical?.level);
            row.veteranLast = veteran.name?.last || '';
            row.veteranFirst = displayFirst(veteran);

            const guardianId = veteran.guardian?.id || '';
            const guardian = guardianId ? pairUsesGuardian(guardianId, guardians) : null;

            if (guardian) {
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: personBus(veteran) }));
                pair.addPerson(new FlightDetailPerson({ type: 'Guardian', bus: personBus(guardian) }));
                const mismatch = pair.checkBusMismatch();

                if (mismatch) {
                    const warning = mismatchWarning(veteran, guardian);
                    row.warning = warning;
                    if (!warningSet.has(warning)) {
                        warningSet.add(warning);
                        warnings.push(warning);
                    }
                } else if (personBus(guardian) === bus) {
                    row.guardianLast = guardian.name?.last || '';
                    row.guardianFirst = displayFirst(guardian);
                    pairedGuardianIds.add(guardian._id);
                }
            }

            rosterRows.push(row);
        }

        const unpairedGuardians = guardiansOnBus
            .filter((item) => !pairedGuardianIds.has(item.doc._id))
            .sort((left, right) => comparePeople(
                left.doc?.name?.last,
                left.doc?.name?.first,
                right.doc?.name?.last,
                right.doc?.name?.first
            ));

        for (const { doc: guardian } of unpairedGuardians) {
            const row = emptyRosterCells(columns);
            row.kind = 'unpaired';
            row.seat = seatValue(guardian);
            row.guardianLast = guardian.name?.last || '';
            row.guardianFirst = displayFirst(guardian);

            for (const item of veterans.values()) {
                const veteran = item.doc;
                const guardianId = veteran.guardian?.id || '';
                if (guardianId !== guardian._id) {
                    continue;
                }
                const pair = new FlightDetailPair();
                pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: personBus(veteran) }));
                pair.addPerson(new FlightDetailPerson({ type: 'Guardian', bus: personBus(guardian) }));
                if (pair.checkBusMismatch()) {
                    const warning = mismatchWarning(veteran, guardian);
                    row.warning = warning;
                    if (!warningSet.has(warning)) {
                        warningSet.add(warning);
                        warnings.push(warning);
                    }
                }
            }

            rosterRows.push(row);
        }

        sections.push({
            id: `roster:${bus}`,
            title: 'Roster',
            group: bus,
            meta,
            columns,
            rows: rosterRows
        });

        const cellRows = [...guardiansOnBus]
            .sort((left, right) => comparePeople(
                left.doc?.name?.last,
                left.doc?.name?.first,
                right.doc?.name?.last,
                right.doc?.name?.first
            ))
            .map(({ doc }) => ({
                seat: seatValue(doc),
                last: doc.name?.last || '',
                first: displayFirst(doc),
                cellPhone: guardianPhone(doc),
                notes: guardianNotes(doc)
            }));

        sections.push({
            id: `cell:${bus}`,
            title: 'Cell list',
            group: bus,
            meta,
            columns: CELL_COLUMNS.map((column) => ({ ...column })),
            rows: cellRows
        });

        const crewRows = buildCrewRows(guardiansOnBus);
        if (crewRows.length > 0) {
            sections.push({
                id: `crew:${bus}`,
                title: 'Crew',
                group: bus,
                meta,
                columns: CREW_COLUMNS.map((column) => ({ ...column })),
                rows: crewRows
            });
        }
    }

    return {
        report: { id: 'flight-packet', title: 'Flight packet' },
        params: { flightId: flight._id },
        warnings,
        sections
    };
}