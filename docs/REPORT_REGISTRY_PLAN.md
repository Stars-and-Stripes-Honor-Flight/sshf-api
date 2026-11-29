# Report registry and flight packet: implementation plan

Covers [#170 Report registry and flight packet report](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-api/issues/170).
The UI that renders PDF and CSV from this payload is
[sshf-ui #306](https://github.com/Stars-and-Stripes-Honor-Flight/sshf-ui/issues/306).

**Status:** proposed. The decisions are in [Section 10](#10-decisions). This
document is the plan. Endpoints, routes, models, tests, and the OpenAPI spec
are not changed in this PR. The JSON below is the contract the implementation
PR builds.

## Summary

| Piece | Behavior |
|---|---|
| Registry | A `reports/` module. Each report has `id`, `title`, typed `params`, a required permission, a CouchDB view source, and section column schemas. |
| `GET /reports` | Lists the reports the caller may run. No database call. |
| `GET /reports/{id}` | Runs one report. `flight-packet` takes query param `flightId` (the flight document `_id`). |
| Permission | `exports:read`, which already exists. READ, WRITE, and FULL hold it. MEDICAL and REVIEW do not. No new permission. |
| `busLabel()` | `Alpha4` → `Alpha Green`. Colors are Red, White, Blue, Green, Gold for 1–5, on Alpha and Bravo. |
| Flight `stops` | Optional `stops.alpha` and `stops.bravo`, ordered short labels, shared by every bus in that company. |
| `flight-packet` | One roster section, one cell-list section, and (when needed) one crew section per bus that has people. |
| Data | The flight document by `_id`, then one paged read of `_design/basic/_view/flight_pairings` with `include_docs=true`. No new view and no Mango. |
| Version | Ships inside the unreleased `2.1.0`. No version bump. |

Out of scope, from the issue: meal needs, contact sheet, email list, lanyards,
TSA, apparel, the dashboard, search, and AI. Also out of scope: changing the
existing `/exports/*` CSV routes, and relabeling buses on flight detail or
other responses. sshf-ui #306 calls that relabeling a follow-up.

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

`busLabel` is the shared helper the issue asks for. Report execution stays
in `reports/` because a report is not a Couch document model.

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
"stops": { "alpha": ["$", "IAD", "ANC"], "bravo": ["TBD", "MARINES"] }
```

Both arrays are ordered. Every Alpha bus on that flight shares `alpha`.
Every Bravo bus shares `bravo`. The labels are the roll-call column
headers, including a leading `$` when that is what the flight uses.

The constructor defaults a missing `stops` to `{ alpha: [], bravo: [] }`,
so `GET /flights/{id}` on an old document returns empty arrays. The field
is not required in [schemas/Flight.yaml](../schemas/Flight.yaml).

### 4.2 Validation

Enforced in `Flight.validate()` ([models/flight.js](../models/flight.js)).
`trimStringValues` already trims strings inside arrays
([utils/trim_strings.js](../utils/trim_strings.js)).

- `stops` is a plain object. `alpha` and `bravo` are the only keys.
- Each value is an array of at most **12** strings.
- After trim, each string is **1–24** characters and matches
  `^[A-Za-z0-9 $./&'-]+$`. That accepts the Nov 7 labels `$`, `IAD`,
  `L/K/V`, and `FDR/MLK`.
- Duplicate labels are allowed. Column identity is the index, not the text.
- A violation is the existing `400` with `Validation failed: ...`.
  Nothing is written.

### 4.3 Effect on GET, PUT, and history

`PUT /flights/{id}` builds `new Flight({ ...req.body })` and saves
`toJSON()` ([routes/flights.js](../routes/flights.js) `updateFlight`).
Fields the model does not know are dropped, so `stops` has to be in the
constructor, `validate()`, and `toJSON()` or a PUT will erase it.

PUT stays a full-document replace, same as `completed` and `capacity`
today. A body that omits `stops` stores `{ alpha: [], bravo: [] }`. The
flight edit form must send the arrays it loaded. There is no
preserve-on-omit path.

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
| Conflict | Veteran `vet_type` | Enum in [models/veteran.js](../models/veteran.js) `VET_TYPES`: WWII, Korea, Vietnam, Cold War, Gulf War, Afghanistan, Iraq, Other. Display codes are decision 6 |
| Branch | Veteran `service.branch` | Enum: Unknown, Army, Air Force, Navy, Marines, Coast Guard ([models/veteran.js](../models/veteran.js) `validate`). Display codes are decision 6 |
| Med level | Veteran `medical.level` | Enum `'1'`, `'2'`, `'3'`, `'3.5'`, `'4'`. Display is decision 6. This is the mobility number, not the guardian A–D training suffix |
| Veteran last / first | `name.last`, `name.first` | |
| Nickname | `name.nickname` | `veteranFirst` is `First (Nickname)` when nickname is non-empty, otherwise `First`. The issue states this |
| Guardian last / first | The paired guardian's `name.last` / `name.first` | Pairing key is the veteran's `guardian.id`. The view's `pairing` is that same id |
| Cell phone | Guardian `address.phone_mbl` | Decision 7. `phone_day` and `phone_eve` are not the cell column |
| Crew position | Guardian `crew.crew_position` | [models/guardian.js](../models/guardian.js) `VALID_CREW_POSITIONS`: `""`, Bus Captain, Tour Lead, Medical Team, PR, Fly Ahead, Photographer. Decision 5 |
| Flight date | Flight `flight_date` | `YYYY-MM-DD`. The UI formats it for the page header |
| Stops | Flight `stops.alpha` or `stops.bravo` | Chosen by the bus company |

Guardian `medical.level` is not the roster med level. Flight detail already
strips that A–D suffix off training and leaves `medical.level` as its own
field ([models/flight_detail.js](../models/flight_detail.js)
`stripMedicalLevelSuffix`).

### 5.3 Who is on a bus, and how a row is paired

Decision 8 picks the status filter. The recommended rule: include a
Veteran or Guardian whose `flight.bus` is that colored bus, whatever their
`flight.status`, except `Removed` and `Deceased`. Include `nofly`. A
person on `None` appears in no section.

Pairing, recommended in decision 9: the guardian named by
`veteran.guardian.id` shares the veteran's row only when that guardian
document is on the **same bus**. Otherwise the veteran row has blank
guardian columns, and the guardian is an unpaired row on their own bus.
A guardian paired with two veterans on the same bus produces two roster
rows and one cell-list row.

Sort roster rows by veteran last name, then veteran first name,
case-insensitive. Empty last names sort last. Unpaired guardians follow
the paired rows, sorted by guardian last name, then first name
(decision 4). The API does not emit blank spacer rows; the PDF inserts
the visual gap.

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
        "stops": ["$", "IAD", "ANC", "TBD", "MARINES", "L/K/V", "FDR/MLK"],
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
        { "id": "stop_1", "label": "$", "type": "string" }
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
          "stop_1": ""
        }
      ]
    }
  ]
}
```

Column `type` is `string` for every column in this report. Row values are
strings keyed by column id. `kind` is a roster-row property and is not a
column. Cell and crew rows have no `kind`.

Roster columns are the eight fixed columns above, then `stop_1`,
`stop_2`, … in the order of that company's stops. Each stop cell is `""`.
The API stores no roll-call marks. An empty stop list adds no columns.

`meta.busDriver` is always `""`. There is no driver field on the flight.
`meta.returnTime` is always `""`. `meta.busCaptain` is decision 1.

Cell section `cell:<bus>` columns: `seat`, `last`, `first`, `cellPhone`,
`notes`. One row per guardian on the bus, including paired guardians and
crew, sorted by last name then first name. `notes` is always `""`.

Crew section `crew:<bus>` columns: `position`, `last`, `first`.

### 5.5 What the Nov 7 worksheet shows that the issue text does not

The Alpha Red tab (names replaced with placeholders) has a header bus
captain, a roll-call grid whose headers are the stop labels, a blank
"Return time:" line, unpaired guardians under the paired rows, and a crew
footer. Decisions 1–5 say how the payload carries each of those. The UI
does the paper layout:

- Print `meta.busLabel`, `meta.flightDate` (formatted), `meta.stops`, and
  `meta.busCaptain` in the header. The words "Group:", "Color:", and
  "Roll call" are PDF labels, not API fields.
- Print a blank "Bus Driver Name:" line from `meta.busDriver`.
- Print a blank "Return time:" line from `meta.returnTime`.
- Render each `stop_N` column as an empty checkbox. Insert the blank row
  between `kind: "pair"` and `kind: "unpaired"` while drawing.
- CSV: one file per section, header row from `columns[].label`, data from
  the column ids. Do not write `kind` or `meta` as CSV columns. `meta` is
  the page header, not a data row.

The Alpha Red Cell tab was not available. The cell section uses the
issue's columns: seat, last, first, cell phone, notes.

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
| `utils/bus_label.js` | New |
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

`test/flight.test.js` (extend the model):

- Omitted `stops` becomes `{ alpha: [], bravo: [] }`, and `toJSON` writes it.
- Order is kept. `$`, `IAD`, `L/K/V`, and `FDR/MLK` pass. Padding is trimmed.
- 12 labels pass. 13 fails. 24 characters pass. 25 fails.
- Empty string, non-string item, non-array, extra key, and a non-object `stops` fail with `Validation failed`.
- A flight that was valid before this field still validates.

`test/flights.test.js` (extend the routes):

- `GET /flights/{id}` returns stored `stops`, and empty arrays when the stored doc has no `stops`.
- `PUT` persists `stops` and returns them. A body that omits `stops` stores empty arrays and does not keep the previous labels.
- Invalid `stops` is `400` and does not PUT to CouchDB.
- `GET /flights` (the list) has no `stops` key.
- Not-found and not-a-flight responses stay 404 and 400.

`test/flight_packet.test.js` (new, pure builder, no fetch):

- Sections only for buses that have people, in Alpha1–Bravo5 order. `None` and an unknown bus produce nothing.
- `meta.busLabel`, `company`, and `color` come from `busLabel`. `busDriver` and `returnTime` are `""`.
- A paired guardian on the same bus is on the veteran's row. Rows sort by veteran last, then first.
- `veteranFirst` is `VetFirst (Nickname)` with a nickname and `VetFirst` without.
- Conflict, branch, and med level use the decision 6 table, including `3.5` staying `3.5` and `1` becoming `1.0`.
- Unpaired guardians follow, with `kind: "unpaired"` and blank veteran columns. No spacer row is emitted.
- A guardian on a different bus is not on the veteran's row, and is unpaired on their own bus.
- Two veterans with one guardian: two roster rows, one cell row.
- Cell columns are seat, last, first, `phone_mbl`, and `notes: ""`. Crew and paired guardians are included. Sort is last, then first.
- Bus Captain is `meta.busCaptain` (`First Last`) and is not a crew row. Other positions use the stored string, in `VALID_CREW_POSITIONS` order.
- A Fly Ahead guardian with no veteran on the bus is both an unpaired roster row and a crew row.
- `stops.alpha` becomes `stop_1`… columns on an Alpha roster only, every cell `""`. A Bravo bus uses `stops.bravo`. Empty stops add no columns.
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

Each one is open. The recommendation is what the tests in Section 8 pin,
unless a maintainer changes it before the tests are written.

1. **Bus Captain in the header.** The worksheet prints a name; the issue text does not. Recommend `meta.busCaptain` is the `First Last` of every guardian on that bus whose `crew.crew_position` is `Bus Captain`, sorted by last name, joined with `", "`. It is `""` when there is none. Those guardians are not repeated in the crew section.
2. **Roll-call columns.** The worksheet has one blank checkbox column per stop, with the stop label (the first is often `$`) as the header. Recommend one roster column `stop_1`, `stop_2`, … per entry of that company's `stops`, `type: "string"`, every cell `""`. The API does not store check marks. The UI draws the "Roll call" label and the boxes.
3. **Return time.** The worksheet has a blank "Return time:" line. Recommend `meta.returnTime` is always `""`. It is not a column and it is not stored.
4. **Unpaired guardians.** The worksheet lists them under the paired rows (for example fly-ahead staff), with only the guardian name filled. Recommend roster rows with `kind: "pair"` first, then `kind: "unpaired"`, veteran columns `""`. The API emits no blank spacer row.
5. **Crew footer labels.** The worksheet footer shows "Medical Lead", "PR", "Tour Lead", and "VIP Photo". The stored enum is Bus Captain, Tour Lead, Medical Team, PR, Fly Ahead, Photographer. Recommend the crew section prints `crew.crew_position` verbatim, in that enum order, then any legacy value that is not in the enum. No alias table: Medical Team stays "Medical Team", Photographer stays "Photographer". A guardian with a crew position still occupies their roster row (paired or unpaired) and also appears in the footer, except a Bus Captain, who is only in `meta.busCaptain`.
6. **Conflict, branch, and med-level display.** The documents store `Vietnam`, `Army`, and `"1"`. The worksheet shows `VN`, `A` / `AF` / `N`, and `1.0` / `3.5`. Recommend the report applies this map and the UI does not:

   | Stored `vet_type` | Cell |
   |---|---|
   | WWII | WWII |
   | Korea | K |
   | Vietnam | VN |
   | Cold War | CW |
   | Gulf War | GW |
   | Afghanistan | AFG |
   | Iraq | IRQ |
   | Other | O |

   | Stored `service.branch` | Cell |
   |---|---|
   | Army | A |
   | Air Force | AF |
   | Navy | N |
   | Marines | M |
   | Coast Guard | CG |
   | Unknown or empty | `""` |

   | Stored `medical.level` | Cell |
   |---|---|
   | `1`, `2`, `3`, `4` | `1.0`, `2.0`, `3.0`, `4.0` |
   | `3.5` | `3.5` |
   | empty | `""` |

   The worksheet sample only shows Vietnam and Army / Air Force / Navy. Marines (`M`), Coast Guard (`CG`), and the era codes other than `VN` need confirmation. An unknown stored value becomes `""`.
7. **Cell phone.** Recommend `address.phone_mbl` only. No fallback to `phone_day` or `phone_eve`. A missing number is `""`.
8. **Who is included.** Recommend every Veteran and Guardian on that colored bus, in any `flight.status` except `Removed` and `Deceased`, including `nofly` and `Flown`. `bus` of `None` or any value `busLabel` does not recognize produces no section. A flight that then has no sections is `200` with `"sections": []`.
9. **Pairing across buses.** Recommend same-bus pairing only. The guardian id is `veteran.guardian.id`. When that guardian is on a different bus, the veteran row has blank guardian columns and the guardian is `kind: "unpaired"` on their own bus. Flight detail already flags a bus mismatch; this report does not add a mismatch field.
10. **Stops on the flight list, and a PUT that omits them.** Recommend `GET /flights` stays a summary without `stops`. `GET` and `PUT /flights/{id}` round-trip `stops`. PUT remains a full-document replace: a body that omits `stops` stores two empty arrays. The edit form has to send the labels it loaded.

---

## 11. Sequence

1. A maintainer approves this plan and settles Section 10. The display maps in decision 6 are the ones most likely to change.
2. On the implementation PR, write the Section 8 tests first and confirm they fail because the module or the route is absent.
3. Implement in the order: `busLabel`, flight `stops`, the registry and the pure builder, the routes, then permissions, OpenAPI, `.c8rc.json`, README, and the authorization-plan row.
4. `npm test` and `node --check` on the changed `.js` files. No design-doc deploy.
5. The dev-database comparison in Section 8.
