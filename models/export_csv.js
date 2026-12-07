/**
 * CSV export formatters (issue #166). Output preserves parity with the former
 * CouchDB list functions for ordinary text while escaping embedded double
 * quotes (RFC 4180) and neutralizing spreadsheet formula prefixes (=, +, -, @)
 * with a leading single quote.
 */

const FORMULA_PREFIX_RE = /^[=+\-@]/;

function sanitizeCsvText(text) {
    const trimmed = text.trim();
    const neutralized = FORMULA_PREFIX_RE.test(trimmed) ? `'${trimmed}` : trimmed;
    return neutralized.replace(/"/g, '""');
}

function formatBus(bus) {
    return String(bus).replace('Alpha', 'Alpha ').replace('Bravo', 'Bravo ');
}

function splitPairName(pairName) {
    let pairFirstName = '';
    let pairLastName = '';
    if (pairName.length > 1) {
        pairFirstName = pairName.slice(0, 1);
        pairLastName = pairName.slice(1).join(' ');
    } else if (pairName.length === 1) {
        pairLastName = pairName.slice(0, 1);
    }
    return { pairFirstName, pairLastName };
}

/**
 * Stored documents can hold non-string values that the model never wrote, so
 * callers skip a row when this returns null rather than failing the export.
 */
function splitStoredName(name) {
    if (name === undefined || name === null) {
        return [];
    }
    if (typeof name !== 'string') {
        return null;
    }
    return name.split(' ');
}

function pairNameForRow(r) {
    if (r.type === 'Veteran') {
        return splitStoredName(r.guardian ? r.guardian.name : undefined);
    }
    if (r.type === 'Guardian' && r.veteran && r.veteran.pairings) {
        const pairings = r.veteran.pairings;
        if (!Array.isArray(pairings)) {
            return null;
        }
        if (pairings.length === 0) {
            return [];
        }
        const pairing = pairings[0];
        if (!pairing || typeof pairing !== 'object') {
            return null;
        }
        return typeof pairing.name === 'string' ? pairing.name.split(' ') : null;
    }
    return [];
}

function serviceActivityForRow(r) {
    if (!r.service || !r.service.activity) {
        return '';
    }
    if (typeof r.service.activity !== 'string') {
        return null;
    }
    return r.service.activity.replace(/"/g, "''");
}

function appendCsvRow(result, parts) {
    for (const key in result) {
        const value = result[key];
        if (value) {
            if (value.length > 0) {
                parts.push('"', sanitizeCsvText(value.toString()), '"');
            } else if (!Number.isNaN(value)) {
                parts.push(value.toString().trim());
            }
        }
        parts.push(',');
    }
    parts.push('\n');
}

function appendCsvHeader(result, parts) {
    for (const key in result) {
        parts.push('"', sanitizeCsvText(key), '",');
    }
    parts.push('\n');
}

function resultsToCsv(resultRows) {
    if (resultRows.length === 0) {
        return '';
    }
    const parts = [];
    appendCsvHeader(resultRows[0], parts);
    for (const result of resultRows) {
        appendCsvRow(result, parts);
    }
    return parts.join('');
}

function ensureNested(doc, path, emptyValue) {
    let current = doc;
    for (let index = 0; index < path.length; index += 1) {
        const key = path[index];
        if (current[key] === undefined || current[key] === null) {
            current[key] = index === path.length - 1 ? emptyValue : {};
        }
        current = current[key];
    }
}

export function formatFlightCsv(rows) {
  const grdTrainStatus = {};
  let conflict = '';
  let medNotesExp = '';
  let serviceActivity = '';
  const resultRows = [];

  for (const row of rows) {
    const r = row.doc;
    const pairName = pairNameForRow(r);
    let pairFirstName = '';
    let pairLastName = '';
    let training = '';
    let paid = '';
    let exempt = '';

    if (r.type === 'Veteran') {
      conflict = (r.vet_type || 'WWII');
      medNotesExp = (r.medical.review || '');
    } else if (r.type === 'Guardian') {
      if (r.flight.paid) {
        paid = 'Y';
      } else {
        paid = 'N';
      }
      if (r.flight.exempt) {
        exempt = 'Y';
      } else {
        exempt = 'N';
      }
      medNotesExp = (r.medical.experience || '');
    }

    if (r.flight.training) {
      if (r.flight.training_complete) {
        training = '* ';
      }
      training += r.flight.training;
      grdTrainStatus[r._id] = training;
    } else if (r.guardian && r.guardian.id && Object.prototype.hasOwnProperty.call(grdTrainStatus, r.guardian.id)) {
      training = grdTrainStatus[r.guardian.id];
    }

    serviceActivity = serviceActivityForRow(r);
    if (pairName === null || serviceActivity === null) {
      continue;
    }

    ({ pairFirstName, pairLastName } = splitPairName(pairName));

    ensureNested(r, ['apparel'], {});
    ensureNested(r, ['homecoming'], {});
    ensureNested(r, ['call'], {});
    ensureNested(r, ['alt_contact'], {});
    ensureNested(r, ['alt_contact', 'address'], {});

    resultRows.push({
        flight_id:                     r.flight.id,
        type:                          r.type,
        app_date:                      r.app_date,
        conflict,
        first_name:                    r.name.first,
        middle_name:                   r.name.middle,
        last_name:                     r.name.last,
        nick_name:                     r.name.nickname,
        addr_street:                   r.address.street,
        addr_city:                     r.address.city,
        addr_county:                   r.address.county,
        addr_state:                    r.address.state,
        addr_zip:                      r.address.zip,
        addr_phone_day:                r.address.phone_day,
        addr_phone_eve:                r.address.phone_eve,
        addr_phone_mbl:                r.address.phone_mbl,
        addr_email:                    r.address.email,
        birth_date:                    r.birth_date,
        gender:                        r.gender,
        shirt_size:                    r.shirt.size,
        call_assigned_to:              (r.call.assigned_to || ''),
        how_heard_about:               (r.call.how_heard_about || ''),
        call_fm_number:                (r.call.fm_number || ''),
        call_mail_sent:                (r.call.mail_sent || false),
        call_email_sent:               (r.call.email_sent || false),
        flight_status:                 r.flight.status,
        flight_status_note:            r.flight.status_note,
        flight_confirmed_date:         r.flight.confirmed_date,
        flight_confirmed_by:           r.flight.confirmed_by,
        flight_training:               training,
        flight_training_notes:         r.flight.training_notes,
        flight_paid:                   paid,
        flight_exempt:                 exempt,
        flight_seat:                   r.flight.seat,
        flight_nofly:                  (r.flight.nofly || false),
        flight_group:                  (r.flight.group || ''),
        flight_waiver:                 (r.flight.waiver || ''),
        flight_books_ordered:          (r.flight.booksOrdered || ''),
        media_ok:                      (r.media_ok || ''),
        media_interview_ok:            (r.media_interview_ok || ''),
        medical_form:                  (r.medical.form || ''),
        medical_level:                 (r.medical.level || ''),
        medical_alt_level:             (r.medical.alt_level || ''),
        medical_food_restriction:      (r.medical.food_restriction || 'None'),
        medical_exam_required:         (r.medical.examRequired || ''),
        medical_notes_exp:             medNotesExp,
        medical_uses_cane:             (r.medical.usesCane || 0),
        medical_uses_walker:           (r.medical.usesWalker || 0),
        medical_uses_wheelchair:       (r.medical.usesWheelchair || 0),
        medical_uses_scooter:          (r.medical.usesScooter || 0),
        medical_is_wheelchair_bound:   (r.medical.isWheelchairBound || 0),
        medical_requires_oxygen:       (r.medical.requiresOxygen || 0),
        service_branch:                ((r.service && r.service.branch) || ''),
        service_rank:                  ((r.service && r.service.rank) || ''),
        service_dates:                 ((r.service && r.service.dates) || ''),
        service_activity:              serviceActivity,
        mail_call_name:                ((r.mail_call && r.mail_call.name) || ''),
        mail_call_phone:               ((r.mail_call && r.mail_call.address.phone) || ''),
        mail_call_email:               ((r.mail_call && r.mail_call.address.email) || ''),
        mail_call_received:            ((r.mail_call && r.mail_call.received) || ''),
        mail_call_adopt:               ((r.mail_call && r.mail_call.adopt) || ''),
        mail_call_notes:               ((r.mail_call && r.mail_call.notes) || ''),
        pair_first_name:               pairFirstName,
        pair_last_name:                pairLastName,
        flight_bus:                    formatBus(r.flight.bus),
        homecoming_destination:        (r.homecoming.destination || ''),
        apparel_item:                  (r.apparel.item || ''),
        apparel_jacket_size:           (r.apparel.jacket_size || ''),
        apparel_shirt_size:            (r.apparel.shirt_size || ''),
        apparel_date:                  (r.apparel.date || ''),
        apparel_delivery:              (r.apparel.delivery || ''),
        apparel_notes:                 (r.apparel.notes || ''),
        apparel_by:                    (r.apparel.by || ''),
        emerg_contact_name:            (r.emerg_contact.name || ''),
        emerg_contact_relation:        (r.emerg_contact.relation || ''),
        emerg_contact_phone_day:       (r.emerg_contact.address.phone || ''),
        emerg_contact_phone_eve:       (r.emerg_contact.address.phone_eve || ''),
        emerg_contact_phone_mbl:       (r.emerg_contact.address.phone_mbl || ''),
        emerg_contact_email:           (r.emerg_contact.address.email || r.alt_contact.address.email || ''),
        alt_contact_name:              (r.alt_contact.name || ''),
        alt_contact_relation:          (r.alt_contact.relation || ''),
        alt_contact_phone_day:         (r.alt_contact.address.phone || ''),
        alt_contact_phone_eve:         (r.alt_contact.address.phone_eve || ''),
        alt_contact_phone_mbl:         (r.alt_contact.address.phone_mbl || ''),
        alt_contact_email:             (r.alt_contact.address.email || ''),
        id:                            r._id,
        rev:                           r._rev,
        created_at:                    r.metadata.created_at,
        updated_at:                    r.metadata.updated_at,
        created_by:                    r.metadata.created_by,
        updated_by:                    r.metadata.updated_by
    });
  }

  return resultsToCsv(resultRows);
}

export function formatCallCenterFollowupCsv(rows) {
  let conflict = '';
  let medNotesExp = '';
  const resultRows = [];

  for (const row of rows) {
    const r = row.doc;
    const pairName = pairNameForRow(r);
    let pairFirstName = '';
    let pairLastName = '';
    let training = '';
    let paid = '';

    if (r.type === 'Veteran') {
      conflict = (r.vet_type || 'WWII');
      medNotesExp = (r.medical.review || '');
    } else if (r.type === 'Guardian') {
      if (r.flight.training) {
        if (r.flight.training_complete) {
          training = '* ';
        }
        training += r.flight.training;
      }
      if (r.flight.paid) {
        paid = 'Y';
      } else {
        paid = 'N';
      }
      medNotesExp = (r.medical.experience || '');
    }

    if (pairName === null) {
      continue;
    }

    ({ pairFirstName, pairLastName } = splitPairName(pairName));

    ensureNested(r, ['homecoming'], {});
    ensureNested(r, ['call'], {});

    resultRows.push({
        flight_id:                     r.flight.id,
        type:                          r.type,
        app_date:                      r.app_date,
        conflict,
        call_assigned_to:              (r.call.assigned_to || ''),
        flight_confirmed_date:         r.flight.confirmed_date,
        flight_confirmed_by:           r.flight.confirmed_by,
        first_name:                    r.name.first,
        middle_name:                   r.name.middle,
        last_name:                     r.name.last,
        nick_name:                     r.name.nickname,
        flight_waiver:                 (r.flight.waiver || ''),
        medical_form:                  (r.medical.form || ''),
        medical_requires_oxygen:       (r.medical.requiresOxygen || 0),
        medical_level:                 (r.medical.level || ''),
        medical_alt_level:             (r.medical.alt_level || ''),
        medical_food_restriction:      (r.medical.food_restriction || 'None'),
        flight_paid:                   paid,
        flight_training:               training,
        mail_call_received:            ((r.mail_call && r.mail_call.received) || ''),
        mail_call_adopt:               ((r.mail_call && r.mail_call.adopt) || ''),
        mail_call_notes:               ((r.mail_call && r.mail_call.notes) || ''),
        pair_first_name:               pairFirstName,
        pair_last_name:                pairLastName,
        flight_bus:                    formatBus(r.flight.bus),
        homecoming_destination:        (r.homecoming.destination || ''),
        call_center_notes:             (r.call.notes || ''),
        apparel_date:                  (r.apparel.date || ''),
        apparel_delivery:              (r.apparel.delivery || ''),
        apparel_notes:                 (r.apparel.notes || '')
    });
  }

  return resultsToCsv(resultRows);
}

export function formatTourLeadCsv(rows) {
  const pairs = [];
  let lastId = '';
  let pairing = {};

  for (const row of rows) {
    const p = row.doc;
    const pid = row.key[1];
    if (pid !== lastId) {
      if (pairing.pid) {
        pairs.push(pairing);
      }
      pairing = { pid };
      lastId = pid;
    }

    if (p.type === 'Guardian') {
      if (pairing.grd) {
        pairing.grd.push(p);
      } else {
        pairing.grd = [p];
      }
    }
    if (p.type === 'Veteran') {
      pairing.vet = p;
    }
  }
  if (pairing.pid) {
    pairs.push(pairing);
  }

  const resultRows = [];
  for (const pair of pairs) {
    const result = {
        flight_id:                     '',
        medical_level:                 '',
        medical_alt_level:             '',
        medical_notes:                 '',
        medical_requires_oxygen:       0,
        conflict:                      '',
        service_branch:                '',
        flight_group:                  '',
        vet_flight_bus:                '',
        first_name:                    '',
        middle_name:                   '',
        last_name:                     '',
        birth_date:                    '',
        gender:                        '',
        shirt_size:                    '',
        vet_seat:                      '',
        grd_seat:                      '',
        pair_shirt_size:               '',
        pair_first_name:               '',
        pair_last_name:                '',
        grd_flight_bus:                '',
        flight_nofly:                  false
    };

    if (pair.vet) {
        result.flight_id = pair.vet.flight.id;
        result.medical_level = (pair.vet.medical.level || '');
        result.medical_alt_level = (pair.vet.medical.alt_level || '');
        result.medical_notes = (pair.vet.medical.review || '');
        result.medical_requires_oxygen = (pair.vet.medical.requiresOxygen || 0);
        result.conflict = (pair.vet.vet_type || 'WWII');
        result.service_branch = ((pair.vet.service && pair.vet.service.branch) || '');
        result.flight_group = (pair.vet.flight.group || '');
        result.vet_flight_bus = formatBus(pair.vet.flight.bus);
        result.first_name = pair.vet.name.first;
        result.middle_name = pair.vet.name.middle;
        result.last_name = pair.vet.name.last;
        result.birth_date = pair.vet.birth_date;
        result.gender = pair.vet.gender;
        result.shirt_size = pair.vet.apparel ? pair.vet.apparel.shirt_size : pair.vet.shirt.size;
        result.vet_seat = pair.vet.flight.seat;
    }

    if (pair.grd) {
        result.grd_seat = pair.grd[0].flight.seat;
        result.pair_shirt_size = pair.grd[0].apparel ? pair.grd[0].apparel.shirt_size : pair.grd[0].shirt.size;
        result.pair_first_name = pair.grd[0].name.first;
        result.pair_last_name = pair.grd[0].name.last;
        result.grd_flight_bus = formatBus(pair.grd[0].flight.bus);
        result.flight_nofly = (pair.grd[0].flight.nofly || false);
    }

    resultRows.push(result);
  }

  return resultsToCsv(resultRows);
}