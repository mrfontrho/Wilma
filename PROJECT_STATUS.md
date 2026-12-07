# Wilma: project status

A concise snapshot of what Wilma is, how it's built, the decisions behind it, what's pending, and what changed recently. Detailed usage lives in [README.md](README.md).

## Purpose and requirements
- **What:** Wilma (Williams Instant List & Master Assistant) is a **personal** AI chief of staff for one person. It began as a shared household board and was refocused to personal productivity.
- **Inputs:** a dedicated Gmail inbox (the user forwards, CCs or writes to it), Google Calendar (synced to a Skylight frame), the board itself (Ask Wilma, quick add, share sheet, one-tap day ratings for what to wear), and contact files.
- **Outputs:** a task list, calendar events, push notifications, a morning briefing and evening wind-down (in the app), a Sunday week-ahead review (in the app; email optional), and drafted texts.
- **Constraints the user set:**
  - Usable without a Claude account; works on an Android phone as an installable app.
  - **No paid or keyed third-party APIs.** Open-Meteo (free, no key) was accepted for weather. No Maps, flight-status or other keyed services.
  - Minimal, easy to use, with a sci-fi heads-up-display look.
  - Cost-conscious, with costs visible in the app.

## Architecture
| Layer | Technology | Notes |
|---|---|---|
| Backend | Google Apps Script (runs as Wilma's Google account) | 17 `.gs` files in `apps-script/`; Web app API (`doGet`/`doPost`), time-driven triggers |
| Data | Google Sheet "Wilma — Data" | Tabs: Tasks, Log, Push, Outbox, Devices, People, Memory, Trips, TravelSegments, Wardrobe (retired feature; kept, not used), Decisions, Reviews, Texts, Contacts, Archive. Small state in Script Properties (each value must stay under 9 KB) |
| AI | Claude API (raw HTTPS) | Per-feature model choice; usage is logged by source |
| Front end | Static installable web app on GitHub Pages (`docs/`) | Service worker (offline shell, push, share target), local cache for instant start |
| Deploys | GitHub Actions | `deploy-apps-script.yml` (clasp push + redeploy the same Web app ID); `pages.yml` (publish `docs/`, retries once) |

**Apps Script files:** Code (core, email, API, briefing), Ask (plain-language requests with tools), Push (web push and VAPID/ES256, reminders), Health (job monitoring, triggers), Memory, Travel, Weather, DayWear (per-day wear category, flags, learned thresholds, trip day counts), Evening, Decisions, Maintenance, Usage (costs, settings), Review (weekly review, search, backup, calendar health), Texts, Security (signed-in devices, security checks), People (profiles, key-fact bullets).

**Scheduled jobs:**
- `processInbox`: every 30 min; also runs the text-suggestion scan and recreates any missing triggers.
- `checkReminders`: every 5 min (events, travel, texts).
- `scanCalendar`: daily (memory dates, travel, decision briefs, calendar prep tasks).
- `dailyBriefing`: morning.
- `eveningPrep`: evening, 8pm by default.
- `weeklyReview`: Sunday 4pm (also runs housekeeping and backup).

## Key decisions and why
1. **Apps Script + Sheets + GitHub Pages.** Free, no servers, works from a phone. Auth: the access code is exchanged for a per-device sign-in key (only its SHA-256 hash is stored, in the Devices tab); devices can be signed out in Settings, expire after 180 days unused, and changing ACCESS_CODE signs out all of them. Wrong codes are slowed, and 20 wrong codes in 10 minutes lock code sign-ins for 15 minutes (signed-in devices are unaffected, so the lockout can't be used to lock the owner out).
2. **Skylight via Google Calendar.** Skylight has no public API. Wilma writes to the synced calendar and can't see inside Skylight; it only checks that it can still reach the calendar.
3. **Never add OAuth scopes casually.** Auto-deploy can't re-authorize the script. The current scopes are gmail.modify, gmail.send, calendar, spreadsheets, script.external_request and script.scriptapp. (A `Session.getEffectiveUser()` call that needed an extra scope broke the inbox check; it was fixed with `GmailMessage.isInInbox()`.) The same rule is why backups go into tabs of a "Wilma — Backups" spreadsheet rather than separate Drive files.
4. **Calendar all-day dates are in the script's time zone:** build them with `new Date(y, m-1, d)` (`calDay_`) and read with `fmt_(getAllDayStartDate())`; never with the calendar's zone.
5. **Sheets converts date-like text into date cells**, read back as midnight in the *spreadsheet's* time zone (and year 0000 as 2000). `cellSafe_` now writes every YYYY-MM-DD, HH:MM and YYYY-MM-DDTHH:MM value as text, and `dataSS_()` keeps the spreadsheet's time zone equal to the script's (America/New_York) so older date cells read correctly.
6. **Files load alphabetically in Apps Script.** Top-level code must not use constants from files loaded later; use lazy functions (`extractionSchema_()`, `askTools_()`, …).
7. **Models:** Opus 5.5 for briefings, Ask Wilma and decisions. Sonnet 5.5 for email processing and background jobs (the user chose this to save money). Changeable per feature in Settings. Haiku requests omit the server-side fallback parameter.
8. **Privacy:** Contact files are parsed on the phone, and only names and dates are sent. Only phone numbers the user picks are remembered, in the Contacts tab.
9. **Texts are never sent automatically.** Wilma drafts the message; the user presses send in their own Messages app (`sms:` link).
10. **Performance:** the board updates the screen first and saves in the background; the backend never re-reads a sheet or Script Property within one request unless it was written. Use `scriptProps_()` (not PropertiesService directly) so the cache stays correct.
11. **Cost discipline:** opening the app never calls Claude (`home` batch endpoint); Ask Wilma uses prompt caching; failing emails stop after 3 attempts (`wilma/skipped` label); optional skipping of Gmail's Promotions and Social tabs.
12. **Untrusted input:** only emails from the user's own addresses (REPORT_TO, TRUSTED_SENDERS) that pass Gmail's SPF/DKIM checks can instruct Wilma; others are information only, and the optional EMAIL_FROM_ME_ONLY setting skips them. Every sheet write goes through `rowSafe_()` so text can never become a formula. The board has a Content Security Policy.

## Configuration (Script Properties)
- **Required:** `ANTHROPIC_API_KEY`, `ACCESS_CODE`, `CALENDAR_ID`, `REPORT_TO` (or `REPORT_RECIPIENTS`).
- **Optional (all editable in Settings):** `TRUSTED_SENDERS`, `ALLOWED_SENDERS` (addresses or @domains), `EMAIL_FROM_ME_ONLY`, `SPEND_ALERT` (auto/off/dollars), `ABOUT_ME`, `BOARD_URL`, `EXTRA_CALENDAR_IDS`, `BRIEFING_HOUR`, `EVENING_HOUR`, quiet hours, reminder lead times, `MODEL_<group>`, toggles.
- **Google Maps (entered in Settings → Google Maps, never in chat):** `GOOGLE_MAPS_KEY` (Routes API only), `HOME_ADDRESS`. State: `MAPS_DAY` (daily call count, cap 200), `MAPS_LAST`. The editor can't edit Script Properties once there are more than 50, so new keys are saved from the app.
- **Set by Wilma herself:** VAPID keys, `DEVICE_SECRET`, usage totals, health records, and similar state.
- **Deploy secrets (GitHub):** `CLASPRC_JSON`, `SCRIPT_ID`.

## Feature inventory
- **Inbox:** tasks, events, follow-ups, travel bookings and memories from emails, PDFs and flier photos (emailed or uploaded), tagged with who they're for. Forwarding notes are treated as instructions, replies in old threads are tracked, and one notification goes out per run.
- **Tasks:** focus, snooze, waiting-on, repeating (daily to yearly, including every 6 months), swipe gestures, undo, offline queue, decision briefs, archive after 120 days.
- **Briefings:** morning (in the app, with Refresh), evening wind-down ("Tomorrow is handled", what to wear, bag checklist, brain dump), Sunday week ahead with keep/defer/drop triage.
- **Calendar:** list and month views, add/edit/delete events (recurring events are read-only), reminders.
- **Ask Wilma:** plain language and voice, tools over tasks, calendar, memory, travel and day wear ratings; history kept on the device.
- **People:** profiles (People tab: name, aliases, relationship, phone, email, address); birthday, anniversary and key-fact bullets are Memory rows linked by `personId`, so reminders and texts are unchanged. Email facts are merged into existing bullets by Claude (source `people`, background model); Tidy up condenses. One-time `PEOPLE_MIGRATION_1` created profiles from existing birthdays/anniversaries and linked matching facts and Contacts phones.
- **Memory:** facts, birthdays and anniversaries (gift tasks), expiry dates (renewal tasks), contacts-file import; edit by tapping a memory or by telling Ask Wilma the correction (partial updates by id).
- **Trips:** bookings grouped into trips, check-in and airport alerts, days per wear category and flag (forecast within 16 days, last year's weather beyond it, marked as an estimate). No packing lists.
- **Weather and wear:** multiple locations (personal, work, work from home); one category per day (shorts / light outerwear / bundle up) plus automatic bright/sunny, rainy and ice/snow flags; the user rates days with one tap and Wilma learns two feels-like thresholds and projects the rest. No AI, no photos.
- **Maintenance:** questionnaire-built seasonal schedule with a last-done history.
- **Texts:** drafts for socially expected messages, sent as notifications at a suitable time.
- **Settings:** itemised AI costs, model per feature, schedules, cost savers, privacy (only email involving me), signed-in devices, backup link, system status with Retry now, text size.
- **Board design:** live day dial, contextual tiles, compact list, minimal task rows, line icons, animated welcome screen with a boot-sequence readout.

## Pending and open items
- **Owner security actions (outside the code):** 2-step verification on Wilma's Google account and on GitHub; keep the Data and Backups sheets' sharing Restricted; set a monthly spend limit in the Anthropic Console; use an access code of 8+ characters with letters and numbers.
- **Security ideas not built:** pinning GitHub Actions to commit SHAs; a hard daily AI spending cap.
- **Confirm on the phone:**
  - the inbox warning clears (Settings → System status → Retry now)
  - the new icon appears after reinstalling
  - the first Week ahead (Sunday) and the first weekly backup
- **Ideas offered, not built:**
  - meal plan and grocery list
  - gift autopilot
  - plan-my-day time-blocking
  - reply drafts for forwarded emails
  - leave-by alerts with traffic (needs a Google Maps key, so out of scope under the no-keyed-API rule)
  - live flight status (a keyed API, so out of scope)
- **Known limits:**
  - No live weather alerts or flight changes.
  - Travel reminder times assume the home time zone.
  - Wilma can't see inside Skylight.
  - Costs are estimates; the Anthropic Console is authoritative.

## Recent updates (newest first)

- **Google Maps setup (Maps.gs):** Settings → Google Maps saves the Routes API key (never returned to the app) and home address, shows status and today's call count, and has a drive-time test. `mapsRoute_()` / `driveTime_()` call Routes API computeRoutes with live traffic through UrlFetchApp (no new scope), cache 15 minutes, cap 200 calls a day, and record failures for Settings. Next: leave-by alerts and travel times on events.
- **Upcoming + task editor:** Upcoming starts with Past due and Today (the home icon counts them and turns amber when something is overdue). `editTask()` dialog on every task (open or done) edits title, details, date, time, notify, category, priority, repeat and waiting on through `update`. Task rows show the notification time (`notifyLabel()`).

- **Cleaner notifications:** status-bar icon `icons/badge-96.png` (white W on transparent; Android masks the badge, the old colour favicon showed as a blank/Chrome icon). Push rows are one per phone: `pushSubscribe_(endpoint, device, deviceId, oldEndpoint)` (new `deviceId` column = signed-in device) removes duplicate rows for the endpoint and older rows of the same device, under a lock; `notify_` sends one wake-up per endpoint; `pushPending_` returns messages for every token sharing the caller's endpoint. A duplicate row caused a second wake-up that found nothing and showed the generic "Wilma — You have an update" card. The service worker now re-shows the newest Wilma notification silently instead of adding that card. The board's re-registration key is `pushHeal2` so it runs once on the next open.

- **Notifications per item + delivery check:**
  - **Tasks:** the `remind` column now holds minutes before (timed), `'eve'` (6 PM the day before), `'morning'` (date-only: morning of, `morningHM_()` = 8:00 or QUIET_END if later), `'off'`, or `''` (date-only default: none). `remindValue_()` normalises; `add`/`update` accept `remind` or `notify`. Extraction schema has a required `notify` ('' / morning / eve) for "remind me Friday"; Ask add_task/update_task take `notify`.
  - **Events:** a private event tag `wilmaNotify` ('' default, minutes, morning, eve, off) set by addEvent/updateEvent (`notify`) and Ask add_event/update_event; read in `upcomingEvents_` (main calendar only). `checkReminders_` handles all-day events with a setting; cache key REMINDER_EVENTS2 (3 days).
  - **Delivery check:** `notify_` records `PUSH_LAST` {at, title, sent, devices, err}; `pushHealth_()` adds a Notifications issue (amber light) when the last notification reached no device within 2 days. Reminders are written to the Log (`push`). The board re-registers this phone's subscription (`healPush`, at most every 6 h) when notification permission is granted, which repairs a subscription the server dropped.
  - **Why the 9:00 AM PTO reminder may not have arrived:** the reminder code fires for that case (tested); the likely cause is a push subscription the server no longer had (removed after an expired-subscription response) while the phone still showed notifications as on, which failed silently. Now repaired on app open and reported if it happens again.

- **Original wording from fliers and documents:** `sourceTextRule_()` (Fliers.gs) tells Claude to copy the printed wording into task details and event notes (what, when, where, cost, what to bring, deadlines, contacts, links/codes; about 800 characters; full text on the first event of a series). Used for flier images, uploads/shares in Ask and emailed PDFs. Email extraction and Ask allow 16000 output tokens when files are attached. Board event notes now load up to 4000 characters (they were cut at 500, and saving an edit would have kept only those 500).

- **Fliers and people tags:**
  - **Fliers.gs:** `emailImages_(msg)` turns attachments and inline images into Claude image blocks (JPEG/PNG/GIF/WebP up to 3.6 MB; larger JPEG/PNG/GIF/BMP converted with `Blob.getAs('application/pdf')` into a document block; HEIC and others skipped with a board note; inline images under 40 KB ignored; max 8). `flierPrompt_()` covers any kind of flier and lists who can be tagged. No new scopes.
  - **Tags:** Tasks column `people` = comma-separated ids, max 6; `me` = the user, other ids are People profiles. `tagPeople_()` = Me, partner (wife/husband/partner…), kids (son/daughter/child…), pinned (`TAG_PEOPLE` Script Property, max 12 ids) and anyone tagged on an open task. Action `tagAdd {name, kid}` finds or creates the person (relationship "child" if kid) and pins them. `list` and the home payload include `tags`.
  - **Schemas:** tasks and events take `forPeople` ("me" or names; `forKids` still accepted). `update` accepts `people` or `forPeople`; repeats carry it. Event titles get "Sam: " / "Sam & Alex: " (`personPrefix_`, the user left out). Flier tasks have source `flier: <subject or file name>`; `add` accepts `flier: …` sources.
  - **Ask:** add_task/update_task/add_event take `forPeople`; shared or uploaded files (up to 8) get the flier prompt and their tasks get a `flier:` source.
  - **Board:** 📎 in the Ask box (camera/gallery, images and PDFs, shrunk to 1600 px JPEG on the phone; unreadable formats refused with a message). Tag pills on task rows, "Who's this for?" on untagged flier tasks, For row on every task, chips in the manual add form, + to tag someone new.

- **Day wear replaces outfit advice:**
  - **DayWear.gs:** `wear_()` (5 past days + 16-day forecast from one keyless Open-Meteo call, cached 30 min), `wearRate_()`, `fitWearModel_()`, `wearForDate_()`, `tripWear_()`. Actions `wear` and `wearRate`; the `weather` action and home payload include wear; trips include `wear`.
  - **Model:** feels index x = 0.6·feels-high + 0.4·feels-low (°F internally). Thresholds a (bundle below) and b (shorts at/above), fitted by grid search on a hinge loss with a 90-day half-life and a light pull toward the prior (48/70 °F, ±4 for "I usually feel"). The loss separates into a- and b-parts, so a fit is a few ms; memoised per request. Refitted on every rating.
  - **Ratings:** Script Property `WEAR_RATINGS` = `{date: {c: 's'|'l'|'b', x, f?}}` (f = flag override letters s/r/i), newest 150 days. Stored x refreshes when observed data replaces the forecast.
  - **Flags:** ice/snow = snowfall or freezing/snow codes; rainy = rain codes with ≥40% chance, or ≥0.15 in (0.1 in from the archive); bright/sunny = clear/mostly clear, or partly cloudy with UV ≥ 6.
  - **Trips:** place from saved destination address → hotel address city → trip destination → arrival city (Open-Meteo geocoding, cached 6 h). Beyond the forecast, the archive's same dates shifted 364 days, cached 6 h.
  - **Removed:** Claude outfit advice (`outfitForToday_`, `WEATHER_OUTFIT`), comfort feedback, selfie reviews and the Wardrobe screen (Wardrobe.gs deleted; the sheet is untouched), packing lists (`buildPacking_`, `travelPacking` switch, `packing`/`packingToggle` actions), the "outfit" model group, dress-code fields. Briefing notification, evening prep (schema has no outfit; `prep.wear` added) and Ask Wilma (tool `rate_day` replaces `clothing_preference`; WEAR context) now use the wear category.

- **Design review changes:**
  - **Home:** quick-action chips, weather in the greeting, a **Now card** (`nowPick`) and a **day timeline** (`dayTimeline`: tasks, events, trip segments, wind-down, birthdays). An icon grid replaces the long list. Kind colours are shared via `.k-*` classes (`--blue`, `--pink` added).
  - **Settings:** an 8-section menu with live summaries and search. Each section has its own hash (`#settings/<key>`, `settingsSectionCards`), so devices and recent emails load only when opened. Checkboxes in settings rows are now switches, and selects are restyled.
  - **Trips:** bookings sort chronologically (`segKey`: an untimed hotel goes after the same day's flight). Trip cards are collapsed to a summary line (flight · hotel · car · parking or ride) except while a trip is underway.
  - **What Wilma did:** `activitySummary_` (Log + Outbox, last 7 days) is shown on the Week screen and in Settings → System status, plus a line in the weekly email.
  - **Efficiency:** `checkReminders` reads events via `reminderEvents_`, a 10-minute CacheService copy that Wilma's own calendar writes clear through `calendarChanged_`. The one-time fix-ups in `processInbox` are skipped once all their flags are set (`ONE_TIME_FIXES_DONE`). **When adding a new one-time fix, add its flag to that list.**
- **One parking/ride task + choice (backend version 42):** `travelPrep_` creates a single ground task per trip (return details folded in; older separate ride-home tasks are deleted and marked merged). Completing it on the board asks parking / Uber-Lyft / dropoff / other (`tripGround`, Trips column `ground`; list/home return `groundTasks`). Parking prompts and the spot reminder follow it; rideshare gets a ride-home push 15 min before landing (`rideHome` switch); saving a spot sets ground=parking.
- **Parking prompts timed to the trip (backend version 41):** outbound leg: "Parked at the airport?" at departure − (airport lead − 30 min) when no spot is saved (not when TRAVEL_GROUND is rideshare), opening `?tab=trips&park=<id>` with the box focused; return leg: spot reminder at (arrival + 20 min) − 60 min. Automation switches `parkingPrompt`, `parkingReturn`.
- **Where I parked (backend version 40):** Trips columns `parking`, `parkedAt`; `setTripParking_` (current trip = underway or starting within 2 days); Ask tool `save_parking_spot`; push at the return leg's arrival time; trip card block and home trip tile show it.
- **Automation switches (backend version 39):** `AUTOMATIONS` property (all on by default) with `auto_(key)` guards for travel (calendar entries, check-in, leave, ground push, 3-day heads-up, packing, prep tasks in extraction), dates (gift tasks, date alerts, renewal tasks/alerts, other dates) and planning (calendar prep scan, decision briefs); Settings card (ride/parking select moved there). Maintenance items can be turned off (`MAINTENANCE_EXCLUDED`, excluded from rebuilds) and back on.
- **Calendar all-day dates corrected (backend version 38):** version 35 wrongly built all-day dates in the calendar's time zone; CalendarApp takes and returns them as midnight in the SCRIPT's time zone (per its docs), so with a calendar set east of New York every edit snapped back a day. Reverted to script-time-zone dates (`calDay_`/`allDayYmd_`), one-time `ALLDAY_FIX_2` moves upcoming Wilma-added all-day events that are exactly one day off their latest Log date, extraction prompt now insists on dates exactly as printed, calendar edits log their date. The original 12/13 check-in therefore most likely came from how the email was read; awaiting the email's check-in line from the user.
- **All-day events a day early fixed (backend version 35):** the hotel check-in (all-day) landed on 12/13 because all-day events were built from midnight in the script's time zone (New York); in a calendar set further west that's the previous day. All-day events are now created, edited and read in the calendar's own time zone (`calTz_`, `calDay_`, `allDayYmd_`); one-time `ALLDAY_FIX_1` moves future all-day events Wilma added back to the date in her Log and notifies. Bookings can be edited on the Trips screen (`segmentUpdate`), which moves the calendar entry and refreshes prep tasks.
- **Phone format (backend version 34):** `formatPhone_` saves US numbers as "(555) 010-0200" (international kept as typed) for profiles, saved contacts and text drafts; one-time `PHONE_FORMAT_2` (renamed from _1 when the dash spacing changed) reformats existing numbers; the board formats phone boxes on change and dials digits only (`dialable`). Rows read from Sheets drop a leading apostrophe.
- **Work from home (backend version 33):** weather location type `wfh` and `wfhStyle` preference; `todayLocations_` follows the work schedule (WFH day swaps the office for home as wfh, office day swaps wfh for the office); outfit advice/evening/review prompts use the WFH style; WFH counts as the Work occasion.
- **Work schedule (backend version 32):** Schedule.gs; WORK_SCHEDULE property (per-day on/start/end/where, commute, lunch, notes); `workScheduleText_()` added to `systemPrompt_` (every brief and request) with today/tomorrow hours and planning rules, plus text-send prompt; Ask tool `update_work_schedule`; Settings card; outfit Work/Play default follows it.
- **Mark as read (backend version 31):** after an email is handled (including ones read as "nothing to act on" or skipped by Only email involving me) its thread is marked read in Wilma's Gmail; emails that failed stay unread.
- **Dates a day early fixed (backend version 30):** a hotel check-in on 12/14 showed as 12/13 because the data spreadsheet's time zone (e.g. GMT) differed from the script's (New York): date cells read as midnight GMT = 7 pm the previous day in New York. The spreadsheet's time zone is now aligned automatically (logged as `timezone` in the Log tab), dates/times are written as text, and trip prep task due dates refresh.
- **Saved destinations (backend version 29):** Destinations tab (name, address, airport, kind work/personal, notes, timesUsed, lastUsed); Trips column `destinationId`; auto-assign when the arrival airport matches exactly one destination, otherwise one-tap suggestions; assigning names the trip (unless renamed), adds it first in Places and sets purpose for work. Board: Destination picker on trips, Saved destinations view, "+ Place" can save as the trip's destination.
- **Trip places (backend version 28):** `tripPlaces_` lists airports/stations, hotel, rental car pickup (address or "<provider> near <arrival airport>"), type-"other" segments with addresses, calendar events with a location during the trip, and user-added places (Trips column `places`); board shows Map / Directions links (plain Google Maps URLs, no key). Email extraction adds site/office addresses as "other" travel items.
- **Trip prep and email activity (backend version 27):** ground-transport prep tasks per trip (`travelPrep_`, Trips column `prep` records created task ids so completed ones aren't recreated; details refresh when the return leg arrives; TRAVEL_GROUND either/rideshare/parking/none; push 24h before departure while open; one-time backfill). Fixed: return flights and same-confirmation legs created separate trips (grouping now by booking reference, return leg within 45 days, then date overlap); new trips were written as two rows. Per-email outcome logged (`email` Log rows) and shown in Settings → Email → Recent emails with Process again (`emailReprocess`).
- **Version-matched board files:** a phone loaded the new page with a 10-minute-old cached style.css (GitHub Pages caching), breaking the Ask box. index.html now loads `style.css` / `app.js` / `config.js` with `?v=<version>`, the service worker fetches past the browser cache, and **`python3 scripts/bump_version.py` must be run after any change in docs/** (it updates the cache name and every ?v= together).
- **Bigger Ask box (board only):** the Ask or tell Wilma box is a textarea that expands when selected (auto-grows to 45% of the screen) with Send / Close; on phones Enter adds a line, on keyboards Enter sends and Shift+Enter adds a line.
- **Faster saves (backend version 26):** per-request caches: Script Properties read once (`prop_` memo; all writes via `scriptProps_()`, whose getProperty stays live for locked read-modify-write), spreadsheet and sheet objects opened once (`dataSS_`, `dataSheet_` memo), Memory/People rows read once until written (`trackedSheet_`). Board saves are optimistic (tasks, memories, profiles, facts, wardrobe) with a "Saving…" pill, rollback on failure and quiet refresh instead of a second blocking load.
- **People screen (board only):** home-screen People row (count + next birthday) opening a People view (search, birthdays in the next 30 days, list with Call/Text); profiles open as `#person/<id>` under it.
- **Year-unknown birthdays fixed (backend version 25):** Sheets turned "0000-MM-DD" into 2000-MM-DD date cells, inventing a birth year and age. Memory dates are now written as text (`memoryCells_`); one-time `MEMORY_DATE_FIX_1` reverts birthday/anniversary date cells in 2000 to year-unknown and notifies the user with the names, and rewrites other date cells as text.
- **Profiles pick up existing notes (backend version 24):** `tidyLinks_()` (no AI, on memory/home load) links unlinked notes whose subject matches a person's name or alias and moves birthday/anniversary detail text into key-fact bullets; profiles list "Notes that mention…" (unlinked notes containing the first name or an alias) with Add to profile (`linkMemory`), plus linked one-off/expiry dates.
- **Editable older memories (backend version 23):** visible Edit on every note; "Make a profile" turns a subject group into a person (personFromSubject); one-time PEOPLE_MIGRATION_2 (from the inbox job) asks Claude which older subjects are people and links their notes as bullets; linked rows a profile doesn't display (e.g. expiry) stay listed under Other memories.
- **Work / Play outfits (backend version 22):** occasion toggle for outfit reviews (default: work on weekdays with a work location), occasion-specific dress code and locations in the review, Wardrobe columns use/workWorn/playWorn/lastWorkWorn/lastPlayWorn (older items inferred from formality), filters in the Wardrobe screen, and outfit advice/evening/packing prompts pick items by use.
- **People profiles (backend version 21):** profiles for everyone with a birthday/anniversary (created automatically), + Person, contact details with Call/Text/Map, editable key-fact bullets merged as new info arrives, Tidy up, Ask Wilma `update_person` tool, phone/email/address from emails. Fixed: a new fact whose text matched a birthday's note could overwrite that birthday.
- **Spend alert and easier email senders (backend version 20):** alert (push + email) when daily AI spend passes 3× the usual day (min $1; second alert at 3× that), configurable in Settings. Settings → Email manages your addresses and allowed senders (addresses or @domains) with one-tap "That's me" / "Allow" on recent senders; email extraction flags emails that read as written by the user from an unknown address and Wilma asks once. Automated emails (school etc.) keep adding tasks; only instructions need a recognised address.
- **Security review and editable memories (backend version 19):** per-device sign-in keys with a Signed-in devices list (Lock now also clears local data and turns off that device's notifications), lockout no longer blocks signed-in devices, a weak-code warning, trusted-sender email handling with Gmail sender checks and an "Only email involving me" option, a spreadsheet-formula guard on all writes, a Content Security Policy, notification links limited to Wilma, and least-privilege deploy workflow. Memories can be edited in the app (tap to edit, "Year unknown" for birthdays) or by telling Ask Wilma the correction.
- **Welcome screen and icon, second pass:** a bolder W; supercomputer details (segmented power ring, orbiting nodes, hex grid, data streams, scan line, corner HUD panels with a live clock, core status, tasks and weather); a boot log that types out real checks (calendar link, inbox, weather, tasks).
- **Welcome screen and icon, first pass:** about 2× larger W; animated welcome on cold start (skipped for notifications, shares and shortcuts; the access code is still required on new devices).
- **Inbox fix (backend version 17) and Retry now (version 18):** removed the call that needed a missing scope; health records now keep Google's raw error text.
- **Visual redesign:** hero dial, merged briefing/task/weather card, contextual tiles, compact list, minimal tasks, restrained effects, line icons, motion, skeleton loaders, pull to refresh.
- **Text suggestions:** drafts, contact picker, `sms:` hand-off.
- **Review round 2:** week ahead in the app, search, month view, Ask history, offline queue, backups, help screen, calendar health.
- **Review round 1:** thread replies, retry cap, Script Property size limits, batched notifications, guessing lockout, housekeeping, text size.
- **Earlier:** settings and costs, swipes and undo, model switch, evening/decisions/maintenance, wardrobe and locations, weather, home tiles, memory and trips, push notifications, health, Ask Wilma, share target, repeating tasks.
