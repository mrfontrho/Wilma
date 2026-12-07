# Wilma

**W**illiams **I**nstant **L**ist & **M**aster **A**ssistant: a personal AI chief of staff.

Wilma keeps your to-do list, watches your calendar, and briefs you every morning in the app and every Sunday by email. You forward or CC her emails; she turns them into tasks, follow-ups and calendar events. A simple web board, which works well on a phone, lets you see and manage everything.

```
 Emails you forward / CC / write ──► Wilma's Gmail inbox
                                          │  (every 30 min)
                                          ▼
                         Google Apps Script ──► Claude API (tasks, follow-ups, events)
                          │        │      │
     tasks ◄──────────────┘        │      ├──► ☀️ Daily briefing (in the app)
 (Google Sheet)                    ▼      └──► 🗓️ Week Ahead review (Sunday 4pm)
      ▲                 Your Google Calendar ──► syncs to Skylight
      │
 Web board (GitHub Pages): Today · Upcoming · Waiting · Done · Calendar
```

## What it does

| Job | When | What happens |
|---|---|---|
| `processInbox` | every 30 min | Reads new mail in Wilma's inbox, including PDF attachments and photos of fliers. It creates tasks, "waiting on" follow-ups, and calendar events. A note you add when forwarding ("remind me Friday", "waiting on this") is treated as an instruction. |
| `scanCalendar` | daily, before the briefing | Looks 3 weeks ahead and adds prep tasks: meeting prep, packing, gifts, bookings, RSVPs. |
| `dailyBriefing` | every morning (6am by default) | Prepares your briefing (headline, top 3, schedule heads-ups, focus blocks, follow-ups) and shows it at the top of the board's **Today** tab. Tap **Refresh** on the board to regenerate it any time. |
| `weeklyReview` | Sundays at 4pm | **Week ahead** in the app (tile + notification): priorities, decisions, a day-by-day plan with how busy each day is, follow-ups, last week's wins, and stale tasks with one-tap **Keep / Defer / Drop** (Undo available). Optional email copy in Settings. Also runs the weekly tidy-up and backup. |
| `eveningPrep` | every evening (8pm default) | Prepares tomorrow: what to wear, bag checklist, first commitment and leave time; sends one notification. |
| `checkReminders` | every 5 min | Sends push notifications for tasks and events: before each timed event (15 minutes by default, `REMINDER_MINUTES`), at a timed task's time, and whatever you chose per task or event (see **Notifications per item**). |
| Board | any time | Quick-add tasks; star tasks for **Today**; snooze to tomorrow or next week; mark something as **Waiting** on someone; change due dates; tick tasks off. |
| Calendar | any time | On the board's Calendar tab: **+ Event** to add; tap an event (also in Today's schedule) to edit or delete it. Changes sync to Skylight. |

## Finding things
- **Search** (magnifier in the header) looks across tasks (open and completed), your calendar (6 months back to a year ahead), memory, trips (including confirmation numbers), maintenance and archived tasks.
- **Calendar → Month** shows a month grid with dots on busy days; tap a day to see its events, and use ‹ › to change month.
- **Ask Wilma history:** your conversations are kept on this device. Tap **History** under a reply to scroll back; **Close** hides the current reply.
- **Offline:** completing, snoozing, editing or adding tasks without signal is saved on the phone and synced automatically when you're back online. The home screen shows your last saved copy.
- **Help & tips:** at the bottom of the home screen and in Settings.

## Backups and calendar health
- Every Sunday Wilma copies Tasks, Memory, Wardrobe (older data from the retired outfit feature), Trips and Decisions into dated tabs of a **"Wilma — Backups"** spreadsheet in her Drive, keeping 6 weeks (link and last backup date in ⚙ Settings). To restore, copy the rows you need back into the main data sheet.
- The status light warns if Wilma loses access to your calendar (for example if sharing was removed), since events would then stop reaching Skylight. Wilma can't see inside Skylight itself; if events don't appear on the frame while the light is normal, re-select the calendar in the Skylight app's sync settings.

