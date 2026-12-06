# Wilma — Future Roadmap

Ideas saved for later review. Nothing here is built yet. Move an item into PROJECT_STATUS.md once it ships.

---

## 1. Live traffic travel times (Google Maps)

**Status:** idea, parked for future review (saved 2026-12-06)
**Value:** high · **Expected cost:** likely $0 at personal usage · **Effort:** medium

### Why
Wilma already knows *where* you need to be (calendar events with addresses, flights, trip destinations, the office, work-from-home days) but not *how long it takes to get there*. Every "time to leave" today is a fixed guess:

- **Airport:** "head to the airport" is a flat 2.5 hours before departure, whatever the distance, weather or rush hour.
- **Appointments:** event reminders are a fixed 15 minutes before, even for a 40-minute drive.
- **Commute:** the work schedule uses the typed commute figure, not today's traffic.
- **Parking prompt / ride-or-parking task / return parking-spot reminder:** all timed from those same fixed guesses.

### What it would add
- "Leave by 3:10 for the dentist (32 min with traffic)" pushes, timed to real traffic.
- An airport alert based on live drive time plus security and parking or drop-off.
- Warnings for back-to-back events you can't physically make in time.
- Real commute times in the morning briefing and evening prep.
- Better timing for the parking prompt and the ride-home push.

### Cost and setup
- Google Maps Platform includes a free monthly allowance per service. Wilma would use a few hundred lookups a month (a few checks per upcoming event or trip), likely well within it. **Check the current free allowance on Google's pricing page before building.**
- Set a daily quota cap in the Google Cloud console so it can never bill unexpectedly.
- About 10 minutes of setup: create an API key restricted to the Routes/Distance Matrix API and store it in Script Properties (e.g. `MAPS_API_KEY`). **Never paste it in chat or commit it.**
- No new OAuth scope is needed: `script.external_request` is already granted, so auto-deploy keeps working.

### Tradeoff
This breaks the current "no keyed third-party APIs" rule. Revisit if that rule is relaxed.

### Implementation notes (when picked up)
- New `Traffic.gs`: `travelMinutes_(from, to, arriveBy)` that calls the API through `UrlFetchApp`, caches results in CacheService (around 15 min) and falls back to today's fixed guesses when there is no key, an error or the quota is reached.
- Use it in `travelReminders_` (leave time, parking prompt, ride home), event reminders in `checkReminders`, and `workScheduleText_`/briefings for the commute.
- Add an Automations switch ("Use live traffic") so it can be turned off without removing the key.
- Track daily lookup counts beside AI spend in Settings, with an alert near the cap.
- Locations come from `todayLocations_` (home/office/WFH) and trip places; never send more than the two addresses being compared.
