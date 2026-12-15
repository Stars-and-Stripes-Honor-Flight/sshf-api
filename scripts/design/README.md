# CouchDB design document deploy

Design document sources live under `couchdb/design/basic/` (`_design/basic`) and `couchdb/design/hf-app-review/` (`_design/hf-app-review`, `new_apps` view). Each view is `views/<name>/map.js` with an optional `reduce.js`. `_design/basic` has no list functions; CSV exports are built in the API (`models/export_csv.js`). For both designs, a missing `lists/` folder is fine; an empty `lists/` folder is not.

The `match_by_last_name` and `match_by_phone` views (on both `basic` and `hf-app-review`) support duplicate detection for applications under review. **Apply the design documents first**, allow time for the CouchDB **indexes build** to finish, **then deploy the API** that queries those views.

For review application list paging and `GET /review/applications/counts`, deploy `--design hf-app-review` when `apps_by_status_type` and `apps_by_status_last_name` change. That updates the entire `_design/hf-app-review` document and rebuilds all hf-app-review view indexes; schedule off-hours when possible, wait for indexes to finish, then deploy the API.

For `GET /search` paging and phone search, deploy `--design basic` when `all_by_type_and_name`, `all_by_status_type_and_name`, `all_by_flight_type_and_name`, or `all_by_scope_and_phone` change. That updates the entire `_design/basic` document and rebuilds all basic view indexes; schedule off-hours when possible, wait for indexes to finish, then deploy the API.

For `GET /recent-activity` paging and filters, deploy `--design basic` when any of the five `admin_recent_*` map functions change (adds raw `last` to emitted values). That updates the entire `_design/basic` document and rebuilds all basic view indexes (24 views); schedule off-hours when possible, wait for indexes to finish, then deploy the API.

For paging cleanup (issue #244), deploy the API that no longer queries the legacy phone prefilter view first (order is not critical). A dry run of `npm run deploy-design -- --design basic` should show only that one removed map. Apply off-hours with `--apply --env dev` (rebuilds the whole basic index of 23 views), wait for indexes to finish, smoke-test search and waitlist, then repeat on prd. Rolling the API back to before #241 requires that view to be present again.

For `GET /flights` seat counts (issue #242) and the `active_by_flight` person-type guard (`Veteran` / `Guardian` only), deploy `--design basic` (rebuilds the whole basic index of 24 views, so schedule off-hours when possible), wait for indexes to finish, then deploy the API.

When removing lists from a live `_design/basic`, deploy the API that formats CSVs in Node first, then run `npm run deploy-design -- --apply`. Dropping list keys from the design doc does not rebuild view indexes.

Deploy with:

```bash
npm run deploy-design
```

That is a **dry run** against `_design/basic` on dev (`DEV_DB_NAME`): it prints the diff and **nothing will be written**. To deploy the review design:

```bash
npm run deploy-design -- --design hf-app-review
npm run deploy-design -- --design hf-app-review --apply --env dev
npm run deploy-design -- --design hf-app-review --apply --env prd
```

`--design` accepts `basic` (default when omitted) or `hf-app-review`. `--apply` requires `--env dev` or `--env prd`.

## Target databases (`basic`)

- `--env dev` uses **`DEV_DB_NAME` only**
- `--env prd` uses **`PRD_DB_NAME` only**

The deploy script never reads DB_NAME and has no fallback to DB_NAME. Set both names in `.env`. They must be non-empty and must differ.

## Target databases (`hf-app-review`)

- `--env dev` uses **`DEV_REVIEW_DB_NAME` only**
- `--env prd` uses **`PRD_REVIEW_DB_NAME` only**

The deploy script never reads REVIEW_DB_NAME and has no fallback to REVIEW_DB_NAME, DEV_DB_NAME, or PRD_DB_NAME. `DEV_REVIEW_DB_NAME` and `PRD_REVIEW_DB_NAME` must be non-empty, must differ, and must be set for deploy. Connection settings use `REVIEW_DB_URL`, `REVIEW_DB_USER`, and `REVIEW_DB_PASS`, which default to `DB_URL`, `DB_USER`, and `DB_PASS` when unset.

Production apply (`--env prd --apply`) asks you to type the **database name** to confirm (`Type the database name to confirm apply to production: `). There is no flag or environment variable to skip that prompt.

## Backups

Before a replace, the full live design document (including attachment bytes) is written under `maintenance-backups/` as `deploy-design-basic-<timestamp>.json` or `deploy-design-hf-app-review-<timestamp>.json`, using the same shape as maintenance runner backups.

## Editing views

After you change `map.js` or `reduce.js`, run a dry run, then apply when the diff looks right. **Changing a view rebuilds its index** in CouchDB; allow time for the index to catch up after deploy. The `waitlist_veterans` and `waitlist_veterans_active` views order veterans in four tiers (WWII, Korea, Vietnam, then all others by application date); deploying changes to those maps requires a full view reindex before flight loading or the Waitlist page reflect the new order.