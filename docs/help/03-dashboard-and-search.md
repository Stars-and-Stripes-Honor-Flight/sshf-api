---
title: Dashboard and search
slug: dashboard-and-search
order: 3
routes: [/dashboard, /search, /search-flights]
requires: records:read
guideVersion: 2.2.0
---

# Dashboard and search {#dashboard-and-search}

## The Dashboard {#the-dashboard}

Opening the app's main web address lands you on the **Dashboard**; after signing in (which drops you on **Veterans & Guardians** search), click **Dashboard** in the left menu, or the **logo** at the top of it, any time to go there. You'll see two things: a **Search** card, and below it the dashboard of live numbers. (Anyone who can read records sees both.)

* **Waitlist card** — veterans waiting right now, counted by war era (WWII, Korea, Vietnam, and so on), with a **Total**. Click it to open the Waitlist.
* **A card for each upcoming flight** — the flight's name and date, with progress bars for **Capacity**, **Confirmed**, **Seated**, **Veteran mail received**, **Guardian training complete**, **Crew training complete**, and **Medical forms**. The Capacity, Confirmed, and Seated bars are split by color into veterans, guardians, and crew, and the **Medical forms** bar is split into veterans, guardians, and crew as well. Click a card to open that flight. Flights that are already completed don't show here.
* The numbers are kept for up to a minute, so a change you just made may take a moment to show. No upcoming flights? You'll see **No upcoming flights**.

![The Dashboard: the Search card on top (with the Filter / Ask AI toggle), the Waitlist card by war era, and a progress card for each upcoming flight, now with a Medical forms bar.](img/32-home-dashboard.png)

## Search from the Dashboard (Filter) {#search-from-the-dashboard-filter}

The **Search** card on the Dashboard is for the bigger questions—"which Active veterans from Waukesha County still need a guardian?"—not just "where's Mrs. Smith?" It has two modes, chosen with the **Filter** / **Ask AI** toggle at the top right of the card. **Filter** is where you build a search yourself:

1. Type in the box (*Search veterans and guardians…*) and press **Enter**, or click **Search**. A few plain words work fine, such as a last name.
2. Narrow it down with a **filter**. Type **vet** or **guardian** to look at just one kind of record, or a label and a colon followed by a value—such as **status:Active**, **bus:Alpha Green**, **flight:** and a flight name, or **city:** and a city—and the app turns it into a removable chip. Or click **Add filter**, choose a field, how to compare it (is, is not, contains, before, after, between, is empty…), and a value.
3. Results appear below in two lists, **Veterans** and **Guardians**, each with flight, status, and bus. Click a name to open the record. Use **Previous** and **Next** to page through (25 at a time).
4. Click the **x** on any chip to remove it, or **Clear search** to start over.

![A Dashboard search with its filter chips and results, and the Search, Clear search, Add filter, Load Search, and Save Search buttons.](img/33-home-search-results.png)

![Add filter: pick a Field, then its Operator and value.](img/34-home-add-filter.png)

If you type a whole question into **Filter** mode (five words or more, with no filters yet), a **Try Ask AI with this question →** link appears under the box. Click it to have Ask AI read your question instead.

## Ask AI (plain-language search) {#ask-ai-plain-language-search}

Sometimes it's easier to just ask. Switch the toggle to **Ask AI**, type your question the way you'd say it, and click **Ask AI** (or press **Enter**).

1. The box suggests an example (*Active veterans assigned to a flight that have not received their apparel*). Under it, **Try:** offers two ready-made questions you can click to run.
2. The app reads your question and turns it into filters. A blue note explains what it searched for, shows **Asked:** with your question, and offers **Edit question** so you can reword it. The filters it chose appear as chips, just like the ones you'd build yourself.
3. Results appear below in the usual **Veterans** and **Guardians** lists. You can remove a chip, add more filters with **Add filter**, or save the search with **Save Search**, just as in Filter mode.
4. If part of your question couldn't be turned into a filter, a yellow note says **Some parts of your question could not be turned into filters:** and lists what was left out. Check the results, or click **Run with these filters** to run just the filters it did find.
5. If Ask AI can't answer, a message says why and offers **Switch to Filter**, so you can build the search yourself.

**Tip:** Ask AI is for finding people, not for looking up private details—please don't type Social Security numbers or other sensitive information into it.

![Ask AI selected: the box suggests an example, and Try: offers two ready-made questions.](img/58-ask-ai-empty.png)

![An Ask AI result: the blue note explains the search, shows Asked: and Edit question, and the chosen filters appear as chips above the results.](img/59-ask-ai-result.png)

![When part of a question could not be turned into filters, a yellow note lists what was left out and offers Run with these filters.](img/60-ask-ai-partial.png)

**Save the searches you use a lot.** After a search shows results, click **Save Search** and give it a name. **Load Search** brings it back; the little trash can next to a saved search deletes it (you'll be asked first). Saved searches live in your own browser, so they're yours alone—and the app starts you off with four examples to copy the idea: *Active veterans without a flight*, *Active WWII & Korea veterans without a flight*, *Active veterans without a guardian*, and *Active guardians not yet paired*. Your last search is remembered for as long as your browser session lasts, so you can open a record and come back to the Dashboard where you left off.

![Load Search lists your saved searches; four examples come ready-made.](img/35-home-load-search.png)

Curious how a search is built? If **Ad-hoc Query** is available to you, click **Show query** under the results to see it there [Section 8](/help/reports-printing-queries#reports-printing-queries). If the app can't run a saved search because a field has changed, it says **This saved search needs update**—click **Edit** and adjust it.

## Veterans & Guardians (search by last name or phone) {#veterans-guardians-search-by-last-name-or-phone}

From the left menu, click **Veterans & Guardians**. At the top is one friendly box:

*Search by last name or phone*

Type a few letters of a last name, or digits of a phone number—the app can tell which you mean. Results update as you type. Next to the box are two dropdowns:

* **Status** (Active is the starting choice; also Flown, Deceased, Removed, Future-Spring / Fall / PostRestriction, Copied, or All)
* **Flight** (**All flights** or one flight, once flights are loaded)

Under the box, a count like **25 results** shows how many people match, along with **Clear all** once you've typed or filtered something. Tap or click a row to open that person's record. On a phone, results show as cards instead of a wide table—same information, less squinting, and the dropdowns tuck behind a **Filters** button.

Team members with the Write role also see **+ New Veteran** and **+ New Guardian** buttons at the top right for starting a new record.

![Veterans & Guardians: one search box, the Status and Flight dropdowns, the results count, and the + New Veteran / + New Guardian buttons.](img/36-search-toolbar.png)

![A last-name search: the letters that matched are in bold, with the results count and Clear all under the box. Type the digits of a phone number into the same box to search by phone instead.](img/37-phone-search.png)

## Exact and similar matches {#exact-and-similar-matches}

if your name doesn't match exactly, the search also shows close spellings, so a small typo or a different spelling doesn't hide the person you're looking for. The letters that matched are shown in **bold**. When there are similar matches, the count reads like **3 exact · 2 similar matches**, and an **Exact only** button hides the similar ones. Similar matches are listed under a **Similar matches (N)** line, and each one carries a small **Similar** chip. If nothing matches exactly, a note says *No exact matches for '…' — showing N similar matches*.

**Names with spaces.** "Le Roy" is found whether you type "Le Roy", "le roy", or "LeRoy". Apostrophes and periods are forgiven too.

Looking for a flight by name rather than a person? Click **Flights** in the left menu [Section 4](/help/flights-and-roster#flights-and-roster).
