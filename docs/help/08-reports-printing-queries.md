---
title: Reports, printing and queries
slug: reports-printing-queries
order: 8
routes: [/reports, /query]
requires: exports:read
guideVersion: 2.2.0
---

# Reports, printing and queries {#reports-printing-queries}

## Reports {#reports}

The exports moved into **Reports** in the left menu. The three CSV exports—**Flight Roster**, **Call Center Follow-up**, and **Tour Lead**—are listed there with a **CSV** badge, next to the new **Flight Packet** with a **PDF** badge. *Pick a report, set only the options it needs, then export.*

1. Click **Reports**, then choose a **Report**. The list is grouped, and each report shows whether it makes a **PDF** or a **CSV**:
    * **Flight Day** — **Flight Packet** (PDF) and **Tour Lead** (CSV)
    * **Rosters** — **Flight Roster** (CSV)
    * **Call Center** — **Call Center Follow-up** (CSV)
2. Pick the **Flight**. It starts on the next upcoming flight; for a past flight, pick it from the list.
3. For **Flight Roster**, choose **Include: All, Veterans,** or **Guardians**.
4. Click **Export PDF** or **Export CSV**. A PDF opens in a new tab; a CSV lands where your browser saves downloads.

![The Report list is grouped into Flight Day, Rosters, and Call Center, with a PDF or CSV badge on each.](img/45-reports-picker.png)

![Flight Packet selected: pick the Flight, then click Export PDF.](img/46-reports-flight-packet.png)

![Flight Roster adds the Include choice (All / Veterans / Guardians) and Export CSV.](img/49-reports-roster-include.png)

Need something the list doesn't cover? There's a link right below: **Need something custom? Ad-hoc Query**.

You can also export from a flight's page using the download menu (same roster / call center / tour lead options)—no need to leave the flight. Spreadsheet people: rejoice. Phone people: the download still lands where your browser saves files—same as any other download. CSV downloads now play it safe with spreadsheets: a cell that starts with =, +, -, or @ gets a small apostrophe in front so Excel or Sheets can't mistake it for a formula.

## Flight packet (flight-day paperwork) {#flight-packet-flight-day-paperwork}

For each colored bus on a flight, the Flight packet prints:

* **A roster page** — conflict, branch, seat, medical level, the veteran, the guardian, and a roll-call box for each of the tour's **Stops** [Section 4](/help/flights-and-roster#flights-and-roster). If a veteran and guardian are on different buses, the page marks it. A line for the driver's name and return time is there for pen.
* **A cell-phone page** — seat, guardian name, **Cell number**, and **Notes**.
* **A crew list** at the bottom of the roster, with each person's position.

Get it from **Reports → Flight Packet → Export PDF**, or with the **Flight packet** button beside **Print guardian list** in the flight header (everyone who can open Reports sees it). It works on completed flights too. If no one on the flight has a bus yet, the app says *"This flight has no bus data to include in the packet."* instead of printing blank pages.

![A bus roster page: date, bus color and captain, roll-call columns for each stop, and the crew list at the bottom.](img/47-flight-packet-roster.png)

![The cell-phone page for the same bus: Seat, Guardian Last, Guardian First, Cell number, and Notes.](img/48-flight-packet-cells.png)

## Print guardian list (check-in tables) {#print-guardian-list-check-in-tables}

Running a check-in table for last names M through T? Print exactly your slice of the alphabet.

1. Open the flight (click **Flights** in the left menu, then the flight).
2. At the top right of the flight header, click **Print guardian list**.
3. Pick **From** and **To** letters (say, **M** to **T**). The dialog tells you how many guardians are in that range.
4. Click **Print**. A landscape PDF opens, ready for your printer.

![Pick your letters; the dialog counts the guardians for you.](img/20-print-guardian-list-dialog.png)

What's on it: every guardian on the flight in that letter range, sorted by last name—**Name, Middle, Mobile, DOB, Training, Training notes, Waivers, See Medical, Mail Rcvd, Mail Adopt**, and a blank **Checked in** box for a good old-fashioned pen. Mail Rcvd and Mail Adopt come from the guardian's veteran (if a guardian has more than one veteran, the box is checked only when all of them have it).

![A printed guardian list, ready for the check-in table.](img/21-guardian-list-pdf.png)

**Good to know:** The printout always includes everyone in the range, no matter which roster filters you have on. It works on completed flights too, and anyone who can open the flight can print it.

## Ad-hoc Query: copy results as CSV {#ad-hoc-query-copy-results-as-csv}

For the data-curious: **Ad-hoc Query** (left menu) answers one-off questions the standard exports don't cover. Results show as **Cards** or **Raw JSON**—and a **Tabular Text** tab turns them into spreadsheet-ready rows.

1. Run your query, then choose the **Tabular Text** tab.
2. Pick **Comma-separated** or **Tab-separated** (tab pastes neatly into Google Sheets).
3. Click **Copy rows and header** to copy everything with the header row, and paste it into your sheet.
4. More results than fit on one page? Click **Next Page**, then **Copy rows only (no header)** and paste below what you already have. Repeat until you have it all.

![The Tabular Text tab, ready to copy into a spreadsheet.](img/31-adhoc-query-csv.png)

The columns stay the same from page to page (listing **fields** in your query keeps them fixed), and the page shows which **Page** you're on. If later pages turn up a field that wasn't in the first page, a short warning says so. Results come a page at a time on purpose—it keeps anyone from pulling the whole database in one click.
