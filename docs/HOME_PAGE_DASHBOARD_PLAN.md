# Home page dashboard: implementation plan

Covers [#171](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/171).
The UI that renders these numbers is
[sshf-ui #307](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/307).

**Status:** strawman. The choices in [Section 7](#7-open-decisions) are open.
This document is the plan. Endpoints, routes, models, tests, design
documents, and OpenAPI are not changed in this PR.

## Summary

| Piece | Strawman |
|---|---|
| Endpoint | `GET /dashboard`, `records:read`, JSON only |
| Waitlist counts | One new `_design/basic` view, `waitlist_counts`, built-in `_count` |
| Oldest application date | Not a reduce. One key read of the existing `waitlist_veterans` view. Date only |
| Upcoming flights | Reuse `isFlightCompleted`, `FlightAssignment.calculateCounts`, and the flight-detail pair builder. No `flight_status_counts` view |
| Readiness | New pure counter over the same `flight_pairings` rows the flight page already loads. No existing function computes this checklist |
| Cache | In-process, about 60 seconds, one payload for every `records:read` caller |
| Version | Ships inside the unreleased `2.1.0`. No version bump |
| PII | Aggregates only. No person names, ids, or contact fields |

Out of scope, as the issue states: trend charts, role-limited widgets, reports.

---

## 1. How the pieces work today

### 1.1 Routes, permission, OpenAPI

Protected routes are registered in [index.js](../index.js) as
`authenticate`, then `requireRoutePermission(method, path)`, then
`dbSession` when the handler calls CouchDB. `requireRoutePermission`
looks up [utils/permissions.js](../utils/permissions.js) `ROUTE_PERMISSIONS`
and calls `requirePermission`. There is no `/dashboard` route.

`records:read` is already the gate for `GET /waitlist`, `GET /flights`,
`GET /flights/:id`, `GET /flights/:id/assignments`, and
`GET /flights/:id/detail`. READ, WRITE, and FULL hold it. MEDICAL and
REVIEW do not ([utils/permissions.js](../utils/permissions.js)
`READ_PERMISSIONS`). On Cloud Run the check fails closed. Off Cloud Run,
with no role groups and no dev override, `requirePermission` skips the
check so local CouchDB testing still works
([utils/auth.js](../utils/auth.js)).

A missing permission is `403` with
`{ "message": "Forbidden: requires permission records:read", "requiredPermission": "records:read" }`.
An account with no permissions is `403`
`{ "message": "Forbidden: Account not permitted" }`.
`401` stays the existing authenticator. Handler errors stay
`{ "error": "<message>" }`. `DatabaseSessionError` is `503`.

OpenAPI is the `@swagger` blocks in `routes/*.js`, assembled by
[swagger/swagger.js](../swagger/swagger.js). Schemas are YAML files in
`schemas/`. [test/swagger-specs.test.js](../test/swagger-specs.test.js)
requires every `ROUTE_PERMISSIONS` entry to have a matching operation and
`x-required-permission`, and it pins `info.version` at `2.1.0`.

`2.1.0` is on `main` and is not released. [package.json](../package.json)
and [swagger/swagger.js](../swagger/swagger.js) are both `2.1.0`. The
newest GitHub release is `v2.0.0`. This feature ships inside `2.1.0`.
No bump. `package.json`, `package-lock.json`, and `swagger/swagger.js`
`info.version` stay as they are. The assertion that pins `2.1.0` stays.

### 1.2 Design documents and `npm run deploy-design`

View source for the logistics database is
`couchdb/design/basic/views/<name>/map.js`. An optional `reduce.js` is
stored as the view's `reduce` string. The builder trims it the way
couchapp does. A file whose contents are `_count` becomes the CouchDB
built-in reducer ([scripts/design/build.mjs](../scripts/design/build.mjs),
[test/design-build.test.js](../test/design-build.test.js)). No view in
the repo has a `reduce.js` today. `_design/basic` has no list functions.

`_design/hf-app-review` is the review-application database
(`new_apps`, `match_by_last_name`, `match_by_phone`). The dashboard does
not read it and does not change it.

[test/design-doc-guard.test.js](../test/design-doc-guard.test.js) requires
the folder to contain exactly the views production code references, and
the referenced set to equal `REQUIRED_VIEWS`. A new view has to be named
from `routes/` (the guard scans `_design/basic/_view/<name>`) and added
to `REQUIRED_VIEWS`. An unreferenced view fails the guard.

Deploy is `npm run deploy-design` ([scripts/design/deploy-basic.mjs](../scripts/design/deploy-basic.mjs)).
The default design is `basic`. The default mode is a dry run against
`DEV_DB_NAME`. Nothing is written without `--apply --env dev` or
`--env prd`. The script never reads `DB_NAME`. `--env prd --apply` asks
for the database name at
`Type the database name to confirm apply to production: `.
A view change rebuilds that view's index
([scripts/design/README.md](../scripts/design/README.md)). Apply the
design document and let the index finish before relying on the new view.
This plan does not deploy anything.

### 1.3 Waitlist order after #179 / PR #180

`GET /waitlist?type=veterans` reads `_design/basic/_view/waitlist_veterans`.
`type=guardians` reads `waitlist_guardians`
([models/waitlist_request.js](../models/waitlist_request.js)).
The route does not read `waitlist_veterans_active`.

Both veteran maps use the same tier expression
([couchdb/design/basic/views/waitlist_veterans/map.js](../couchdb/design/basic/views/waitlist_veterans/map.js)):

```js
(conflictOrder[(doc.vet_type || 'WWII')] || 4) + "-" + doc.app_date
```

`conflictOrder` is WWII `1`, Korea `2`, Vietnam `3`, and Cold War, Gulf
War, Afghanistan, Iraq, and Other `4`. A missing tier falls through
`|| 4`. [test/waitlist_veterans_views.test.js](../test/waitlist_veterans_views.test.js)
locks the behavior.

| Stored `vet_type` | Tier | Dashboard bucket |
|---|---|---|
| `WWII` | 1 | WWII |
| missing, `null`, or `""` (`\|\| 'WWII'`) | 1 | WWII |
| `Korea` | 2 | Korea |
| `Vietnam` | 3 | Vietnam |
| `Cold War`, `Gulf War`, `Afghanistan`, `Iraq`, `Other` | 4 | Other |
| anything else, including `Modern` or `WW2` | 4 | Other |

`Other` on the dashboard is the whole tier, not only the stored value
`Other`. The model list is `VET_TYPES` in
[models/veteran.js](../models/veteran.js). The view does not trim, so a
legacy value with different spelling or surrounding space is tier 4.
The new view has to use this expression. Keying the raw `vet_type` and
counting eight eras would not match a count of the waitlist page by tier.

Membership of `waitlist_veterans` is `type == "Veteran"`,
`flight.id == "None"`, and `flight.status` one of `Active`,
`Future-Fall`, `Future-Spring`, `Future-PostRestriction`. Assigned
veterans, `Flown`, `Removed`, and `Deceased` are not on the page.
`waitlist_veterans_active` is the same order with `Active` only. The
page does not use it, so a dashboard that counted only `Active` would
not match the page.

`waitlist_guardians` is `type == "Guardian"`, the same four statuses,
`flight.id == "None"`, and `veteran.pairings.length === 0`. A guardian
who is already paired is not on that page. The map throws when
`veteran` or `pairings` is missing, and that document is not indexed.
The new view has to keep that predicate, including the throw, or the
guardian total will drift.

The four bucket totals must sum to the number of rows in
`waitlist_veterans`. The guardian total must equal the number of rows
in `waitlist_guardians`. Group members are one row each, which is how
the page lists them.

### 1.4 Flight pages and #125 / #126

`GET /flights` reads `_design/basic/_view/flights` with `include_docs`
and returns `_id`, `name`, `flight_date`, `capacity`, and
`completed || false` ([routes/flights.js](../routes/flights.js)).
Capacity is the number stored on the flight document. The model wants a
positive integer. Older imported flights may still hold a numeric string.
The list route does not coerce it.

Completed is a boolean in the model. Legacy documents may store the
string `"true"`. [utils/flight_guard.js](../utils/flight_guard.js)
`isFlightCompleted` is true only for `true` and `"true"`. The flight
page uses that same test. `listFlights` uses a truthy check, so the
string `"false"` would look completed there and would not under
`isFlightCompleted`. #125 sets `completed` to boolean `true` only after
every `Active` person on that flight name has been saved as `Flown`
([routes/flight-status.js](../routes/flight-status.js)). #126 sets
matching `Future-*` people to `Active`. Neither endpoint computes
capacity, assignment counts, unpaired veterans, or readiness.

The Assignments card is `GET /flights/:id/assignments`. It reads
`flight_assignment` with `startkey=[name]` and `endkey=[name + '\ufff0']`,
builds pairs, and calls `FlightAssignment.calculateCounts`
([models/flight_assignment.js](../models/flight_assignment.js)).
Counts are unique person ids. `nofly` people are excluded. `remaining`
is `capacity - veterans - guardians`. The view emits a guardian once per
veteran pairing, so a row count would double-count that guardian. The
`Set` in `calculateCounts` does not.

The seat-availability bar on the same page is different. It sums
`pair.people.length` from `GET /flights/:id/detail` and includes `nofly`.
Those two numbers are not the same quantity.

`flight_pairings` is the detail view. It also emits one guardian row per
pairing. Bus and seat are on the emitted value (`bus` defaults to
`"None"`, `seat` to `""`). `medical.level` and `apparel.delivery` are not
clean emitted fields. Detail reads them from `include_docs`:
`doc.medical.level` becomes `medical_level`. `apparel.delivery` is not
copied onto the detail person at all. Veteran delivery values are
`None`, `Mailed`, `Pickup`, `Delivered`. Guardian delivery values are
`None`, `Mailed`, `Training`, `Home`. Veteran medical levels are
`1`, `2`, `3`, `3.5`, `4`. Guardian medical levels are `A`–`D`.

Unpaired veterans on the roster are pairs with a veteran and no
guardian. That is `veteranHasNoGuardian` in sshf-ui
`src/components/main/flight/roster-helpers.js`. It is not the API flag
`missingPairedPerson`, and it is not
`unpaired_veterans_by_last_name` (a last-name search of veterans whose
`guardian.id` is `""`, any flight).

The roster's `getPairStatusIssues` flags an empty veteran `medical_level`
and a bus of missing or `"None"` for each person. It does not flag an
empty seat. It does not read apparel delivery. There is no API function
that returns the checklist in the issue.

The assignment query's `endkey` of `[name + '\ufff0']` is the one the
flight page uses. #125 uses an exact `[name, {}]` range on a different
view. The dashboard should keep the page's range so the counts match
the page, including the existing prefix behavior. Changing only the
dashboard to the exact range would make the two disagree.

### 1.5 What the proposed reduce views can answer

`waitlist_counts`, keyed `[type, conflict, status]`, with `_count`, can
answer the four conflict totals and the waiting-guardian total when the
map copies the membership in Section 1.3 and emits the four buckets
rather than the raw `vet_type`. `_count` counts rows. The map must emit
once per document. It cannot return a date, so it cannot answer the
oldest application date.

`flight_status_counts`, keyed `[flight, type, status]`, with `_count`,
can answer "how many rows of this type and status are on this flight"
and nothing else. It cannot return the flight date, capacity, or
`completed` flag, those live on the flight document. It cannot see a
pairing, so it cannot count unpaired veterans. It cannot see bus, seat,
medical level, or apparel delivery. If the map emitted like
`flight_pairings`, `_count` would double-count a guardian who is paired
with two veterans. If it counted every status, it would include `nofly`
people that `calculateCounts` skips. A second implementation of those
rules will drift from the flight page.

Recommendation: add `waitlist_counts` only. Do not add
`flight_status_counts`.

### 1.6 Cache and Cloud Run

The service runs on Cloud Run ([docs/DEPLOYMENT.md](DEPLOYMENT.md)),
not Cloud Functions. Dev deploys cap instances at 2. Production
no-traffic deploys cap them at 5. Container concurrency stays the Cloud
Run default unless the service was changed outside the repo. Each
instance has its own memory. The repo already keeps a per-process
CouchDB session cache in [utils/db.js](../utils/db.js). There is no
shared cache.

A per-instance cache of about 60 seconds is appropriate. The dashboard
body is the same for every caller who passes `records:read`, so the
cache key is one constant. It does not include the user, the token, or
a cookie. `authenticate` and `requirePermission` run before the handler,
so a `401` or `403` never reads or writes the cache. Failed responses
are not cached. `generated_at` is the time that body was built, and a
cache hit returns that same timestamp. Two instances can be up to about
60 seconds apart. A new instance starts empty. That is acceptable for
these aggregates. Worst case is one rebuild per instance per minute.

---

## 2. Strawman

`GET /dashboard` is registered like the other reads:
`authenticate`, `requirePermission('records:read')`, `dbSession`,
handler. JSON only.

```json
{
  "generated_at": "2026-12-02T15:04:05Z",
  "waitlist": {
    "veterans": { "WWII": 0, "Korea": 0, "Vietnam": 0, "Other": 0 },
    "guardians": 0,
    "oldest_application_date": "2018-04-01"
  },
  "flights": [
    {
      "id": "flight-1",
      "name": "SSHF-Nov2024",
      "flight_date": "2024-11-05",
      "capacity": 448,
      "veterans": 0,
      "guardians": 0,
      "unpaired_veterans": 0,
      "readiness": {
        "missing_bus": 0,
        "missing_seat": 0,
        "missing_med_level": 0,
        "apparel_not_delivered": 0
      }
    }
  ]
}
```

`oldest_application_date` is a `YYYY-MM-DD` string or `null`. Flight
`id` is the flight document `_id`, so the UI can link to the existing
flight page. No person name, person id, city, phone, or email appears.

Waitlist counts come from `waitlist_counts?group=true`. A veteran row
is `["Veteran", "<bucket>", "<status>"]`. A guardian row is
`["Guardian", null, "<status>"]`. The handler adds the four statuses in
Section 1.3. Any other status is not emitted.

The oldest date is the earliest `YYYY-MM-DD` among `waitlist_veterans`
keys. The handler reads that view with `include_docs=false`, parses a
date off the end of each key (`1-2018-04-01`), and ignores a key that
does not end in a date. The response is the date. This is one existing
view, not a new reduce, and it returns no document.

Flights come from the same `flights` view as `GET /flights`. Keep
documents where `isFlightCompleted` is false. For each one, call
`FlightAssignment.buildPairsFromViewResults` and `calculateCounts` on
the same `flight_assignment` query the assignments route uses. Take
`counts.veterans` and `counts.guardians`. Capacity and date come from
the flight document. `unpaired_veterans` is the number of those pairs
that contain a veteran and no guardian.

Readiness is a new pure function. It walks `flight_pairings` with
`include_docs=true`, the same read as `GET /flights/:id/detail`. It
cannot be a method on the current detail JSON, because that JSON omits
`apparel.delivery`. The route handlers in `routes/flight-detail.js` and
`routes/flight-assignments.js` stay as they are. The dashboard calls the
existing model functions and uses the same query strings. It does not
call those handlers over HTTP.

The checklist counts people, not pairs. `nofly` people are excluded, so
the counts sit next to the assignment totals, which already skip
`nofly`. Bus is missing when it is absent or `"None"`. Seat is missing
when it is blank after trim. Medical level is missing when a veteran's
`medical.level` is blank. Apparel is not delivered when `apparel.delivery`
is missing or `"None"`. Guardians are not in the medical-level count.
The flight page does not show the seat or apparel numbers, so those two
cannot be checked against a current widget. Bus and veteran medical
level can.

Empty data is `200` with zero counts, `oldest_application_date: null`,
and `"flights": []`.

The cache is a module-level entry with a 60-second TTL, not a new
environment variable. A database error bypasses the cache and returns
`503` or `500` the same way `listFlights` does.

---

## 3. Files the implementation PR would touch

| File | Change |
|---|---|
| `couchdb/design/basic/views/waitlist_counts/map.js` | New map, one emit per waitlisted veteran or guardian |
| `couchdb/design/basic/views/waitlist_counts/reduce.js` | The built-in name `_count` |
| `routes/dashboard.js` | `GET /dashboard` and its `@swagger` block |
| `models/dashboard.js` | Pure folding of view rows into the body. No `fetch` |
| `index.js` | Import and the one registration |
| `utils/permissions.js` | `GET /dashboard` → `records:read` |
| `schemas/Dashboard.yaml` | Response schema |
| `test/design-doc-guard.test.js` | Add `waitlist_counts` to `REQUIRED_VIEWS` |
| Tests in Section 4 | New file and the permission and OpenAPI extensions |

No change to `package.json` version, to `_design/hf-app-review`, or to
the flight-detail and flight-assignment route handlers. No new
environment variable.

Deploy, after implementation and only as a maintainer step: dry-run
`npm run deploy-design`, then `--apply --env dev`, then wait for the
`waitlist_counts` index. The API returns a view error until that index
exists. Production apply stays the confirmed `--env prd` prompt.
This plan does not run that deploy.

---

## 4. Test plan

Phased TDD, on the implementation PR, not this one. Write the tests
first and confirm they fail because the route, the model, or the view
file is missing. Then implement. Do not delete or loosen an existing
assertion. The count only goes up. `npm test` passes on Linux and
Windows. `node --check` on the changed `.js` files. There is no lint
script.

`test/dashboard_views.test.js`, same `vm` style as
[test/waitlist_veterans_views.test.js](../test/waitlist_veterans_views.test.js):

- A waiting `WWII` veteran, a missing `vet_type`, and a blank `vet_type` emit bucket `WWII`. `Korea` and `Vietnam` emit those buckets. `Cold War`, `Gulf War`, `Afghanistan`, `Iraq`, `Other`, and `Modern` emit `Other`.
- `Active` and the three `Future-*` statuses emit. `Flown`, `Removed`, `Deceased`, and a veteran whose `flight.id` is not `"None"` do not.
- A guardian with `pairings.length === 0` emits once, with a null conflict component. A paired guardian does not.
- One document emits one row. `reduce.js` is the string `_count`.

`test/dashboard.test.js`:

- The pure builder folds grouped count rows into the four buckets and the guardian total, and it ignores a status the map does not emit.
- The oldest date is the earliest date in the keys. A key that does not end in a date is ignored. No row leaves a name or an id in the result. No rows yields `null`.
- Assignment counts come from `calculateCounts`, so a `nofly` person is not in `veterans` or `guardians`, and a guardian emitted twice is counted once.
- Unpaired is a pair with a veteran and no guardian. A crew-only pair is not an unpaired veteran.
- Readiness counts match the rules in Section 2, including a blank seat and `apparel.delivery` of `"None"`. A `Mailed` veteran is not in `apparel_not_delivered`.
- `isFlightCompleted` drops `true` and `"true"`. A flight with `"false"` or `false` stays. The string `"false"` is the case that `listFlights` treats differently.
- The route queries `waitlist_counts` with `group=true`, `waitlist_veterans` without `include_docs`, `flights` the way `listFlights` does, and each remaining flight with the assignments route's `flight_assignment` range and the detail route's `flight_pairings` range. A fetch to `_find`, `hf-app-review`, or `flight_status_counts` fails the test.
- `DatabaseSessionError` is `503`. A non-OK view is `500`. Neither is cached.
- A second call inside the TTL does not fetch. A call after the TTL does. Two callers with `records:read` get the same body. The test clock is injected so the TTL is not a sleep.

`test/route_permissions.test.js` and `test/swagger-specs.test.js`:

- `GET /dashboard` is `authenticate`, then `requirePermission`, then `dbSession`.
- READ is allowed. A MEDICAL-only user is `403` with `requiredPermission: "records:read"`.
- The operation exists, `x-required-permission` is `records:read`, and `Dashboard` is loaded. `info.version` stays `2.1.0`.

Manual check before merge, against the dev database: the four veteran
buckets sum to the veteran waitlist, the guardian total matches the
guardian waitlist, and one not-completed flight's veteran and guardian
totals match its Assignments card. Compare bus and veteran medical-level
gaps to the roster filters. Seat and apparel have no current widget to
compare. This is a dev-database check. It is not a test that hits a
live database.

---

## 5. PII

The body is counts, flight ids, flight names, flight dates, and one
application date. The oldest-date query does not set `include_docs` and
does not copy a name out of a key. Readiness does not return the people
who failed a check. Examples in tests use synthetic ids and dates.

The waitlist and flight-detail routes keep returning full documents.
This endpoint does not call them.

---

## 6. Sequence

1. A maintainer locks the decisions in Section 7.
2. On the implementation PR, write the Section 4 tests first and confirm they fail because the module, the route, or the view is absent.
3. Implement the view, the pure builder, the route, the permission, the schema, and the guard list.
4. `npm test` and `node --check` on the changed `.js` files.
5. A maintainer dry-runs `npm run deploy-design`, applies it to dev, and runs the Section 4 manual check after the index finishes.

---

## 7. Open decisions

1. **Conflict buckets.** Recommend the table in Section 1.3. `waitlist_counts` must emit those buckets with the same `vet_type` expression and the same membership as `waitlist_veterans` and `waitlist_guardians`. A missing `vet_type` counts as WWII. Tier 4 counts as Other.
2. **Which date "oldest" means.** Recommend the earliest calendar `app_date` on `waitlist_veterans`, date only. The alternative is the first row of that view, which is the next veteran in tier order and can be a newer application than someone in a later tier. `_count` cannot answer either one.
3. **`flight_status_counts`.** Recommend not adding it. It cannot answer capacity, date, completed, unpaired veterans, or the checklist, and a `_count` of pairing rows would not match `calculateCounts`.
4. **Assigned counts.** Recommend `FlightAssignment.calculateCounts`, which skips `nofly`. Do not use the seat-availability total, which includes `nofly`.
5. **Unpaired veterans.** Recommend pairs with a veteran and no guardian, the roster's `veteranHasNoGuardian`. Do not use `unpaired_veterans_by_last_name`.
6. **Who is "upcoming".** The issue says not completed. Recommend `isFlightCompleted` is false, including a past flight nobody has completed, sorted by `flight_date` ascending. The alternative is `flight_date` today or later.
7. **Readiness rules.** Recommend the definitions in Section 2: both types for bus and seat, veterans only for medical level, and `apparel.delivery` missing or `"None"` for apparel. `Mailed`, `Pickup`, `Training`, and `Home` count as delivered. The flight page does not flag seat or apparel, and guardians have no `Delivered` value.
8. **Response shape.** The issue sketches `{ generated_at, widgets: [...] }`. Recommend the fixed object in Section 2. The first version has two fixed cards, and a fixed object is a stable OpenAPI schema.
9. **People who are `Removed` or `Deceased` but still carry the flight name.** The assignment and detail views do not filter status, so the flight page still shows them. Recommend matching the page.
10. **Cache TTL.** Recommend a 60-second constant in the route module. A new environment variable would have to be set on both Cloud Run services before release, and this does not need to vary by environment.

## 8. Where the issue is risky

The issue lists `waitlist_counts` and `flight_status_counts` as the way
to fill every widget. `_count` on those keys cannot return an
application date, a flight date, capacity, the completed flag, an
unpaired count, or the readiness checklist. `flight_status_counts`
would also double-count a guardian who is paired with two veterans,
and it would not apply the `nofly` skip in `calculateCounts`.

`Other` is the whole fourth tier, not the stored value `Other`. A
missing `vet_type` is WWII. Counting only `Active` would not match
`GET /waitlist`, which includes the three `Future-*` statuses.

"Upcoming" is defined only as not completed. That includes a past
flight that has not been marked completed.

The readiness list is not what the flight page computes. The roster
flags bus and a blank veteran medical level. It does not flag an empty
seat or apparel delivery, and apparel delivery is not on the detail
payload.

The cache is per Cloud Run instance. It is not one shared store. Dev
allows 2 instances and production allows 5, so two callers can see
numbers that differ by up to about 60 seconds.

[sshf-ui #323](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/323)
proposes redirecting Home to Search and treats a dashboard as a later
idea. [sshf-ui #307](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/307)
still asks for this payload. The API can ship either way. The UI
landing page is the part in flux.
