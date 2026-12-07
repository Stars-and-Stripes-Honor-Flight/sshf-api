# Home page dashboard: implementation plan

Covers [#171](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/171).
The UI that renders these numbers is
[sshf-ui #307](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/307).
That dashboard ships first. sshf-ui #323 does not block it.

**Status:** revised and locked. The first strawman rolled conflicts into
four tiers, counted waiting guardians, and used a bus / medical-level /
apparel checklist. Those three choices are withdrawn. The oldest
application date is also withdrawn. Waitlist counts by stored veteran
type are the priority, and they are read from the existing
`waitlist_veterans` view. This document is the plan the tests pin. The
tests-first commit adds tests only.

## Summary

| Piece | Rule |
|---|---|
| Endpoint | `GET /dashboard`, `records:read`, JSON only |
| Waitlist | One count per stored `vet_type`, across every waitlist status. No guardian total |
| Missing `vet_type` | The WWII bucket. That is the #179 rule `doc.vet_type \|\| 'WWII'` |
| Waitlist read | Existing `waitlist_veterans` with `include_docs=true`. No new view |
| Flights | Every flight `isFlightCompleted` rejects, including a past flight not yet completed |
| People | Veterans; guardians whose `crew.crew_position` is empty; crew whose `crew.crew_position` is a non-empty string |
| Seats | `capacity` minus that headcount. `nofly` people are included, matching the flight-page seat bar |
| Cache | In-process, 60 seconds, one payload for every `records:read` caller. Auth runs first |
| Version | Unreleased `2.1.0`. No bump |
| PII | Aggregates, flight ids, flight names, and flight dates. No person fields |

Out of scope: trend charts, role-limited widgets, reports, a guardian
waitlist count, the oldest application date, the withdrawn readiness
checklist, and a new design-doc view.

---

## 1. How the pieces work today

### 1.1 Route, permission, OpenAPI

Protected routes in [index.js](../index.js) are `authenticate`, then
`requireRoutePermission`, then `dbSession` when the handler calls
CouchDB. `records:read` already gates `GET /waitlist`, `GET /flights`,
and `GET /flights/:id/detail`. READ, WRITE, and FULL hold it. MEDICAL
and REVIEW do not. On Cloud Run a missing permission is `403` with
`requiredPermission`. No bearer token is `401` from `authenticate`
before any later middleware. There is no `/dashboard` route.

OpenAPI is the `@swagger` blocks in `routes/*.js` plus YAML in
`schemas/`, assembled by [swagger/swagger.js](../swagger/swagger.js).
[test/swagger-specs.test.js](../test/swagger-specs.test.js) pins
`info.version` at `2.1.0`. That version is on `main` and is not
released. This feature stays in `2.1.0`. No bump.

### 1.2 Design documents

`_design/basic` source is `couchdb/design/basic/views/<name>/map.js`.
An optional `reduce.js` is stored as the view's `reduce` string. A file
whose contents are `_count` becomes the CouchDB built-in
([scripts/design/build.mjs](../scripts/design/build.mjs)). No view has a
`reduce.js` today. `_design/hf-app-review` is not used.

[test/design-doc-guard.test.js](../test/design-doc-guard.test.js) requires
every view under `couchdb/design/basic` to be referenced from production
code, and the referenced set to equal `REQUIRED_VIEWS`. This feature
does not add or change a view, so that list stays as it is.
`npm run deploy-design` is not part of this change.

### 1.3 Waitlist membership and #179

`GET /waitlist?type=veterans` reads `waitlist_veterans`. That view's
membership is `type == "Veteran"`, `flight.id == "None"`, and
`flight.status` one of `Active`, `Future-Fall`, `Future-Spring`,
`Future-PostRestriction`
([couchdb/design/basic/views/waitlist_veterans/map.js](../couchdb/design/basic/views/waitlist_veterans/map.js)).
`Flown`, `Removed`, `Deceased`, and anyone already on a flight are not
on the page. `waitlist_veterans_active` is Active only. The page does
not use it.

"All waitlist statuses" means those four statuses. It does not mean
`Flown`, `Removed`, or `Deceased`.

The same map orders rows with:

```js
(conflictOrder[(doc.vet_type || 'WWII')] || 4) + "-" + doc.app_date
```

`doc.vet_type || 'WWII'` is the #179 rule for a missing, `null`, or
blank type: those veterans sort in the WWII tier. They do not have a
separate label. A stored string that is not in `conflictOrder`,
including `Modern`, sorts in tier 4 with Cold War, Gulf War,
Afghanistan, Iraq, and Other.

That key cannot produce one count per stored type. Tier 4 is a single
number for Cold War, Gulf War, Afghanistan, Iraq, Other, and any
unrecognized string. The emitted value is `doc.flight.group`, which is
not the type. No other view in `_design/basic` emits the stored
`vet_type` for this membership:

| View | Why it does not answer the count |
|---|---|
| `waitlist_veterans_active` | Same tier key, and Active only |
| `flight_assignment` | Pastes the type onto the end of a group label, and emits every veteran, including people who are not on the waitlist |
| `all_by_status_and_name` | No `vet_type`. Includes guardians and people already on a flight |
| `unpaired_veterans_by_last_name` | No `vet_type`. The filter is an empty guardian id, not waitlist membership |
| `waitlist_guardians` | Guardians only. The dashboard does not count them |

There is no Mango index in this repository. Adding one would be a new
design-doc change.

The handler therefore reads the existing `waitlist_veterans` view with
`include_docs=true` and counts `doc.vet_type || "WWII"` in process.
That is the same view and the same documents
`GET /waitlist?type=veterans` already loads
([models/waitlist_request.js](../models/waitlist_request.js) sets
`include_docs`), without that route's page `limit`. The view index
already restricts the rows to waitlist veterans. The dashboard does
not scan the database.

An example veteran document in the previous-app notes is about 6 KB.
A waitlist of a few thousand documents is a few tens of megabytes,
read once per cache window on each warm instance (dev max 2,
production max 5). The flight half of this endpoint already loads
`flight_pairings` with `include_docs=true`. A new `waitlist_counts`
reduce would return a smaller body. It is not required for this cache,
and this change does not add it.

`waitlist_guardians` stays the guardian page. The dashboard does not
read it and does not return a guardian waitlist count.

### 1.4 Flights, crew, mail, training, seats

`isFlightCompleted` in [utils/flight_guard.js](../utils/flight_guard.js)
is true only for boolean `true` and the string `"true"`. The string
`"false"` stays open. `listFlights` uses a truthy check, so `"false"`
looks completed there. The dashboard uses `isFlightCompleted`.

The seat bar on the flight page is not an API field. sshf-ui
`src/app/(main)/flights/details/page.js` sums `pair.people.length` from
`GET /flights/:id/detail` and subtracts that from `flight.capacity`.
Those pairs include `nofly` people. The Assignments card does the
opposite: `FlightAssignment.calculateCounts` skips `nofly`. The
dashboard follows the seat bar. `nofly` people count as assigned and
they consume a seat.

`flight_pairings` emits one guardian row per veteran pairing. The seat
bar dedupes that guardian. The dashboard counts a person once.

Crew is the guardian field `crew.crew_position`
([models/guardian.js](../models/guardian.js)). `VALID_CREW_POSITIONS`
includes `""`, `Bus Captain`, `Tour Lead`, `Medical Team`, `PR`,
`Fly Ahead`, and `Photographer`. `normalizeGuardianCrew` turns a
missing crew object or a non-string position into `""`. An empty
string is not a role, so that guardian stays a guardian. Any other
string is a role, including a legacy value such as `Medical Lead` that
`validate()` would reject on a new write. The dashboard does not trim
the string. A guardian is never in both buckets. Veterans have no crew
field.

Confirmed, seated, mail received, and training complete are read from
the person document on each `flight_pairings` row (`row.doc`). The
handler loads that view with `include_docs=true`, the same parameter
`GET /flights/:id/detail` uses. The view value is not the source.

The view still emits its own flags
([couchdb/design/basic/views/flight_pairings/map.js](../couchdb/design/basic/views/flight_pairings/map.js)).
`value.confirmed` is `""` when `flight.confirmed_date` is truthy and
`"unconfirmed"` otherwise. `value.seat` is `(flt.seat || "")`. Guardian
rows also copy `flight.training_complete` onto `value.training_complete`.
Mail received is not emitted. The dashboard ignores `value.confirmed`,
`value.seat`, and `value.training_complete`. An empty `value.confirmed`
is not confirmation. That flight-detail rule stays on the detail route.

Confirmed, for a veteran, a guardian, and a crew member, is
`typeof doc.flight.confirmed_date === "string" && doc.flight.confirmed_date.length > 0`.
A missing property, `null`, `""`, a boolean, or a number does not
count. A string of spaces does count. The value is not trimmed.

Seated is that same test on `doc.flight.seat`.

Mail received is veterans only: `doc.mail_call.received === true`.
The string `"true"`, `"TRUE"`, `false`, `1`, `""`, `null`, and a
missing `mail_call` do not count. The legacy writer stores a boolean.
The form posts `"true"`, and the mapping assigns
`(f.mc_received === "true")`, then checks
`doc.mail_call.received === true`
([docs/Previous_App/Veteran_Data_Update_Create_Mapping.js](../docs/Previous_App/Veteran_Data_Update_Create_Mapping.js)).
The sample veteran document stores `true`. A new `mail_call` starts as
`""`. `schemas/Veteran.yaml` types the field as a string and calls it a
date. The writer and the sample store a boolean, so the dashboard
follows that stored value. The string `"true"` does not count. Flight
detail's `parseBoolean` accepts that string. The dashboard does not
use it.

Training complete is guardians and crew only:
`doc.flight.training_complete === true`. The same exclusions apply,
including the string `"true"`. The guardian writer assigns
`(f.flight_training_complete === "true")` and checks `=== true`. The
sample guardian document and `schemas/Guardian.yaml` store a boolean.
A crew member's flag counts under crew. A veteran's
`training_complete` is ignored. A guardian's `mail_call.received` is
ignored.

`Removed` and `Deceased` people whose `flight.id` is still the flight
name are in `flight_pairings`. The flight page shows them. The
dashboard counts them.

### 1.5 Cache

The service is Cloud Run, with a per-instance memory limit (dev max 2,
production max 5). There is no shared cache. A module-level entry with
a 60-second TTL is the cache. The key is one constant. `401` and `403`
are produced by middleware before `getDashboard`, so they do not read
or write it. `500` and `503` are not stored. `generated_at` is the time
that body was built.

---

## 2. Response

`GET /dashboard` is `authenticate`, `requirePermission('records:read')`,
`dbSession`, `getDashboard`.

```json
{
  "generated_at": "2026-12-04T15:18:00.000Z",
  "waitlist": {
    "veterans": {
      "WWII": 0,
      "Korea": 0,
      "Vietnam": 0,
      "Cold War": 0,
      "Gulf War": 0,
      "Afghanistan": 0,
      "Iraq": 0,
      "Other": 0
    }
  },
  "flights": [
    {
      "id": "flight-1",
      "name": "SSHF-Test-2026",
      "flight_date": "2026-11-07",
      "capacity": 40,
      "available_seats": 40,
      "veterans": {
        "assigned": 0,
        "confirmed": 0,
        "seated": 0,
        "mail_received": 0
      },
      "guardians": {
        "assigned": 0,
        "confirmed": 0,
        "seated": 0,
        "training_complete": 0
      },
      "crew": {
        "assigned": 0,
        "confirmed": 0,
        "seated": 0,
        "training_complete": 0
      }
    }
  ]
}
```

`waitlist` has one key, `veterans`. That object always has the eight
`VET_TYPES` keys. A stored type outside that list, such as `Modern`, is
an extra key. There is no `waitlist.guardians` and no application date.
`available_seats` is `capacity - (veterans.assigned + guardians.assigned + crew.assigned)`
and is not clamped. `generated_at` is `new Date(now).toISOString()`.

Empty data is `200` with the eight zeros and `"flights": []`.

### 2.1 Reads

The handler reads `process.env.DB_URL` and `DB_NAME` on each request.

1. `waitlist_veterans` with `include_docs=true`. No `limit`, no `skip`,
   and no `group`. `foldWaitlistCounts` counts a row only when
   `doc.type == "Veteran"`, `doc.flight.id == "None"`, and
   `doc.flight.status` is one of the four waitlist statuses. The bucket
   is `doc.vet_type || "WWII"`. The view key is not read. A row with no
   `doc` is skipped.
2. `flights` the same way as `GET /flights`: `limit=500`,
   `include_docs=true`, `descending=true`. Keep documents
   `isFlightCompleted` rejects. Sort the kept flights by `flight_date`
   ascending.
3. For each kept flight, `flight_pairings` through `readExactView`
   (`utils/exact_view.js`), the detail route's exact range:
   `startkey=[name]`, `endkey=[name, {}]`, `include_docs=true`, and
   `limit=VIEW_PAGE_SIZE`, paging until the flight is exhausted. Do not
   use `endkey=[name + "\\ufff0"]`: it also selects every later flight
   whose name starts with `name`.

No `waitlist_counts`, `waitlist_veterans_active`, `waitlist_guardians`,
`flight_assignment`, `flight_status_counts`, `_find`, or
`hf-app-review` read. `flight_assignment` skips `nofly` and does not
match waitlist membership, so it is the wrong population for both the
seat total and the type counts.

The pure functions live in `models/dashboard.js` and do not fetch:

| Export | Role |
|---|---|
| `foldWaitlistCounts(rows)` | `waitlist_veterans` rows, with docs, to the veterans object |
| `summarizeFlight(flight, rows)` | One flight doc plus `flight_pairings` rows. Confirmed, seated, mail, and training come from `row.doc` |
| `DASHBOARD_CACHE_TTL_MS` | `60000` |
| `clearDashboardCache()` | Drops the module cache. Tests call it |

`getDashboard` uses `req.dashboardNow()` when that property is a
function, otherwise `Date.now`. A cached body is reused while
`now - builtAt < 60000`. At 60000 milliseconds it is rebuilt.

---

## 3. Files the implementation commit touches

| File | Change |
|---|---|
| `models/dashboard.js` | The exports in Section 2.1 |
| `routes/dashboard.js` | `getDashboard` and its `@swagger` block |
| `schemas/Dashboard.yaml` | The Section 2 object |
| `index.js` | One registration |
| `utils/permissions.js` | `GET /dashboard` → `records:read` |

No new view, no `deploy-design`, no change to
`test/design-doc-guard.test.js`, no version bump, no new environment
variable, no change to the flight-detail or flight-assignment handlers,
no change to `_design/hf-app-review`.

---

## 4. Tests

This phase adds the tests and does not add the modules. Each new test
fails because `models/dashboard.js`, `routes/dashboard.js`, the mounted
route, or the OpenAPI path is absent. Existing tests stay green. The
count only goes up.

`test/dashboard.test.js` calls the model exports and `getDashboard`
with `global.fetch` stubbed. `test/route_permissions.test.js` and
`test/swagger-specs.test.js` gain the cases below. `info.version`
stays `2.1.0`. There is no view-file test. The count rules are pinned
on the documents `waitlist_veterans` already returns. Confirmed,
seated, mail, and training are pinned on `row.doc`. The fixture's
view value says the opposite, so a count that reads `value.confirmed`,
`value.seat`, or `value.training_complete` fails.

Manual check before merge, against the dev database: each veteran
type total matches a count of `waitlist_veterans` documents with that
stored type, with blank types added to WWII. One open flight's
assigned total matches the seat bar's person count, including `nofly`.
Confirmed, seated, mail, and training have no single current widget
that uses this veteran / guardian / crew split.

---

## 5. Locked choices

1. **Per stored type.** Do not roll Cold War, Gulf War, Afghanistan,
   Iraq, and Other into one bucket. `Modern` is its own key. The tier
   number in the `waitlist_veterans` key is not the bucket.
2. **Missing or blank type.** Count it as WWII. #179 already does that
   with `doc.vet_type || 'WWII'`. There is no separate missing label.
3. **Waitlist statuses.** Sum `Active`, `Future-Fall`, `Future-Spring`,
   and `Future-PostRestriction`. Do not count only `Active`.
4. **No guardian waitlist count.** Do not read `waitlist_guardians`.
5. **Existing view.** Read `waitlist_veterans` with `include_docs=true`
   and no page limit. Do not add `waitlist_counts`.
6. **Upcoming.** `isFlightCompleted` is false, past open flights
   included, `flight_date` ascending.
7. **Three categories.** `crew.crew_position` empty (or missing) is a
   guardian. Any other string is crew.
8. **Seats and `nofly`.** Include `nofly` in the assigned counts.
   `available_seats` subtracts that headcount. Confirmed, seated, mail
   received, and training complete use the same people, read from
   `row.doc`. Confirmed and seated are a string of non-zero length on
   `flight.confirmed_date` and `flight.seat`. Spaces count. The string
   is not trimmed. Mail received and training complete are boolean
   `true` only. The string `"true"` does not count.
9. **Removed and Deceased.** Include them when the pairing view does.
10. **Shape, cache, auth, PII, version.** Fixed object in Section 2.
    60-second per-instance cache. `records:read`. `401` and `403`
    before the handler. No person names or ids. No application date.
    `2.1.0` unchanged.
