# Report registry and flight packet: implementation plan

Covers [#170 Report registry and flight packet report](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/170).
The UI that renders PDF and CSV from this payload is
[sshf-ui #306](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/306).

**Status:** decisions 1–11 are recorded in [Section 10](#10-decisions).
Nothing is left open. This document is the plan. Endpoints, routes,
models, tests, and the OpenAPI spec are not changed in this PR. The JSON
below is the contract the implementation PR builds.

## Summary

| Piece | Behavior |
|---|---|
| Registry | A `reports/` module. Each report has `id`, `title`, typed `params`, a required permission, a CouchDB view source, and section column schemas. |
| `GET /reports` | Lists the reports the caller may run. No database call. |
| `GET /reports/{id}` | Runs one report. `flight-packet` takes query param `flightId` (the flight document `_id`). |
| Permission | `exports:read`, which already exists. READ, WRITE, and FULL hold it. MEDICAL and REVIEW do not. No new permission. |
| `busLabel()` | `Alpha4` → `Alpha Green`. Colors are Red, White, Blue, Green, Gold for 1–5, on Alpha and Bravo. |
| Flight `stops` | Optional `stops.alpha` and `stops.bravo`, variable-length label lists shared by every bus in that company. A PUT that omits `stops` keeps the stored lists. |
| `flight-packet` | One roster section, one cell-list section, and (when needed) one crew section per bus that has people. |
| Data | The flight document by `_id`, then one paged read of `_design/basic/_view/flight_pairings` with `include_docs=true`. No new view and no Mango. |
| Version | Ships inside the unreleased `2.1.0`. No version bump. |

Out of scope for #170: the workbook's Contact Sheet, Itinerary, Meal Needs,
and Email Addresses tabs, plus lanyards, TSA, apparel, the dashboard,
search, and AI. Meal Needs and Email Addresses are named in
[Section 11](#11-future-reports) so a later registry entry can add them.
Also out of scope: changing the existing `/exports/*` CSV routes, and
relabeling buses on flight detail or other responses. sshf-ui #306 calls
that relabeling a follow-up.

---

## 1. Registry

New folder `reports/`. It is not under the coverage globs today
([.c8rc.json](../.c8rc.json) includes `routes/`, `models/`, `utils/`,
`swagger/`, and `index.js`). The implementation PR adds `reports/**/*.js`
to `include`.

| File | Role |
|---|---|
| `reports/registry.js` | The list of reports, `visibleReports(permissions)`, and `getReport(id)` |
| `reports/flight_packet.js` | Pure builder: flight doc + view rows → the result body. No `fetch` |
| `utils/bus_label.js` | `busLabel(bus)`. Lives in `utils/` so other API output can call it later without a second copy |
| `utils/report_labels.js` | `conflictCode`, `branchCode`, and `medLevelLabel`, each a frozen table plus a fallback. Sits next to `busLabel` |

`busLabel` is the shared helper the issue asks for. The display-code helper
is the one Steve asked to keep unit-testable beside it (decision 6). Report
execution stays in `reports/` because a report is not a Couch document model.

A report definition:

```js
{
  id: 'flight-packet',
  title: 'Flight packet',
  permission: 'exports:read',
  params: [{ name: 'flightId', type: 'string', required: true }],
  source: { design: 'basic', view: 'flight_pairings', includeDocs: true },
  sections: [ /* fixed column schemas; stop columns are added per flight */ ]
}
```

`source.view` is documentation and a guard for tests: the runner may only
query that view. Param `type` is `string`, `number`, or `boolean`. The only
param today is the string `flightId`.

`GET /reports` returns the definition's `id`, `title`, and `params` for each
visible report. It does not return column schemas. Stop columns depend on
the flight, so columns travel on the run response.

```json
{
  "reports": [
    {
      "id": "flight-packet",
      "title": "Flight packet",
      "params": [{ "name": "flightId", "type": "string", "required": true }]
    }
  ]
}
```

Visibility: a report is included when `permission` is in
`req.user.permissions`. `requirePermission` already rejects an empty
permission set when the gate is closed
([utils/auth.js](../utils/auth.js) `requirePermission`, the `localGateOpen`
check). An empty or missing `req.user.permissions` inside the handler
therefore means the local gate is open, and the handler returns every
report. `GET /reports/{id}` for a report the caller cannot run is `403`
with the existing body
`{ "message": "Forbidden: requires permission <permission>", "requiredPermission": "<permission>" }`,
before parameter checks and before any database call. An id that is not in
the registry is `404 { "error": "Report not found" }`.

---

## 2. Endpoints

JSON only. Expected errors use `{ "error": "<message>" }`
([schemas/Error.yaml](../schemas/Error.yaml)). `403` keeps the
`requirePermission` body above. `401` stays the existing authenticator.

### 2.1 `GET /reports`

No query params. No `dbSession`, so a database outage does not take the
list down. `200` with the catalog in Section 1. A caller without
`exports:read` is `403` from middleware and the handler does not run.

### 2.2 `GET /reports/{id}`

Query params are the report's declared params, one key each. There is no
JSON `params` blob. Extra query keys are ignored. For `flight-packet`,
`flightId` is the flight document `_id`, the same id `GET /flights/{id}`
and `GET /flights/{id}/detail` use. It is not the flight name. (The CSV
exports take `flightName`, which is the name. The UI must pass `_id` here.)

Order of checks:

1. Unknown id → `404 { "error": "Report not found" }`. No database call.
2. Caller lacks the report permission → `403` as in Section 1. No database call.
3. Bad params → `400`. For `flightId`, a missing, blank, or non-string value
   (a repeated query key arrives as an array) is
   `400 { "error": "flightId must be a non-empty string" }`.
   `buildCouchDocumentUrlOrRespond`
   ([utils/document_id.js](../utils/document_id.js)) then rejects an unsafe
   id with `400 { "error": "Invalid document id" }`. No view query yet.
4. Flight read: `404 { "error": "Flight not found" }`, or
   `400 { "error": "Document is not a flight record" }` when `type !== "Flight"`.
   Same messages as [routes/flight-detail.js](../routes/flight-detail.js).
5. View read fails → `500` with `stableDatabaseError`. `DatabaseSessionError`
   → `503 { "error": "<message>" }`, the existing pattern.
6. Success → `200` with the body in Section 5. A flight with nobody on a
   colored bus is `200` and `"sections": []`. It is not a `404`. A completed
   flight still runs.

People are matched by the flight's `name` (`doc.flight.id`), not by the
document id. That is the same rule as flight detail and flight completion.

### 2.3 Registration

In [index.js](../index.js), after the export routes. Middleware order is
authenticate, then `requireRoutePermission`, then `dbSession` only on the
run route:

```js
app.get('/reports', authenticate, requireRoutePermission('GET', '/reports'), listReports);
app.get('/reports/:id', authenticate, requireRoutePermission('GET', '/reports/:id'), dbSession, runReport);
```

`requireRoutePermission` throws at startup when `ROUTE_PERMISSIONS` has no
entry ([index.js](../index.js) `requireRoutePermission`). Both keys are
added in [utils/permissions.js](../utils/permissions.js):

```js
'GET /reports': Object.freeze(['exports:read']),
'GET /reports/:id': Object.freeze(['exports:read'])
```

`/reports` does not overlap an existing path.

### 2.4 How OpenAPI is generated

Route files carry `@swagger` YAML. [swagger/swagger.js](../swagger/swagger.js)
`extractSwaggerPaths` reads every `routes/*.js` comment and merges paths.
There is no `swagger-jsdoc` scan of `reports/` or `models/`, so the
annotations go in `routes/reports.js`.

Schemas are YAML files named in `loadAllSchemas(...)`
([swagger/swagger.js](../swagger/swagger.js)). A file whose document has a
top-level `type` is published under the filename. New files
`schemas/ReportCatalog.yaml` and `schemas/ReportResult.yaml` are added to
that list. `schemas/Flight.yaml` gains `stops`.

[test/swagger-specs.test.js](../test/swagger-specs.test.js) walks
`ROUTE_PERMISSIONS` and requires each operation's `x-required-permission`
to match. Both operations set `x-required-permission: exports:read`.
Documented status codes are 200, 400, 401, 403, 404, 500, 503 on the run
route, and 200, 401, 403 on the list route.

---

## 3. `busLabel()`

`utils/bus_label.js` exports `busLabel(bus)`.

| Input | Result |
|---|---|
| `Alpha1` … `Alpha5` | `Alpha Red`, `Alpha White`, `Alpha Blue`, `Alpha Green`, `Alpha Gold` |
| `Bravo1` … `Bravo5` | `Bravo Red`, `Bravo White`, `Bravo Blue`, `Bravo Green`, `Bravo Gold` |
| `Alpha4` | `Alpha Green` |

The number-to-color order is the lanyard order from `AGENTS.md`: 1 Red,
2 White, 3 Blue, 4 Green, 5 Gold. The match is case-sensitive, after trim,
against the stored bus enum
(`None`, `Alpha1`–`Alpha5`, `Bravo1`–`Bravo5` in
[models/flight_detail.js](../models/flight_detail.js) `VALID_BUSES`).
Anything else, including `None`, `""`, `null`, `alpha4`, and `Alpha6`,
returns `""`. The report does not invent a label for those, and it does
not open a section for them (decision 8).

Every bus name in this report's output is the color label. The raw id
(`Alpha4`) is still returned as `group` and `meta.bus` so the UI can sort
and so CSV stays stable.

---

## 4. Flight stops

### 4.1 Shape

On the flight document:

```json
"stops": {
  "alpha": ["IAD", "ANC", "TBD", "MARINES", "L/K/V"],
  "bravo": ["IAD", "ANC", "TBD", "911", "MARINES", "FDR/MLK"]
}
```

Both arrays are ordered and variable-length. Every Alpha bus on that
flight shares `alpha`. Every Bravo bus shares `bravo`. On the Nov 7
worksheet Alpha had 5 labels and one Bravo bus had 6, including the
numeric label `911`. Staff enter the lists on the flight from that
company's Tour Lead plan (the guardian whose `crew.crew_position` is
`Tour Lead`). The `$` column on the roster is the tip for the bus
driver. It is not a stop and it is not stored here.

The constructor defaults a missing `stops` to `{ alpha: [], bravo: [] }`,
so `GET /flights/{id}` on an old document returns empty arrays. The field
is not required in [schemas/Flight.yaml](../schemas/Flight.yaml). The
OpenAPI description says the lists are entered from the Tour Lead's plan
and that `$` is not a stop.

### 4.2 Validation

Enforced in `Flight.validate()` ([models/flight.js](../models/flight.js)).
`trimStringValues` already trims strings inside arrays
([utils/trim_strings.js](../utils/trim_strings.js)).

- `stops` is a plain object. `alpha` and `bravo` are the only keys. When
  the client sends `stops`, both keys are required.
- Each value is an array of at most **10** labels.
- A finite number is coerced to a string before the string checks, so
  JSON `911` is stored as `"911"`.
- After trim, each label is **1–16** characters and matches
  `^[A-Za-z0-9 ./&'-]+$`. That accepts the Nov 7 labels `IAD`, `ANC`,
  `TBD`, `911`, `MARINES`, `L/K/V`, and `FDR/MLK`. `$` does not match,
  because it is the tip column and not a stop.
- Duplicate labels are allowed. Column identity is the index, not the text.
- A violation is the existing `400` with `Validation failed: ...`.
  Nothing is written.

### 4.3 Effect on GET, PUT, and history

`PUT /flights/{id}` builds `new Flight({ ...req.body })` and saves
`toJSON()` ([routes/flights.js](../routes/flights.js) `updateFlight`).
Fields the model does not know are dropped, so `stops` has to be in the
constructor, `validate()`, and `toJSON()` or a PUT will erase it.

**Decided (decision 10): a body that omits `stops` keeps the stored
lists.** After the model is built, if `req.body` has no `stops` key,
copy `currentFlight.stops` onto the updated flight before `validate()`.
That is the same preserve-on-omit idea as `applyStoredCrewOnUpdate` in
[models/guardian.js](../models/guardian.js). A body that sends `stops`
replaces both arrays. `stops: null` fails validation and writes nothing.

`GET /flights` (the list) returns `_id`, `name`, `flight_date`,
`capacity`, and `completed` only
([routes/flights.js](../routes/flights.js) `listFlights`). It does not
grow `stops`. The edit form loads `GET /flights/{id}`.

Flight documents have no `history` array. PUT already sets
`metadata.updated_at` and `metadata.updated_by` through
`prepareForSave`. `admin_recent_changes` emits only documents with
`name.last`, so a flight save does not show up there. No person document
is written.

---

## 5. `flight-packet`

### 5.1 Reads

Two reads, both through `dbFetch`:

1. The flight document by `_id`, as flight detail does.
2. `_design/basic/_view/flight_pairings` with
   `startkey=[flight.name]`, `endkey=[flight.name, {}]`,
   `include_docs=true`. Page with `limit=500`, then `startkey_docid` and
   `skip=1`, the same loop as the private `readExactView` in
   [routes/flight-status.js](../routes/flight-status.js). Leave that
   function private. Do not use the prefix `endkey` (`name + '\ufff0'`)
   that [routes/flight-detail.js](../routes/flight-detail.js) uses.

No `_find`, no `_all_docs`, and no per-person GET. `include_docs` is what
removes the N+1: the view value does not carry conflict, branch, nickname,
cell phone, or crew.

Why this view, and not a new one:

| View | What it lacks for this report |
|---|---|
| `flight_pairings` | The value has `bus`, `seat`, names, and `pairing`. The doc has everything else. One query is enough. |
| `flight_assignment` | Value has no `bus`, `seat`, medical level, or crew. |
| `all_by_flight_and_name` | Keyed by last name. Value has no `bus` or `seat`. Emits nothing when `name.last` is missing. |
| `active_by_flight` | Key is `[flight.id, type]` only. No pairing, and it still needs `include_docs` plus a join. |

`flight_pairings` already lives in `couchdb/design/basic/views/flight_pairings/`
and in `REQUIRED_VIEWS` in
[test/design-doc-guard.test.js](../test/design-doc-guard.test.js). No
design-doc change and no `npm run deploy-design`.

The map throws, and CouchDB skips the document, when nested objects it
reads are missing (`name`, `address`, `flight`, `medical`, `shirt`, and
`guardian` or `veteran`). The model constructors always create those. A
legacy document that lacks them is absent from the report. No second query
is added to catch it.

After the read, keep a row only when `doc.type` is `Veteran` or `Guardian`
and `doc.flight.id === flight.name`. A guardian paired with several
veterans is emitted once per pairing; group by `doc._id` so that person
is one person. A row with no `doc` is skipped.

### 5.2 Where each field comes from

All of these are on the included document, not parsed out of the view
string.

| Report column | Document field | Notes |
|---|---|---|
| Bus | `flight.bus` | `None` or anything outside `VALID_BUSES` is not a group |
| Seat | `flight.seat` | Stored as entered. No zero-padding |
| Conflict | Veteran `vet_type` | `conflictCode` (decision 6). Vietnam, Korea, Cold War, and Gulf War become VN, K, CW, GW. Any other stored value is printed as stored |
| Branch | Veteran `service.branch` | `branchCode` (decision 6). Army, Air Force, Navy, Marines, and Coast Guard become A, AF, N, M, CG. Any other stored value, including Unknown, is printed as stored |
| Med level | Veteran `medical.level` | `medLevelLabel` (decision 6). A numeric level prints with one decimal (`1` → `1.0`, `3.5` → `3.5`). This is the mobility number, not the guardian A–D training suffix |
| Veteran last / first | `name.last`, `name.first` | |
| Nickname | `name.nickname` | `veteranFirst` is `First (Nickname)` when nickname is non-empty, otherwise `First`. The issue states this |
| Guardian last / first | The paired guardian's `name.last` / `name.first` | Pairing key is the veteran's `guardian.id`. The view's `pairing` is that same id |
| Cell phone | Guardian `address.phone_mbl` | Decided. `phone_day` and `phone_eve` are not this column. Empty is `""` |
| Notes | Guardian `medical.experience` | Printed as stored (decision 11). Missing or non-string is `""`. The Nov 7 cell tabs were hand-edited after export, so a sheet note that does not match this field is expected |
| Crew position | Guardian `crew.crew_position` | Printed as stored (decision 5). Known values are in [models/guardian.js](../models/guardian.js) `VALID_CREW_POSITIONS`: `""`, Bus Captain, Tour Lead, Medical Team, PR, Fly Ahead, Photographer. A legacy string outside that list is printed as stored |
| Flight date | Flight `flight_date` | `YYYY-MM-DD`. The UI formats it for the page header |
| Stops | Flight `stops.alpha` or `stops.bravo` | The list for that bus's company. Staff enter it from the Tour Lead's plan |
| Tip | none | Fixed roster column `tip`, label `$`, every cell `""`. The bus captain writes the driver tip here. Not part of `stops` |

Guardian `medical.level` is not the roster med level. Flight detail already
strips that A–D suffix off training and leaves `medical.level` as its own
field ([models/flight_detail.js](../models/flight_detail.js)
`stripMedicalLevelSuffix`).

### 5.3 Who is on a bus, and how a row is paired

**Decided (decision 8).** Include a Veteran or Guardian whose `flight.bus`
is that colored bus, whatever their `flight.status`, except `Removed` and
`Deceased`. Include `nofly` and `Flown`. Steve notes that by print time
everyone on the flight has a bus, so a missing bus is an edge case: `None`
or any bus `busLabel` does not recognize produces no section. A flight
that then has no sections is `200` with `"sections": []`.

**Decided (decision 9).** The guardian named by `veteran.guardian.id`
shares the veteran's row when that guardian is on the same bus. A guardian
on a different bus is a roster validation error. The report still returns
`200`. Each person stays on their own bus, with the partner columns blank,
and the mismatch is flagged (Section 5.4). A guardian id that is not on
this flight at all leaves the partner columns blank and sets no warning,
because there is no second bus to name. A guardian paired with two
veterans on the same bus produces two roster rows and one cell-list row.

The comparison is the one flight detail already uses. There is no
fix-bus-mismatches module in this repo. `FlightDetailPair.checkBusMismatch`
([models/flight_detail.js](../models/flight_detail.js)) is true when the
pair has two people and their buses differ. `FlightDetailPerson` normalizes
the bus first. The builder calls that method and does not reimplement the
comparison:

```js
const pair = new FlightDetailPair();
pair.addPerson(new FlightDetailPerson({ type: 'Veteran', bus: veteran.flight.bus }));
pair.addPerson(new FlightDetailPerson({ type: 'Guardian', bus: guardian.flight.bus }));
const mismatch = pair.checkBusMismatch();
```

Sort roster rows by veteran last name, then veteran first name,
case-insensitive. Empty last names sort last. Unpaired guardians, including
a guardian flagged for a bus mismatch, follow the paired rows, sorted by
guardian last name, then first name (decision 4). The API does not emit
blank spacer rows; the PDF inserts the visual gap. The crew section is the
footer and is rendered after those unpaired rows.

### 5.4 Sections

Buses are visited in order `Alpha1` … `Alpha5`, `Bravo1` … `Bravo5`. A
bus with nobody is omitted. Within a bus the order is roster, cell, crew.
The crew section is omitted when it would have no rows.

`group` is the raw bus id. `meta` is the same object on every section of
that bus, so each PDF page can draw its header without joining.

```json
{
  "report": { "id": "flight-packet", "title": "Flight packet" },
  "params": { "flightId": "422fc05d0401190a7a13ad7ffde62d3c" },
  "warnings": [],
  "sections": [
    {
      "id": "roster:Alpha4",
      "title": "Roster",
      "group": "Alpha4",
      "meta": {
        "flightDate": "2026-11-07",
        "flightName": "SSHF-Nov2026",
        "bus": "Alpha4",
        "busLabel": "Alpha Green",
        "company": "Alpha",
        "color": "Green",
        "stops": ["IAD", "ANC", "TBD", "MARINES", "L/K/V"],
        "busDriver": "",
        "busCaptain": "Pat Captain",
        "returnTime": ""
      },
      "columns": [
        { "id": "conflict", "label": "Conflict", "type": "string" },
        { "id": "branch", "label": "Branch", "type": "string" },
        { "id": "seat", "label": "Seat", "type": "string" },
        { "id": "medLevel", "label": "Med Level", "type": "string" },
        { "id": "veteranLast", "label": "Veteran Last", "type": "string" },
        { "id": "veteranFirst", "label": "Veteran First", "type": "string" },
        { "id": "guardianLast", "label": "Guardian Last", "type": "string" },
        { "id": "guardianFirst", "label": "Guardian First", "type": "string" },
        { "id": "tip", "label": "$", "type": "string" },
        { "id": "stop_1", "label": "IAD", "type": "string" },
        { "id": "warning", "label": "Warning", "type": "string" }
      ],
      "rows": [
        {
          "kind": "pair",
          "conflict": "VN",
          "branch": "A",
          "seat": "03D",
          "medLevel": "3.5",
          "veteranLast": "VetLast",
          "veteranFirst": "VetFirst (Nickname)",
          "guardianLast": "GuardLast",
          "guardianFirst": "GuardFirst",
          "tip": "",
          "stop_1": "",
          "warning": ""
        }
      ]
    }
  ]
}
```

Column `type` is `string` for every column in this report. Row values are
strings keyed by column id. `kind` is a roster-row property and is not a
column. Cell and crew rows have no `kind`.

Roster columns are the eight name columns, then the fixed `tip` column
(label `$`, every cell `""`), then `stop_1`, `stop_2`, … in the order of
that company's stops, then `warning`. Stop cells are `""`. The API stores
no roll-call marks and no tip amount. An empty stop list adds no `stop_N`
columns. The `$` column is always present.

`warnings` is a report-level array of strings, `[]` when every pair shares
a bus. A mismatch adds one string, used both in that array and in the
`warning` cell of each affected row:

`VetLast is on Alpha Green but paired guardian GuardLast is on Bravo Red.`

The veteran row keeps `kind: "pair"` and blank guardian columns. The
guardian row is `kind: "unpaired"` on their own bus, with blank veteran
columns and the same `warning`. When `busLabel` is `""`, the message uses
the raw bus id. PDF prints `warnings` as a banner and the row cell as the
line on that person. CSV writes the `warning` column because it is in
`columns`.

`meta.busDriver` is always `""`. There is no driver field on the flight.
`meta.returnTime` is always `""`. `meta.busCaptain` is the Bus Captain
name from decision 1, or `""`.

Cell section `cell:<bus>` columns: `seat` (Seat), `last` (Guardian Last),
`first` (Guardian First), `cellPhone` (Cell number), `notes` (Notes). One
row per guardian on the bus, including paired guardians, crew, and
unpaired guardians. Seat is that guardian's own `flight.seat`. Sort is
last name, then first name. `cellPhone` is `address.phone_mbl`. `notes`
is `medical.experience` as stored, or `""` when that property is missing.

Crew section `crew:<bus>` columns: `position`, `last`, `first`. The UI
prints this footer on the roster page after the unpaired guardians. It
is not part of the cell-list page.

### 5.5 What the UI prints

Confirmed from the Nov 7 Bus Captain Worksheet. The roster header carries
the date, `meta.busCaptain`, Group (`meta.company`), and Color
(`meta.color`). The words "Group:", "Color:", and "Roll call" are PDF
labels. Under that are a blank "Bus Driver Name:" line (`meta.busDriver`)
and a blank "Return time:" line (`meta.returnTime`). Roll call is the `$`
tip column and then one blank checkbox per `stop_N`. The PDF inserts the
visual gap between `kind: "pair"` and `kind: "unpaired"`, then the crew
footer.

The cell-list page header is the date and the bus label, uppercased the
way the sheet shows it (`ALPHA RED` for Alpha1). Its columns are Seat,
Guardian Last, Guardian First, Cell number, and Notes.

CSV: one file per section, header row from `columns[].label`, data from
the column ids. Do not write `kind` or `meta` as CSV columns. `meta` is
the page header. The report-level `warnings` list is the banner; the
`warning` column is the CSV copy of the same text.

---

## 6. Authorization

`exports:read` is already in `READ_PERMISSIONS`
([utils/permissions.js](../utils/permissions.js)). WRITE and FULL inherit
it. MEDICAL and REVIEW do not. The three CSV routes already require it
(`GET /exports/flight`, `GET /exports/callcenterfollowup`,
`GET /exports/tourlead`).

No new permission, and no change to `ROLE_PERMISSIONS`, role inheritance,
or group env vars. The flight packet repeats `medical.level` and
`address.phone_mbl`, which `GET /flights/{id}/detail` already returns
under `records:read`. It is not a MEDICAL export. The authorization plan's
rule for a future sensitive export (its own endpoint and permission) is
unchanged.

The implementation PR adds both routes to the `exports:read` row in
[docs/AUTHORIZATION_PLAN.md](AUTHORIZATION_PLAN.md) and a short Reports
subsection in [README.md](../README.md), next to Flight status utilities.
This plan PR does not.

---

## 7. Files the implementation PR would touch

| File | Change |
|---|---|
| `reports/registry.js`, `reports/flight_packet.js` | New |
| `utils/bus_label.js`, `utils/report_labels.js` | New. `busLabel`, plus the three display tables |
| `routes/reports.js` | `listReports`, `runReport`, `@swagger` JSDoc |
| `models/flight.js`, `schemas/Flight.yaml` | `stops` |
| `schemas/ReportCatalog.yaml`, `schemas/ReportResult.yaml` | New. Register in `swagger/swagger.js` |
| `utils/permissions.js` | Two `ROUTE_PERMISSIONS` entries |
| `index.js` | Import and the two registrations |
| `.c8rc.json` | Include `reports/**/*.js` |
| `README.md`, `docs/AUTHORIZATION_PLAN.md` | The short additions in Section 6 |
| Tests in Section 8 | New files and extensions |

No new CouchDB view, no `package.json` version change, no env var.

---

## 8. Test plan

The runner is Mocha with Chai and Sinon (`npm test` in
[package.json](../package.json)). There is no Jest. Tests stub
`global.fetch` the way
[test/flight-detail.test.js](../test/flight-detail.test.js) does, and they
are written first. Run them and confirm they fail because the module or
the route is missing, then implement. The suite on `main` at this plan is
**2151 passing**. The count only goes up. Extending an existing
full-document expectation so it includes `stops` is required; deleting or
loosening an assertion is not.

`test/bus_label.test.js` (new):

- `Alpha1`–`Alpha5` and `Bravo1`–`Bravo5` map to Red, White, Blue, Green, Gold. `Alpha4` is `Alpha Green`.
- `" Alpha4 "` trims. `None`, `""`, `null`, `undefined`, `alpha4`, `Alpha 4`, and `Alpha6` return `""`.

`test/report_labels.test.js` (new):

- The exported tables are the decision 6 maps: Vietnam/Korea/Cold War/Gulf War, and Army/Air Force/Navy/Marines/Coast Guard.
- `conflictCode("Vietnam")` is `VN`. `conflictCode("WWII")`, `conflictCode("Afghanistan")`, and `conflictCode("Iraq")` return the stored value. Empty returns `""`.
- `branchCode("Marines")` is `M`, `branchCode("Coast Guard")` is `CG`, and `branchCode("Unknown")` returns `Unknown`.
- `medLevelLabel("1")` is `1.0`, `"3.5"` is `3.5`, `"4"` is `4.0`. A non-numeric string is returned as stored. Empty returns `""`.

`test/flight.test.js` (extend the model):

- Omitted `stops` on construct becomes `{ alpha: [], bravo: [] }`, and `toJSON` writes it.
- Order is kept. `IAD`, `911` (including a numeric `911`), `L/K/V`, and `FDR/MLK` pass. Padding is trimmed.
- 10 labels pass. 11 fails. 16 characters pass. 17 fails. `$` fails.
- Empty string, a non-number non-string item, non-array, extra key, a missing `alpha` or `bravo` when `stops` is present, and a non-object `stops` fail with `Validation failed`.
- A flight that was valid before this field still validates.

`test/flights.test.js` (extend the routes):

- `GET /flights/{id}` returns stored `stops`, and empty arrays when the stored doc has no `stops`.
- **Replace:** `PUT` with `stops` writes the new lists and returns them. The CouchDB body has those lists.
- **Omit:** `PUT` whose body has no `stops` key writes the previously stored lists, not `{ alpha: [], bravo: [] }`.
- Invalid `stops`, including `$` and `stops: null`, is `400` and does not PUT to CouchDB.
- `GET /flights` (the list) has no `stops` key.
- Not-found and not-a-flight responses stay 404 and 400.

`test/flight_packet.test.js` (new, pure builder, no fetch):

- Sections only for buses that have people, in Alpha1–Bravo5 order. `None` and an unknown bus produce nothing.
- `meta.busLabel`, `company`, and `color` come from `busLabel`. `busDriver` and `returnTime` are `""`.
- A paired guardian on the same bus is on the veteran's row. Rows sort by veteran last, then first.
- `veteranFirst` is `VetFirst (Nickname)` with a nickname and `VetFirst` without.
- Conflict, branch, and med level go through `report_labels.js`, including `1` → `1.0` and an unmapped era left as stored.
- Unpaired guardians follow, with `kind: "unpaired"` and blank veteran columns. No spacer row is emitted.
- A guardian on a different bus: the builder calls `FlightDetailPair.checkBusMismatch` (a sinon spy asserts the call). The response is still `200`. The veteran row has blank guardian columns and a `warning`. The guardian is `kind: "unpaired"` on their bus with the same `warning`. `warnings` contains that string once. A same-bus pair has `warning: ""` and `warnings: []`.
- A guardian id that is not on the flight leaves blank guardian columns and adds no warning.
- Two veterans with one guardian: two roster rows, one cell row.
- Cell columns are the guardian's own seat, last, first, `phone_mbl`, and `notes`. `notes` is `medical.experience` when that string is present (`"CPR"` stays `"CPR"`) and `""` when the property is missing, empty, or not a string. Crew, paired guardians, and unpaired guardians are included. Sort is last, then first.
- Bus Captain is `meta.busCaptain` (`First Last`) and is not a crew row. Other positions use the stored string, in `VALID_CREW_POSITIONS` order, including a legacy `"Medical Lead"` printed unchanged.
- A Fly Ahead guardian with no veteran on the bus is both an unpaired roster row and a crew row.
- Every roster has a `tip` column labeled `$` with blank cells, and it is not produced from `stops`. `stops.alpha` becomes `stop_1`… on an Alpha roster only. A Bravo bus uses `stops.bravo`, including a list of 6. Empty stops add no `stop_N` columns.
- `Removed` and `Deceased` are excluded. `Flown` and `nofly` are included.
- A view row with no `doc` is skipped. A second emit of the same guardian does not duplicate the cell row.

`test/reports.test.js` (new routes):

- `GET /reports` returns `flight-packet` for a user whose permissions include `exports:read`, and returns it when `permissions` is empty (local gate). No fetch.
- `GET /reports/no-such` is 404 and does not fetch.
- Missing or array `flightId` is 400 and does not fetch. An unsafe id is 400 `Invalid document id`.
- Flight 404 and a non-flight document match the existing messages.
- Happy path: the only reads are the flight GET and `flight_pairings`. Decoded params are `startkey=[name]`, `endkey=[name, {}]`, `include_docs=true`. The test fails the request if any fetch hits `_find`, another view, or an `endkey` of `[name + '\ufff0']`. A person on `name + "-B"` is not in the body.
- Two view pages are both read before the response.
- A non-OK view is 500. `DatabaseSessionError` is 503.
- `visibleReports` omits a definition whose permission is not held, and `GET` of that id is 403 with `requiredPermission`. This uses a definition passed into the helper, not a second registered report.

`test/route_permissions.test.js` and `test/swagger-specs.test.js` (extend):

- The router matrix already requires every `ROUTE_PERMISSIONS` entry to be mounted with authenticate then `requirePermission`. Add a focused case: READ passes on both routes, and a MEDICAL-only user gets `403` with `requiredPermission: "exports:read"`.
- Both operations exist with `x-required-permission: exports:read` and the status codes in Section 2.4. `ReportCatalog` and `ReportResult` are loaded. `Flight.stops` is an optional object with `alpha` and `bravo` string arrays.
- Leave the existing `specs.info.version === '2.1.0'` assertion as it is.

`test/design-doc-guard.test.js`: no change. The route's view string is `flight_pairings`, which the guard already requires. Adding any other view name fails that guard until the design folder has it, which this feature must not do.

Manual check before merge, against `sshf-db-dev`: one flight with `stops.alpha` set, an Alpha4 veteran/guardian pair, one unpaired guardian, and one Medical Team guardian. Compare the JSON with the Nov 7 Alpha Green layout (color label, stop headers, blank driver, blank roll-call cells, crew footer). This is a dev-database check.

---

## 9. Version

`2.1.0` is on `main` and is not released. [package.json](../package.json)
and [swagger/swagger.js](../swagger/swagger.js) `info.version` are both
`2.1.0`. `package-lock.json` matches. The newest GitHub release is
`v2.0.0` (2026-11-18). `2.1.0` was set in the waitlist-ordering change and
has no tag yet.

This feature ships inside `2.1.0`. No bump. The three-file version pattern
from PR #147 (`package.json`, `package-lock.json`, `swagger/swagger.js`)
is not touched. The OpenAPI assertion that pins `2.1.0` stays.

---

## 10. Decisions

Steve decided these. The tests in Section 8 pin them.

1. **DECIDED. Bus Captain in the header.** `meta.busCaptain` is the `First Last` of every guardian on that bus whose `crew.crew_position` is `Bus Captain`, sorted by last name, joined with `", "`. It is `""` when there is none. Those guardians are not in the crew section.
2. **DECIDED. Roll-call columns.** One blank roster column per stop, header = the stop label, every cell `""`. Nothing is stored. The fixed `$` column in front of those columns is the driver tip, not a stop (Section 4).
3. **DECIDED. Return time.** `meta.returnTime` is always `""`. It is a blank line, not a column and not stored.
4. **DECIDED. Unpaired guardians.** They follow the paired rows, with `kind: "unpaired"` and blank veteran columns. The API emits no spacer row.
5. **DECIDED. Crew footer.** The footer prints `crew.crew_position` as stored, in `VALID_CREW_POSITIONS` order, then any legacy value. The Nov 7 sheet shows phrases such as "Medical Lead" and "VIP Photo"; those print only when that is the stored string. There is no alias table. A crew guardian keeps their roster row and also appears in the footer, except a Bus Captain, who is only in the header.
6. **DECIDED. Display codes.** `utils/report_labels.js`, next to `busLabel`, holds three frozen tables and three functions. The UI does not remap.

   | Stored `vet_type` | Cell |
   |---|---|
   | Vietnam | VN |
   | Korea | K |
   | Cold War | CW |
   | Gulf War | GW |
   | anything else, including WWII, Afghanistan, Iraq, Other | the stored value |

   | Stored `service.branch` | Cell |
   |---|---|
   | Army | A |
   | Air Force | AF |
   | Navy | N |
   | Marines | M |
   | Coast Guard | CG |
   | anything else, including Unknown | the stored value |

   | Stored `medical.level` | Cell |
   |---|---|
   | `1`, `2`, `3`, `4` | `1.0`, `2.0`, `3.0`, `4.0` |
   | `3.5` | `3.5` |
   | empty | `""` |
   | any other number | that number with one decimal |
   | any other non-numeric string | the stored value |

7. **DECIDED. Cell phone.** `address.phone_mbl` only. No fallback to `phone_day` or `phone_eve`. A missing number is `""`.
8. **DECIDED. Who is included.** Every Veteran and Guardian on that colored bus, except `Removed` and `Deceased`, including `nofly` and `Flown`. By print time everyone has a bus. `None` or an unrecognized bus is an edge case: no section. An empty result is `200` with `"sections": []` and `"warnings": []`.
9. **DECIDED. Cross-bus pairing is a validation error, and the report still renders.** Same-bus pairs share a row. A guardian on a different bus is shown on their own bus with blank partner columns. Each affected row has a `warning` string, and the response has one copy of that string in `warnings` for the banner. The comparison is `FlightDetailPair.checkBusMismatch` (Section 5.3). A paired guardian who is not on the flight leaves blank partner columns and adds no warning.
10. **DECIDED. Omitting `stops` on PUT keeps the stored lists.** Sending `stops` replaces both arrays. `GET /flights` (the list) stays a summary and does not gain `stops`. Tests cover omit and replace (Section 8).
11. **DECIDED. Cell-list Notes.** `notes` is the guardian's `medical.experience`, printed as stored. A missing, empty, or non-string value is `""`. The Nov 7 cell tabs were hand-edited after export, so examples that do not match this property are expected. No new stored field. Tests cover a present value and a missing value (Section 8).

---

## 11. Future reports

Not in #170. The same registry can add them later. Each is one report id,
`exports:read`, param `flightId`, and one section.

| Report | Columns |
|---|---|
| Meal Needs | name, role, bus, dietary type |
| Email Addresses | name, email, bus |

Contact Sheet and Itinerary were on the same workbook and stay out of
scope until a later issue names them.

---

## 12. Sequence

1. Section 10 is decided. Nothing is left open.
2. On the implementation PR, write the Section 8 tests first and confirm they fail because the module or the route is absent.
3. Implement in the order: `busLabel` and `report_labels`, flight `stops` (including preserve-on-omit), the registry and the pure builder, the routes, then permissions, OpenAPI, `.c8rc.json`, README, and the authorization-plan row.
4. `npm test` and `node --check` on the changed `.js` files. No design-doc deploy.
5. The dev-database comparison in Section 8.
