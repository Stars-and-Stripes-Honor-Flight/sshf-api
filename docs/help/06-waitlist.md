---
title: Wait lists
slug: waitlist
order: 6
routes: [/waitlist]
requires: records:read
guideVersion: 2.2.0
---

# Wait lists {#waitlist}

**Waitlist** shows veterans and guardians waiting to be assigned.

Toggle between **Veterans** and **Guardians**. You can narrow the list with **Last name starts with**, and the **Conflict**, **Group**, and **Status** dropdowns; chips show what's filtering, and **Clear filters** clears them. A line like **Showing 1–4 of 4 veterans** tells you what's on screen. You'll see position on the list, name, age, city, application date, and—for veterans—conflict era, **Group**, and guardian pairing when present, plus **Notes**. Soft color chips help eras and future statuses stand out at a glance. The **Cold War** and **Gulf War** eras show as neutral gray chips.

## Moving through the list {#moving-through-the-list}

the list shows 100 people per page, with page controls at the **top and the bottom**, so you can move on without scrolling all the way down (or back up). If the list can't load, you'll see **Couldn't load the waitlist.** with a **Try again** button.

## Who comes first {#who-comes-first}

veterans move up the list in this order: **WWII** first, then **Korea**, then **Vietnam**, then everyone else (Cold War, Gulf War, Afghanistan, Iraq, and other). Within each group, the earliest application date comes first. The **position** number you see is that order, and **Add Veterans from Waitlist** fills seats in the same order. Accepting an application ([application review](/help/application-review#application-review)) is how new folks land here.

**Tip:** A veteran with no **War Era** recorded sorts with the WWII veterans at the top of the list. When you add or review a veteran, make sure **War Era** is filled in.

![The veteran waitlist: Last name starts with, the Veterans / Guardians toggle, the Conflict, Group, and Status dropdowns, page controls at the top right, and Activate Future Status.](img/08-waitlist-toolbar.png)

![At the bottom of the list: the 1–100 range and the next-page arrow.](img/40-waitlist-bottom-pager.png)

## Activate a Future status {#activate-a-future-status}

folks who asked to fly "next spring" or "next fall" wait with a **Future-Spring**, **Future-Fall**, or **Future-PostRestriction** status. When that time comes, a flight planner (Full role) can wake them all up at once:

1. On the **Waitlist**, click **Activate Future Status** at the top right.
2. In the **Activate Future Status** dialog, pick the **Future status** (Future-Spring, Future-Fall, or Future-PostRestriction). The dialog reminds you that this updates every matching record in the database—veterans and guardians—not just the Waitlist tab you're viewing. Click **Activate**.
3. A message tells you how many people are now **Active**—and names anyone who was already assigned to a flight, so you can double-check them.

This changes everyone with that status at once, so take a breath before you click. If a few records can't be updated, the message says how many; click **Activate** again to finish.

![The Activate Future Status dialog: pick the Future status, then click Activate.](img/27-waitlist-activate-dialog.png)
