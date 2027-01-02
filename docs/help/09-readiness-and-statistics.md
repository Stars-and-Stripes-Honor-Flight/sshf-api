---
title: Readiness status and flight statistics
slug: readiness-and-statistics
order: 9
routes: [/flights/details]
requires: records:read
guideVersion: 2.2.0
---

# Readiness status and flight statistics {#readiness-and-statistics}

## Status that speaks plain English {#status-that-speaks-plain-english}

On the flight roster, the **Readiness** column (Ops view) is a quick readiness glance for each pair:

* **Ready** (green) — nothing flagged
* **Issue chips** when something needs attention, such as:
* Bus mismatch / missing person
* No Guardian
* Vet or guardian not confirmed
* Medical form or medical level gaps
* Guardian training incomplete
* No bus assigned
* **Vet Missing Mail** — the guardian has finished training, but their veteran's mail call mail hasn't been marked received. It clears as soon as someone ticks **Mail Rcvd**. (It won't nag before the guardian is trained, or for veterans without a guardian.)

Also improved: anyone whose confirmation was never recorded counts as "not confirmed," so the status chip, the filters, and the little icon by the name always agree.

The summary tiles at the top of the flight (**Bus Mismatches**, **Unpaired**) and the **Issues** / **All** buttons (with the **Issue type** bar) show at a glance how many pairs need attention. Sort by **Readiness** to bring the "needs a poke" pairs to the top.

## Flight Statistics {#flight-statistics}

On a flight, open the **Stops & Stats** tab and expand **Flight Statistics** to see three breakdowns: **Flight Breakdown**, **Tour Breakdown**, and **Bus Breakdown**. Each one is a small table, and every row shows **Vets**, **Guardians**, **Crew**, and **Total**. **Crew** counts guardians who have a crew position, and **Total** is the same combined count you saw before. Bus rows keep their usual codes, like **Alpha1**. If anyone falls outside those groups, an **Other** column appears, and it only shows a number on rows where that count is above zero. A **None** row with anyone in it stays highlighted in red, so empty assignments don't hide in the noise. If the split isn't available for a row, that row just shows its total. The panel still remembers whether you left it open or closed for that flight during your session.
