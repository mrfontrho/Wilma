# Wilma

**W**illiams **I**nstant **L**ist & **M**aster **A**ssistant: an AI chief of staff for the Williams household. It reads a dedicated Gmail inbox and your family calendar, keeps a shared task list, and emails a "Wilma's Week Ahead" briefing every Sunday. Anyone in the family can use the task board in a web browser. Nobody needs a Claude account.

```
 School / travel / activity emails ──► household Gmail inbox
                                              │  (every 30 min)
                                              ▼
                             Google Apps Script  ──► Claude API (extracts tasks, events, decisions)
                              │         │      │
            tasks ◄───────────┘         │      └──► Weekly "Week Ahead" email (Sun 4pm)
   (Google Sheet)                       ▼
        ▲                     Household Google Calendar ──► syncs to Skylight
        │
 GitHub Pages task board (claim / complete / add) — shared by everyone
```

## What it does

| Job | When | What happens |
|---|---|---|
| `processInbox` | every 30 min | Reads new emails, including PDF attachments such as flyers and permission slips. It adds tasks, flags decisions, and puts dated events on the household calendar. |
| `scanCalendar` | daily at 6am | Looks 3 weeks ahead and creates prep tasks: buy a gift, RSVP, arrange a ride, pack. |
| `weeklyReport` | Sundays at 4pm | Emails an overview with decisions needed, key tasks (unclaimed ones flagged), a day-by-day schedule, conflicts, what's coming next, and what got done. |
| Task board | any time | Everyone sees the same list and can claim tasks ("I'll do it"), mark them done, take one over, add new ones, and see the next 2 weeks of the calendar. |

## Why Skylight is connected through Google Calendar

As far as I know, Skylight doesn't offer a public API. It does sync external calendars, so a **shared Google Calendar** acts as the bridge. The agent reads from and writes to that calendar, and Skylight shows it on the frame.

Skylight Plus also has a forward-an-email-to-your-Skylight import feature. You don't need it with this setup, because the agent already puts events on the synced calendar.

---

## Setup (about 30 minutes)

### 1. Create the household Google account
1. Create a new Gmail account just for Wilma. **Everything below runs under this account.** Keep its address out of this repo, which is public.
2. Give that address to the school, activities, airlines, and so on. You can also set up auto-forwarding from your personal inboxes (Gmail → Settings → Forwarding, or a filter that forwards school senders).

### 2. Create the shared calendar and connect Skylight
1. Sign in to Google Calendar as the household account. Create a calendar called **"Family"** (Other calendars → + → Create new calendar).
2. Under **Settings and sharing**, share it with each parent ("Make changes to events") and copy the **Calendar ID**.
3. In the Skylight app, go to Calendar → Sync calendars → Google, sign in as the household account, and select **Family**.
   - Already have a calendar synced to Skylight? Share that calendar with the household account (with edit rights) and use its ID instead.

### 3. Get a Claude API key
Create an API key at console.anthropic.com under Settings → API Keys. Add a small amount of credit and set a monthly spend limit. Typical use costs a few dollars a month at most.

### 4. Create the Apps Script project
1. Signed in as the household account, open https://script.google.com and create a **New project**. Name it "Wilma".
2. Replace the contents of `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs).
3. Go to Project Settings (gear icon), tick **Show "appsscript.json" manifest file**, then replace its contents with [`apps-script/appsscript.json`](apps-script/appsscript.json). **Change `timeZone`** to yours, e.g. `America/Chicago` or `America/Los_Angeles`.
4. Under Project Settings → **Script Properties**, add:

| Property | Example |
|---|---|
| `ANTHROPIC_API_KEY` | `sk-ant-...` |
| `ACCESS_CODE` | a family passcode, e.g. `maple-tree-42` |
| `CALENDAR_ID` | `abc123@group.calendar.google.com` |
| `REPORT_RECIPIENTS` | `mom@gmail.com,dad@gmail.com` |
| `HOUSEHOLD_CONTEXT` | `Kids: Emma (4th grade, Lincoln Elementary, Ms. Park), Leo (7th, Jefferson MS, soccer Tue/Thu). Parents: Sam and Alex. Grandma picks up Wednesdays.` |
| `BOARD_URL` | your GitHub Pages URL (step 6) |
| `AUTO_ADD_EVENTS` | `true` (or `false` to get "add to calendar" tasks instead) |
| `EXTRA_CALENDAR_IDS` | *(optional)* other calendars to read for conflicts, e.g. work calendars shared with the household account |

5. Pick **`setup`** in the function dropdown and click **Run**. Approve the permissions. Google will warn that the app is unverified, because it's your own script: click Advanced → Go to project.
   This creates the data spreadsheet and schedules the three jobs.
6. Run **`testClaude`** to check the API key works, then run **`processInbox`** once to see it work.

### 5. Deploy the API for the task board
1. Click **Deploy → New deployment → Web app**.
2. Set Execute as **Me** and Who has access **Anyone**. (The access code protects your data; see Security below.)
3. Copy the **Web app URL**. It ends in `/exec`.
4. After changing `Code.gs` later, go to Deploy → Manage deployments → Edit → Version: **New version**, so the URL stays the same.

### 6. Publish the task board on GitHub Pages
1. Push this folder to a GitHub repository.
2. Paste the Web app URL into `apiUrl` in [`docs/config.js`](docs/config.js) and set `householdName`.
3. In the repository, go to Settings → Pages → Source: *Deploy from a branch*, choose `main` and `/docs`.
4. Share the link (e.g. `https://yourname.github.io/household-chief-of-staff/`) and the access code with the family. On a phone, use "Add to Home Screen" to get an app-like icon.

---

## Using it
- **Board:** Each person enters their first name and the access code once. "I'll do it" claims a task so others know it's handled. "Done" closes it. "Take over" reassigns a task someone else claimed. The board refreshes every minute.
- **Weekly email:** Arrives Sunday at 4pm. To change the time, edit the trigger in `setup()` and re-run it.
- **Spreadsheet:** The "Wilma — Williams Household Data" sheet in the household account's Drive is the source of truth. You can edit it directly. The `Log` tab records who did what.
- **Tuning:** If it creates too many or too few tasks, add guidance to `HOUSEHOLD_CONTEXT`, e.g. "Ignore PTA fundraising emails" or "Always create a task for anything that costs money".

## Security notes
- Data is only returned when the request carries the correct `ACCESS_CODE`. Anyone with the code can read and change tasks, so treat it like a Wi-Fi password and change it in Script Properties if needed.
- The board's code is public on GitHub Pages, but it contains no data or secrets. The Claude API key never leaves Apps Script.
- The agent only *adds* calendar events. It never edits or deletes existing ones.
- Emails are sent to Claude for processing. Use the household inbox for household mail only.

## Limits & ideas for later
- Very long emails are trimmed to 30,000 characters. PDF attachments over 8 MB are skipped.
- Apps Script quotas (free Gmail account): ~20,000 web requests/day and 90 min/day of trigger runtime. That's plenty for a household.
- Possible next steps: SMS or push reminders for tasks due tomorrow, Google sign-in instead of a passcode, a "reply to the agent" email command ("add dentist Tuesday 3pm"), and recurring chores.
