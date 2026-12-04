# Home page dashboard: implementation plan

Covers [#171](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/171).
The UI that renders these numbers is
[sshf-ui #307](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/307).
That dashboard ships first. sshf-ui #323 does not block it.

**Status:** revised and locked. The first strawman rolled conflicts into
four tiers, counted waiting guardians, and used a bus / medical-level /
apparel checklist. Those three choices are withdrawn. This document is
the plan the tests pin. The tests-first commit adds tests only.

## Summary

| Piece | Rule |
|---|---|
| Endpoint | `GET /dashboard`, `records:read`, JSON only |
| Waitlist | One count per stored `vet_type`, across every waitlist status. No guardian total |
| Missing `vet_type` | The WWII bucket. That is the #179 rule `doc.vet_type \|\| 'WWII'` |
| Oldest date | Earliest calendar `app_date` on `waitlist_veterans`. Date only |
| Flights | Every flight `isFlightCompleted` rejects, including a past flight not yet completed |
| People | Veterans; guardians whose `crew.crew_position` is empty; crew whose `crew.crew_position` is a non-empty string |
| Seats | `capacity` minus that headcount. `nofly` people are included, matching the flight-page seat bar |
| Cache | In-process, 60 seconds, one payload for every `records:read` caller. Auth runs first |
| Version | Unreleased `2.1.0`. No bump |
| PII | Aggregates, flight ids, flight names, and flight dates. No person fields |

Out of scope: trend charts, role-limited widgets, reports, a guardian
waitlist count, and the withdrawn readiness checklist.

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
code, and the referenced set to equal `REQUIRED_VIEWS`. The new view is
added to that list in the implementation commit, when the route names
it. `npm run deploy-design` stays a dry run until a maintainer applies
it. This phase does not deploy.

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
Afghanistan, Iraq, and Other. The dashboard no longer uses that tier
rollup. Each stored string is its own count. Missing, `null`, and `""`
still add to WWII, because that is the #179 handling and it is not a
ninth label.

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

Mail Received is the veteran field `mail_call.received`
([models/veteran.js](../models/veteran.js)). The model default is `""`.
Flight detail copies it through `parseBoolean`: boolean `true` or the
string `"true"` only. That is the dashboard rule.

Training complete is the guardian field `flight.training_complete`
([models/guardian.js](../models/guardian.js)). The model default is
`false`. The same `parseBoolean` rule applies. A crew guardian's flag
counts under crew, not under guardians.

Confirmed on `flight_pairings` is `""` when `flight.confirmed_date` is
set and `"unconfirmed"` otherwise. `FlightDetailPerson` treats `""`,
`"confirmed"`, and boolean `true` as confirmed. The assignment view
uses a different encoding (`"confirmed"` vs `" "`). The dashboard reads
`flight_pairings`, so it uses the detail rule.

Seat is `flight.seat` on the person, emitted as `""` when missing. A
seat counts when the trimmed value is non-empty.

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
    },
    "oldest_application_date": null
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

`waitlist.veterans` always has the eight `VET_TYPES` keys. A stored
type outside that list, such as `Modern`, is an extra key. There is no
`waitlist.guardians`. `oldest_application_date` is `YYYY-MM-DD` or
`null`. `available_seats` is `capacity - (veterans.assigned + guardians.assigned + crew.assigned)`
and is not clamped. `generated_at` is `new Date(now).toISOString()`.

Empty data is `200` with the eight zeros, `oldest_application_date:
null`, and `"flights": []`.

### 2.1 Reads

The handler reads `process.env.DB_URL` and `DB_NAME` on each request.

1. `waitlist_counts?group=true`. Map key is `[bucket, status]`. `bucket`
   is `doc.vet_type || "WWII"`. Membership matches `waitlist_veterans`.
   One emit per document. `reduce.js` is `_count`. The handler adds the
   four waitlist statuses. A status outside those four is ignored.
2. `waitlist_veterans` with no `include_docs`. Each key is the existing
   `tier-date` string. The date is the `YYYY-MM-DD` at the end of the
   key. A key that does not end in a date is ignored. The result is the
   earliest date, which can sit in a later tier than the first row.
3. `flights` the same way as `GET /flights`: `limit=500`,
   `include_docs=true`, `descending=true`. Keep documents
   `isFlightCompleted` rejects. Sort the kept flights by `flight_date`
   ascending.
4. For each kept flight, `flight_pairings` with the detail route's
   range: `startkey=[name]`, `endkey=[name + "\\ufff0"]`,
   `include_docs=true`.

No `waitlist_guardians`, `flight_assignment`, `flight_status_counts`,
`_find`, or `hf-app-review` read. `flight_assignment` skips `nofly`, so
it is the wrong population for this seat total.

The pure functions live in `models/dashboard.js` and do not fetch:

| Export | Role |
|---|---|
| `foldWaitlistCounts(rows)` | Grouped `waitlist_counts` rows to the veterans object |
| `oldestApplicationDate(keys)` | View keys to one date or `null` |
| `summarizeFlight(flight, rows)` | One flight doc plus `flight_pairings` rows |
| `DASHBOARD_CACHE_TTL_MS` | `60000` |
| `clearDashboardCache()` | Drops the module cache. Tests call it |

`getDashboard` uses `req.dashboardNow()` when that property is a
function, otherwise `Date.now`. A cached body is reused while
`now - builtAt < 60000`. At 60000 milliseconds it is rebuilt.

---

## 3. Files the implementation commit touches

| File | Change |
|---|---|
| `couchdb/design/basic/views/waitlist_counts/map.js` | New map |
| `couchdb/design/basic/views/waitlist_counts/reduce.js` | `_count` |
| `models/dashboard.js` | The exports in Section 2.1 |
| `routes/dashboard.js` | `getDashboard` and its `@swagger` block |
| `schemas/Dashboard.yaml` | The Section 2 object |
| `index.js` | One registration |
| `utils/permissions.js` | `GET /dashboard` → `records:read` |
| `test/design-doc-guard.test.js` | Add `waitlist_counts` to `REQUIRED_VIEWS` |

No version bump, no new environment variable, no change to the
flight-detail or flight-assignment handlers, no change to
`_design/hf-app-review`.

Deploy stays a maintainer step after implementation: dry-run
`npm run deploy-design`, then `--apply --env dev`, after the route
that queries the view is ready to run. The tests-first commit does not
deploy.

---

## 4. Tests

This phase adds the tests and does not add the modules. Each new test
fails because the view file, `models/dashboard.js`, `routes/dashboard.js`,
the mounted route, or the OpenAPI path is absent. Existing tests stay
green. The count only goes up.

`test/dashboard_views.test.js` loads the map in a `vm`, the same way as
[test/waitlist_veterans_views.test.js](../test/waitlist_veterans_views.test.js).

`test/dashboard.test.js` calls the model exports and `getDashboard`
with `global.fetch` stubbed. `test/route_permissions.test.js` and
`test/swagger-specs.test.js` gain the cases below. `info.version`
stays `2.1.0`.

Manual check before merge, against the dev database: each veteran
type total matches a count of `waitlist_veterans` rows with that
stored type, with blank types added to WWII. One open flight's
assigned total matches the seat bar's person count, including `nofly`.
Confirmed, seated, mail, and training have no single current widget
that uses this veteran / guardian / crew split.

---

## 5. Locked choices

1. **Per stored type.** Do not roll Cold War, Gulf War, Afghanistan,
   Iraq, and Other into one bucket. `Modern` is its own key.
2. **Missing or blank type.** Count it as WWII. #179 already does that
   with `doc.vet_type || 'WWII'`. There is no separate missing label.
3. **Waitlist statuses.** Sum `Active`, `Future-Fall`, `Future-Spring`,
   and `Future-PostRestriction`. Do not count only `Active`.
4. **No guardian waitlist count.** Do not read `waitlist_guardians`.
5. **Oldest date.** Earliest calendar date on `waitlist_veterans`, not
   the first row. The value is the date string or `null`.
6. **Upcoming.** `isFlightCompleted` is false, past open flights
   included, `flight_date` ascending.
7. **Three categories.** `crew.crew_position` empty (or missing) is a
   guardian. Any other string is crew.
8. **Seats and `nofly`.** Include `nofly` in the assigned counts.
   `available_seats` subtracts that headcount. Confirmed, seated, mail
   received, and training complete use the same people.
9. **Removed and Deceased.** Include them when the pairing view does.
10. **Shape, cache, auth, PII, version.** Fixed object in Section 2.
    60-second per-instance cache. `records:read`. `401` and `403`
    before the handler. No person names or ids. `2.1.0` unchanged.