## 💬 Text suggestions
When a task or reminder involves someone you'd normally text (birthday or anniversary wishes, a thank-you after dinner, congratulations, checking in, confirming plans, good luck), Wilma drafts the message in your voice and sends you a push notification at a socially sensible time (birthdays mid-morning on the day, thank-yous the next morning, confirmations the afternoon before; never in quiet hours).
- Tap the notification (or **Open** on the Today screen's "Texts to send" card, or **💬 Text …** on the task) to see the draft. Edit it, or tap **Shorter / Warmer / Funnier / More formal**.
- **📱 Send via Messages** opens your texting app with the number and message filled in; you just press send. Wilma marks it sent and completes the related task (Undo available). **Share…** sends it via WhatsApp or another app; **In 1 hour** reminds you later; **Dismiss** drops it.
- **Contacts:** tap **👤 Choose contact** to pick from your phone's contacts (only that one number is shared with Wilma), or type the number. With "Remember this number" ticked, Wilma fills it in next time. Numbers live in the "Contacts" tab of Wilma's data sheet.
- Turn it off in ⚙ Settings → "Suggest texts to send". Each check costs about 1–2¢ (on the Balanced model) and runs only when new tasks or birthdays come up.

## Welcome screen
When you start Wilma fresh (from the app icon, after it was closed) an animated welcome screen appears: spinning rings, the W drawing itself, your greeting and a live summary ("2 to do today · 58° overcast · Next: Haircut"). **Tap anywhere** to go to the home screen. It's skipped when you open Wilma from a notification, a share or a home-screen shortcut, and devices that haven't entered the access code see the access-code screen first. If you leave Wilma open and come back, even if the phone reloaded it in the background, there's no welcome screen: you return to the screen and scroll position you left. Closing the app (swiping it away) and opening it again shows the welcome screen and starts on home.

## Quick gestures
- **Swipe a task right** to complete it, **left** to snooze it until tomorrow.
- **Undo** appears for a few seconds after completing, snoozing or deleting a task, or deleting an event.
- **Home-screen shortcuts:** long-press the installed Wilma icon for **Ask Wilma** (opens ready to type), **Tomorrow**, **Weather & wear** and **Calendar**. If they don't appear, remove and reinstall the app once.

## Talking to Wilma
- **Ask or tell Wilma** (the box at the top of the board): plain language such as "move the dentist to Friday at 3", "what does next week look like?", "remind me to call Mom Sunday", or "make the water bill repeat monthly". Tap 🎙 to speak (Chrome on Android).
- The **home screen** opens with a **live day dial**: the outer arc fills as the day passes, the inner green arc shows how much of today's list is done, and the center shows the temperature. The dial turns amber if something needs attention (tap it). Next to it: greeting and your next event.
- Below it, one card combines **today's briefing headline, your top task (tick it off right there) and the weather with what to wear** (today's category and flags).
- **Tiles appear only when something needs you** (texts to send, decisions, the evening wind-down, the week ahead, a trip within a week, a birthday within 3 days, maintenance due). Everything else is in a compact list underneath. Tap anything to open it; **‹ Home** or the back gesture returns.
- **Pull down** at the top of any screen to refresh.
- **Tasks are minimal:** a circle, the title, and one detail line. **Tap a task** to see details and actions; swipe right to complete, left to snooze.
- **＋** opens the manual task form, which also has a **Repeat** option.
- **Share to Wilma:** once Wilma is installed as an app, choose Wilma in any app's Share menu (photos of flyers, screenshots, links, PDFs). Add a note if you like, then send. A shared flier photo is read the same way as an emailed one, including the tags.
- **Notifications:** tap 🔔, then **Turn on**. You'll get alerts for the morning briefing, events (15 minutes before), new tasks from email, and problems that need attention. Messages from email processing are held overnight (10pm–7am by default).
- **Upcoming** lists everything still open: **Past due**, **Today**, then this week, later and someday (plus decisions and snoozed). Every task, open or done, has **Edit** (tap the task): title, details, date, time, notification, category, priority, repeat and waiting on. Each row shows when it will notify (🔔 3:45 PM, 🔔 8 AM, 🔔 6 PM day before).
- **Notifications per item:** every task and calendar event has a **Notify** choice.
  - Tasks: tap the task → **When…**. With a time: at the time, 5 min to 2 hours before, the evening before (6 PM), or don't notify. Without a time: don't notify (the default), the morning of the due date (8 AM, or when quiet hours end if later) or the evening before. The add form has the same choice. A 🔔 on the task shows it will notify.
  - Events: the **Notify** field in the event editor. Timed events default to 15 minutes before; all-day events notify only if you pick the morning of or the evening before. Saved on the event in Google Calendar (events Wilma can only read, and repeating events, use the default).
  - Ask Wilma and forwarded emails understand "remind me Friday" (a morning-of notification) and "remind me an hour before".
  - If a notification reaches no phone (for example the phone's sign-up for notifications expired), the status light turns amber and Settings says so. Each time the app opens it also checks that this phone is still signed up and signs it up again if needed.
- **Emails Wilma can't process** after 3 attempts get the Gmail label `wilma/skipped` (and a Log entry) instead of being retried forever. New replies in a conversation Wilma already handled are picked up.
- **Tidy-up:** every Sunday, finished tasks older than 120 days move to the sheet's `Archive` tab (maintenance history stays) and Log entries older than 180 days are removed, so Wilma stays fast.
- **Text size:** ⚙ → Text size (Normal / Large / Extra large), per device.
- **Status light:** "● online" next to the WILMA logo turns amber ("● attention") if something is wrong, such as Claude credit running out. Tap it to see why. Wilma also sends one email and notification per problem, at most every 12 hours.

## Weather & what to wear
Open the **Wear** tile and set your location (search for your town, or tap 📍 Here), your units, and whether you usually feel colder or warmer than most people. The screen shows current conditions, today by morning/afternoon/evening (forecast from **Open-Meteo**: free, no account or key), and a **What to wear** list: one row per day for the next 16 days.

**One tap per day.** Each row has three category icons and three flags:
- 🩳 **Shorts** · 🧥 **Light outerwear** · 🧣 **Bundle up** (one per day)
- ☀️ **Bright/sunny** · ☔ **Rainy** · ❄️ **Ice/snow**: set automatically only when the forecast warrants it (most days have none). Tap a flag to add or remove it for that day; tap it back to return to the automatic flags.

**Wilma learns and projects.** A dashed icon is Wilma's guess; a solid one is your rating. Tap an icon to rate the day (tap the solid one again to clear it). From your ratings Wilma learns two feels-like temperatures (where shorts days start and where bundle-up days start) and re-projects every other day straight away, so the list always follows your latest edits. Recent ratings count more than old ones, and "I usually feel colder/warmer" sets the starting guess before you've rated anything. Open **Earlier days** to rate how the last few days actually felt. You can also tell Wilma: "today was a shorts day", "yesterday I needed to bundle up".

The day's category and flags appear on the home screen's Now card, in the morning briefing notification (e.g. "🧥 Light outerwear · 52°/38° · ☔"), on the Tomorrow screen and in Ask Wilma. No AI is used for any of this, so it costs nothing.

**Locations (personal, work, work from home):** under *Locations & preferences* add places such as Home, Office or a lake house, choose the days you're usually there, and add notes. The current-conditions card follows that day's locations (tap the chips at the top to change them for today); the What to wear list uses your first location.

## 🌙 Evening wind-down
Every evening (8pm by default; change it at the bottom of the **Tomorrow** screen) Wilma prepares tomorrow and sends one notification: "Tomorrow is handled". The Tomorrow screen shows:
- the shape of the day, your first commitment and roughly when to leave
- **what to wear** tomorrow (category and flags, tap to adjust), which also shapes the bag checklist (umbrella on rainy days, sunglasses on bright ones)
- a **🎒 bag checklist**, small things to do **tonight**, and what's **due tomorrow**
- a **🧠 brain dump** box: type everything on your mind and Wilma sorts it into tasks, events and memories

After 5pm the Tomorrow tile moves to the top of the home screen.

## 🧭 Decision assistant
Tasks marked **Decision** get a **🧭 Decide** button (and a **Decisions** tile appears while any are open). Wilma reads the original email and attachments and prepares a brief: the question, the deadline and where it comes from, 2–4 options with costs and pros/cons, the questions that actually decide it, what happens if you do nothing, and her recommendation with a confidence level. Tap **Choose…** and the decision closes and its follow-up tasks (register, pay, reply…) are created. Briefs are also prepared automatically, with a notification, when a decision is due within 5 days. About 3–5¢ per brief.

## 🔧 Maintenance autopilot
Open the **Maintenance** tile and answer a short questionnaire (home features, vehicles, pets, who needs checkups, region). Wilma builds a seasonally timed schedule of repeating tasks (filters, gutters, smoke alarms, car service, dental cleanings, vet visits…), spread out so it isn't overwhelming. The Maintenance screen shows what's next and **when you last did each item**; tap **Done** to log it and schedule the next. Ask Wilma "when did I last change the HVAC filter?" Far-off maintenance items stay off your Upcoming list until they're within two weeks.

## Memory
Wilma keeps a private memory in the "Memory" tab of her data sheet. Add to it by telling Wilma ("remember Leo's shoe size is 5", "Sam's birthday is Dec 15, he wants a smoker"), with **+ Remember** on the board's **Memory** tab, or by forwarding an email with "remember this". Ask later ("what's Leo's shoe size?").
- **Birthdays & anniversaries:** a notification and a "gift / card" task 10 days ahead, plus a reminder 3 days before and on the day. Add the birth year and Wilma knows the age.
- **Expiry dates** (passport, insurance, warranty): a renewal task and notification 60 days ahead, and again at 14 days.
- **People screen:** tap **People** on the home screen for everyone with a profile: search, birthdays coming up, and one-tap **Call** / **Text** for anyone with a phone number. Tap a name to open their profile.
- **People profiles:** everyone with a birthday or anniversary has a profile (existing ones were created automatically), and you can add anyone with **+ Person**. A profile holds their relationship, other names, birthday, anniversary, phone (Call / Text buttons), email and address, plus **Key facts**: short bullets you can tap to edit or × to delete. When new information about someone arrives (by email or by telling Wilma), it's merged into the bullets: "Shoe size 5" becomes "Shoe size 6" rather than adding a second bullet. **Tidy up** condenses a long list. Text-message drafts use the profile's phone number.
- **Profiles stay complete on their own:** notes saved under a person's name or one of their other names are added to their profile automatically, and text saved along with a birthday becomes a key fact. Notes that only *mention* someone show on their profile under **Notes that mention…** with **Add to profile**.
- **Older notes about people** (saved before profiles existed, like "Teacher Paul") are turned into profiles automatically within about 30 minutes of this update, by one small AI request. Under **Other memories**, **Make a profile** does it straight away for any group of notes.
- **Edit or correct a memory:** tap **Edit** on it on the Memory tab (or tap a "Coming up" date) to change the type, date, name or details, or to forget it. Tick **Year unknown** for a birthday when you only know the day. Or just tell Wilma: "Leo's birthday is actually March 3", "Sam's shoe size is now 6", "rename Mom to Linda". She updates the existing memory rather than adding a second one.
- Wilma uses memory when answering questions and writing briefings. Don't store passwords or bank details here.
- **Import birthdays from your contacts:** export your contacts as a file, then on the Memory tab tap **Import** and choose it. Wilma shows the birthdays and anniversaries she found, you choose which to import, and people already saved are skipped. The file is read on your phone and only names and dates are sent.
  - *Samsung Contacts:* ☰ → Manage contacts → Import or export contacts → Export → Internal storage (creates a `.vcf` file).
  - *Google Contacts* (contacts.google.com): select contacts → ⋮ → Export → vCard or Google CSV.
  - Re-import any time you add birthdays; duplicates are skipped.

## Trips
- **Getting to the airport:** for each trip with flights (or trains), Wilma adds a task due the day before you leave to book parking or reserve a ride, and one for the ride home, with a notification 24 hours before departure. Settings → Schedule → **Getting to the airport** sets whether you usually park, take an Uber/Lyft, or want neither. Legs with the same booking reference, and the return flight, always join the same trip.
- **Saved destinations:** keep a list of the places your trips are for (an office, plant, client site, family's house; not hotels, airports or rental counters) under Trips → **Saved destinations**: name, address, usual airport, work or personal, and notes. Pick one on a trip with **Destination** (or **+ New destination…**): the trip is named after it, it heads the trip's Places with Map/Directions, and a work destination sets the trip's purpose. A new trip flying into a destination's usual airport gets it automatically when it's the only one there; otherwise Wilma suggests them with one tap.
- **Parking or a ride:** each trip gets one task, "Book airport parking or a ride", covering the trip out and home. When you check it off, Wilma asks how you're getting there (parking, Uber/Lyft, someone driving you, something else) and tailors the rest of the trip: parking → "where did you park?" prompt and your spot on the way home; Uber/Lyft → no parking alerts, and "book your ride home" as your return flight lands; someone driving you → no parking alerts.
- **Where I parked:** type your spot (e.g. "West 5G") on the trip, or tell Wilma "I parked at West 5G". It shows on the trip and the home screen while you're away. If you haven't saved one, Wilma asks "Parked at the airport?" about 30 minutes after you'd expect to reach the airport (tap it to type the spot). On the way home she sends "🅿️ Your car: West 5G" 60 minutes before you'll need the car (about 20 minutes after your return flight lands). Both can be switched off in Settings → Automatic tasks & alerts.
- **Places:** each upcoming trip lists its key addresses with **Map** and **Directions** links to Google Maps: departure and arrival airports (or stations), the hotel, the rental car pickup, and any calendar event during the trip that has an address (an office, plant or venue). Add your own with **+ Place**. Addresses in forwarded emails (e.g. a site you're visiting) are picked up too.
- **Did Wilma get my email?** Settings → Email → **Recent emails** shows what Wilma did with each email (tasks, events, bookings added, or why nothing happened), with **Process again**.
Forward flight, hotel, rental car or train confirmations to Wilma, or tell her ("add my flight UA 123 Jan 5 8:15am Boston to Denver, confirmation ABC123"). Bookings with overlapping dates are grouped into a trip on the **Trips** tab, which shows times, confirmation numbers (tap to copy) and addresses (tap for Maps). Wilma also:
- adds calendar entries (✈️ 🏨 🚗 🚆), which show on Skylight
- shows **how many days call for each kind of clothing** on the trip (e.g. 🩳 2 shorts · 🧥 3 light outerwear · ☔ 1 rainy), with a small day-by-day strip, using your learned thresholds. The place comes from the trip's saved destination, the hotel address or the destination name. Days within the 16-day forecast use it; days further out are estimated from the same dates last year (Open-Meteo's free archive) and marked as estimates
- sends notifications: trip in 3 days (with the day counts), **check in** 24 hours before a flight, and **time to head to the airport** (`AIRPORT_HOURS`, default 2.5) or station
- Limits (no paid travel APIs): times are as printed on the confirmation and assume your home time zone for reminders; no live delays or gate changes.

## How to feed Wilma
- **Forward** an email and add a note on top if you want, e.g. "Need to reply by Thursday".
- **CC or BCC** Wilma when you ask someone for something. She'll track it as a follow-up.
- **Email her directly**, e.g. subject "Dentist Tuesday 3pm" or "Remind me to renew passport in March".
- **Auto-forward** with filters in your main Gmail (Settings → Forwarding, then a filter such as `from:(@school.org)` → forward).
- **Add tasks** straight on the board.
- **Fliers, any kind:** school notices, sports schedules, invitations, event posters, appointment cards, work or community notices. Two ways:
  - **Email** one or more photos (JPG or PNG attachments) to Wilma, with or without a note.
  - **Upload on the board:** tap 📎 in the Ask box, take a photo or pick from your gallery (images or PDFs, several at once), add a note if you like ("this is for Sam") and send. Share to Wilma from another app works the same way.

  Wilma reads every image, adds dated happenings to the calendar and turns anything you need to do (sign, pay, RSVP, register, book) into a task with its deadline. Each task and event carries the flier's own wording (times, address, cost and how to pay, what to bring, deadlines, contacts, links and codes), so you don't need the original. Emailed PDFs get the same treatment. Repeating schedules ("every Tuesday until March") become up to 10 events. Notes:
  - iPhone HEIC photos can't be read by email: send JPG (Mail usually converts; if not, Camera → Formats → Most Compatible). Wilma tells you on the board if she skipped one. Uploads on the board are converted on the phone where it can.
  - Small inline images (under 40 KB, such as email signatures and logos) are ignored. Very large photos are converted automatically.
  - Up to 8 images per email or upload.

### Tagging who a task is for
- Any task can be tagged with who it's for: **Me**, your partner, your kids, or anyone in People. The chips show Me, then anyone whose People relationship is wife/husband/partner, then your kids (son/daughter/child), then people you added with **+** or tagged before.
- When a flier or email clearly names someone, Wilma tags it herself. Calendar events get the other person's name in front ("Sam: Picture day", "Sam & Alex: Dinner"); tagging yourself leaves the title as it is.
- An untagged task from a flier shows **Who's this for?**. Every task's actions have a **For** row, and the manual add form has the same chips.
- Tap **+** to tag someone new: type a name. Wilma finds them in People or adds them, asks whether a new person is one of your kids, and keeps them in the chips.
- Tagged tasks show a coloured pill with the name. Ask Wilma also understands "this is for Alex".

## Calendar and Skylight
Wilma reads and writes one Google Calendar (`CALENDAR_ID`). Skylight syncs Google Calendars, so Wilma's events show on the frame. To check for conflicts, Wilma can also *read* other calendars (`EXTRA_CALENDAR_IDS`), such as a work calendar shared with Wilma's account.

---

## Setup

### 1. Wilma's Google account
Create a Gmail account just for Wilma. **Everything below runs under that account.** Keep its address out of this repo, which is public.

### 2. Calendar and Skylight
- **Simplest option:** use Wilma's own main calendar. Its ID is Wilma's email address.
- **Or** share your existing personal Google Calendar with Wilma's account ("Make changes to events") and use that calendar's ID. You'll find it in Calendar → ⋮ → Settings and sharing → Integrate calendar.
- In the Skylight app, sync that calendar.

### 3. Claude API key
At console.anthropic.com, add a little credit, set a monthly spend limit, then go to Settings → API Keys → Create Key. **Paste the key only into Script Properties**, never into chats or files.

### 4. Apps Script project
1. At https://script.google.com (signed in as Wilma), create a New project named "Wilma".
2. Replace `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs).
3. Under Project Settings, tick *Show "appsscript.json"*. Replace that file with [`apps-script/appsscript.json`](apps-script/appsscript.json) and set your `timeZone`.
4. Add these **Script Properties**:

| Property | Required | Value |
|---|---|---|
| `ANTHROPIC_API_KEY` | ✓ | your key |
| `ACCESS_CODE` | ✓ | a passcode for the board |
| `CALENDAR_ID` | ✓ | the calendar from step 2 |
| `REPORT_TO` | ✓ | your email address, where briefings go |
| `ABOUT_ME` | recommended | a few lines about you: role, priorities, key people, routines, what to ignore |
| `BOARD_URL` | | `https://mrfontrho.github.io/Wilma/` |
| `CLAUDE_MODEL` | | blank = Opus 5.5; `claude-sonnet-5-5` costs about half |
| `BRIEFING_HOUR` | | hour of the morning briefing, default `6` |
| `EXTRA_CALENDAR_IDS` | | other calendars to read for conflicts, comma-separated |
| `AUTO_ADD_EVENTS` | | `true` (default) or `false` to get "add to calendar" tasks instead |
| `GOOGLE_MAPS_KEY`, `HOME_ADDRESS` | | for drive times and leave-by alerts on events with an address; enter them in the app under **Settings → Google Maps** (the editor can't edit properties once there are more than 50) |

5. Run **`setup`** and approve Google's permission screen. (It will say the app is unverified, because it's your own script: Advanced → Go to project.) Then run **`testClaude`**, then **`processInbox`**.

### 5. Deploy the API
Click Deploy → New deployment → **Web app**, with Execute as **Me** and access set to **Anyone**. Copy the `/exec` URL. After changing the code later, use Manage deployments → Edit → **New version** to keep the same URL.

### 6. Board
Paste the URL into `apiUrl` in [`docs/config.js`](docs/config.js). Optionally add your first name in `userName` for the greeting. Turn on GitHub Pages (Settings → Pages → `main` / `/docs`). On your phone, use "Add to Home Screen".

**Work from home:** in Wear → Locations & preferences, a location can be Personal, Work or **Work from home**. On work-from-home days the current-conditions card shows home's weather instead of the office's. Days marked WFH in your work schedule switch to it automatically, even without a separate location.

## 🗓 Work schedule
Settings → **Work schedule**: tick your work days, set hours and where you work each day (office, home, on site, varies), plus commute, lunch and notes ("no meetings before 9"). Or tell Wilma: "I work 8 to 4 on Fridays now", "I'm off Wednesdays". Briefings, the evening wind-down, Ask Wilma's time suggestions and text-send times all plan around it, so personal errands and appointments land outside work hours and Wilma flags clashes.

## Switching off automatic tasks & alerts
Settings → **Automatic tasks & alerts** has a switch for each thing Wilma adds or sends on her own: **Travel** (calendar entries for bookings, ride/parking tasks, check-in reminder, time-to-leave alert, ride/parking reminder, trip-in-3-days heads-up, other trip prep tasks), **People & dates** (gift tasks, birthday/anniversary notifications, renewal tasks, expiry notifications, other date notifications) and **Planning** (prep tasks from your calendar, automatic decision briefs). On the **Maintenance** screen, **Turn off** removes a recommended item and keeps it out when the schedule is rebuilt; find it under **Turned off** to turn it back on.

## 🏠 Home screen
- **Quick actions** under the Ask box: + Task, ⏰ Remind me, 🅿️ Parking spot (while a trip is underway), 🎁 Gift idea, 🧠 Remember.
- **Greeting** with today's date and current weather (tap for the forecast).
- **Now card:** the single most useful task right now (overdue first, then a timed task that's close, then focus and high priority) with **Done / Tomorrow / Open**, plus today's wear category and flags.
- **Rest of today → tomorrow:** one timeline with untimed and timed tasks, calendar events, flights, the evening wind-down and birthdays, with a red "now" line. Colours: cyan tasks, amber overdue, blue events, gold travel, violet wind-down, pink people.
- **Contextual tiles** for things that need you now (texts to send, decisions, an upcoming trip or birthday, maintenance due), then an **icon grid** for every section.

## ⚙ Settings
Tap **⚙** in the top corner for a short menu: **AI spend · Alerts & automations · Schedule & routines · Email · AI models · Devices & security · System status · Display & help**. Each row shows its current state (e.g. "16 of 18 on"); **Search settings…** finds any switch by name ("airport", "quiet"). Each section is its own screen, so its data only loads when you open it.
- **Usage & cost:** this month's AI spend, a month-end projection, last month, daily bars for the last 30 days, and an itemised list **by source** (email processing, Ask Wilma, briefings, decisions, maintenance…) with request and token counts. These are estimates from each request's token counts × list prices; the exact bill is at console.anthropic.com. Weather, Google services and GitHub Pages are free.
- **AI model by feature:** choose Best (Opus 5.5), Balanced (Sonnet 5.5, about half the cost) or Economy (Haiku 5.5, far cheaper) separately for email processing, briefings, Ask Wilma, decisions, and background jobs. Email processing and background jobs (maintenance, travel and calendar prep) use Balanced; the rest use Best. Each row shows what that feature cost this month and roughly what it would cost on the other options.
- **Cost savers:** optionally skip Gmail's Promotions & Social tabs.
- **Schedule & notifications:** morning briefing time, evening wind-down time, quiet hours, event reminder lead time, head-to-airport alert, push notification settings.
- **System status** (with **What Wilma did · last 7 days**: emails read, tasks and calendar entries she added, alerts sent) and **Lock**.

## Costs
The Claude API is the only ongoing cost: roughly $10–20/month on Opus with about 10 emails a day, about half that on Sonnet. Your spend limit caps it. Google Apps Script, Gmail, Calendar, Sheets and GitHub Pages are free.

## Security notes
- **Signed-in devices:** entering the access code gives that device its own sign-in key; the code itself isn't kept on the phone. Settings → **Signed-in devices** lists each one, with **Sign out** for any you don't recognise and **Sign out others**. Unused devices are signed out after 6 months. **Changing `ACCESS_CODE` signs out every device.**
- **Lock** (Settings) signs the device out, turns off its notifications and clears Wilma's saved data from it.
- Guessing protection: each wrong access code waits 1.5 seconds, and after 20 wrong codes in 10 minutes code sign-ins are locked for 15 minutes (you get a notification). Devices already signed in keep working. Use a code of at least 8 characters with letters and numbers; Settings warns if it's short.
- **Email:** every email in Wilma's inbox is read for tasks, dates and bookings, including school and other automated emails. Only emails from your own addresses (passing Gmail's sender checks) can also give her instructions. Manage this in Settings → **Email**:
  - **Your addresses:** your main `REPORT_TO` address plus any you add. Under **Recent senders**, tap **That's me** for any address of yours. When an unknown address writes like you ("Wilma, remind me…"), Wilma sends one notification asking whether it's you.
  - **Only email involving me** (off by default) skips emails that aren't from you, don't include you and aren't from an allowed sender (labelled `wilma/ignored`). With it on, use **Allow** or **Allow all @school.org** on a recent sender, or add one under **Always read**. Allowed senders can add tasks but can't give instructions.
- **Unusual spend alert:** Settings → Usage & cost. By default you get a notification and an email when a day's AI use passes 3× your usual day (at least $1), and again if it reaches 3× that. You can pick a fixed amount instead, or turn it off.
- Text from emails is always stored in the data sheet as plain text, never as a spreadsheet formula.
- The board only allows its own scripts to run and only sends data to Wilma's Apps Script backend (a Content Security Policy).
- Keep the "Wilma — Data" and "Wilma — Backups" spreadsheets private (Share → General access: Restricted), turn on 2-step verification for Wilma's Google account and your GitHub account, and set a monthly spend limit in the Anthropic Console.
- The board's code is public, but it contains no data or secrets. The API key stays in Apps Script.
- Wilma's automatic processing only *adds* calendar events. Editing and deleting happen only when you do it yourself on the board, and only on the main calendar's non-recurring events. Change recurring events in Google Calendar.
- Emails in Wilma's inbox are sent to Claude for processing. Forward only what you want handled.

## Automatic updates (GitHub → Apps Script)
Once this is set up, every change to `apps-script/` pushed to `main` is copied into the Apps Script project, and a new version of the Web app is published automatically. The board URL stays the same. The workflow is in [`.github/workflows/deploy-apps-script.yml`](.github/workflows/deploy-apps-script.yml). It skips itself until the secrets below exist.

One-time setup (needs a computer):
1. Signed in as Wilma's Google account, open https://script.google.com/home/usersettings and turn **Google Apps Script API** on.
2. Install Node.js (LTS) from nodejs.org. Then, in a terminal, run `npx @google/clasp@2.4.2 login`. Sign in as **Wilma's account** in the browser that opens, and click Allow.
3. This creates a file called `.clasprc.json` in your home folder (Mac: `/Users/<you>/.clasprc.json`; Windows: `C:\Users\<you>\.clasprc.json`). Open it in a text editor and copy everything in it.
4. In GitHub, go to repo **Settings → Secrets and variables → Actions → New repository secret**, and add:
   - `CLASPRC_JSON`: the file contents you copied
   - `SCRIPT_ID`: from Apps Script → Project Settings → IDs → **Script ID**
5. In GitHub, go to **Actions → Deploy to Apps Script → Run workflow** to test it.

Treat `CLASPRC_JSON` like a password: it lets the workflow change Wilma's script. Never paste it into chats or files. To revoke it, remove "clasp" under Wilma's Google Account → Security → Third-party connections.
