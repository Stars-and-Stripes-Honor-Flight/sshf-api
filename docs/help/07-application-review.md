---
title: Application review
slug: application-review
order: 7
routes: [/review/applications]
requires: applications:review
guideVersion: 2.2.0
---

# Application review {#application-review}

Every veteran's and guardian's journey with us starts with an application. This area is where reviewers look over incoming online applications, tidy up any typos, and—when everything looks right—accept them into our records with one click. *You'll see it if you have the **Review** role.*

## The review queue {#the-review-queue}

From the left menu: **Application Review**.

* **Status tabs:** **New, Hold, Accepted, Rejected,** and **Trash** (opens on New)
* **Type** filter: all, veteran, or guardian applications—plus a running count
* A list showing **Name, Type, City, App date, Status, Pairing / notes,** and **Email**, with a color chip for each status

Click any row to open that application.

## Reviewing one application {#reviewing-one-application}

The **Review application** page shows the application type, its status, and when it was submitted, with a **Back to queue** button. Below that are plain sections you can correct:

| Section | What's in it |
| :---- | :---- |
| **Applicant** | Name, nickname, birth date (with the age shown once the date is valid), gender, shirt size |
| **Address & contact** | Street, city, county, state, ZIP, phones, email |
| **Emergency contact** | Name, phone, email |
| **Service & preferences** *(veterans)* | War era, branch, service dates, rank, guardian preferences, wheelchair, oxygen |
| **Veteran preference** *(guardians)* | Notes about which veteran they'd like to accompany |
| **Status note** | Why it's on hold, rejected, and so on |

![The top of a veteran application: the Possible duplicates found box and the Applicant fields.](img/02-review-form-veteran-top.png)

## Possible duplicates {#possible-duplicates}

Before you accept anyone, the app quietly checks whether this person might already be in our records. When you open an application that's **New** or on **Hold**, it looks through the logistics records and the review queue for people who match by last name and phone number. If it finds any, a yellow **Possible duplicates found** box appears near the top. Each line shows the name (click to open it), whether it's a **Veteran** or **Guardian**, where it was found (**Logistics** or **Review queue**), a **Score** (higher means a closer match), and the reasons, such as a matching phone. An **Other type** note means a veteran application matches a guardian (or the other way around). Close the box with its **x** when you've looked—nothing is ever blocked because of a match. Accepted, Rejected, and Trash applications don't run the check. If the check itself can't run, a note says so; you can still review the application.

![Possible duplicates found: each line shows the match, its type, where it was found, its Score, and the reasons.](img/41-review-possible-duplicates.png)

## The buttons at the bottom {#the-buttons-at-the-bottom}

* **Save corrections** — saves your fixes without changing the status.
* **Accept into logistics** (green) — copies the application into our records as a new veteran or guardian, ready for the waitlist. A confirmation box comes first; it mentions any possible duplicate and any follow-up fields still empty, and unsaved corrections are saved before it goes through.
* **Hold**, **Reject**, **Trash**, **Mark New** — move it between tabs. The Status note goes along with the change. **Reject** and **Trash** ask you to confirm first, and **Reject** needs a Status note—*"A reason is required. Enter a status note before rejecting."*
* **Unsaved corrections?** If you've typed fixes and then change the status, a box asks what to do: **Cancel**, **Discard corrections**, or **Save corrections & set status**.

![The Status note and the buttons at the bottom: Save corrections, Accept into logistics, and Hold / Reject / Trash.](img/03-review-form-buttons.png)

![The Accept into logistics confirmation mentions any possible duplicate.](img/42-review-accept-dialog.png)

![Reject needs a Status note first.](img/43-review-reject-dialog.png)

![Unsaved corrections: Cancel, Discard corrections, or Save corrections & set status.](img/44-review-unsaved-corrections.png)

**After you accept,** you'll see **"Application saved to waitlist (logistics database)."** The status becomes **Accepted**, and an **Open logistics record** link jumps straight to the new record.

![An accepted application: the Accepted chip and the Open logistics record link.](img/04-review-accepted.png)

**Accepting again?** Spotted a fix after accepting? Correct it and click **Re-sync to logistics** (the green button's new name once an application is accepted)—the app asks you to confirm, then updates the record it created. But if someone has already edited that record since, you'll see *"Could not save to waitlist. The logistics record was already modified since the last accept."* That's the app protecting their work; make your change on the record itself (via **Open logistics record**).

**Tip:** Use **Hold** with a Status note ("waiting on DD-214", "left voicemail") so the next reviewer knows exactly where things stand.
