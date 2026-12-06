/**
 * Trip hub: flight / hotel / car / train bookings found in emails (or told to Ask Wilma) are grouped
 * into trips. Wilma adds calendar entries, check-in and leave-for-the-airport notifications, and an
 * AI packing list. No external travel APIs: times are as printed on the confirmation, and the
 * packing list uses typical weather for the destination and season.
 */

const TRIP_COLUMNS = ['id', 'name', 'destination', 'startDate', 'endDate', 'packing', 'createdAt', 'updatedAt', 'purpose', 'prep', 'places', 'destinationId', 'parking', 'parkedAt', 'ground'];
const SEGMENT_COLUMNS = ['id', 'tripId', 'type', 'title', 'provider', 'number', 'confirmation', 'startDate', 'startTime',
  'endDate', 'endTime', 'from', 'to', 'address', 'details', 'sourceRef', 'createdAt'];
const SEGMENT_TYPES = ['flight', 'hotel', 'car', 'train', 'other'];

const TRAVEL_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'title', 'provider', 'number', 'confirmation', 'startDate', 'startTime', 'endDate', 'endTime', 'from', 'to', 'address', 'details'],
  properties: {
    type: { type: 'string', enum: SEGMENT_TYPES },
    title: { type: 'string', description: 'Short label, e.g. "UA 1234 BOS → DEN" or "Hilton Denver Downtown".' },
    provider: { type: 'string', description: 'Airline, hotel, rental company or rail operator.' },
    number: { type: 'string', description: 'Flight or train number, else empty.' },
    confirmation: { type: 'string', description: 'Booking / confirmation code, else empty.' },
    startDate: { type: 'string', description: 'YYYY-MM-DD: departure, check-in or pick-up.' },
    startTime: { type: 'string', description: 'HH:MM 24h local time as printed, else empty.' },
    endDate: { type: 'string', description: 'YYYY-MM-DD: arrival, check-out or drop-off, else empty.' },
    endTime: { type: 'string', description: 'HH:MM 24h local time as printed, else empty.' },
    from: { type: 'string', description: 'Origin city/airport code (flights, trains), else empty.' },
    to: { type: 'string', description: 'Destination city/airport code (flights, trains), else empty.' },
    address: { type: 'string', description: 'Hotel or pick-up address, else empty.' },
    details: { type: 'string', description: 'Seats, terminal, room type, travellers, cancellation deadline — short.' }
  }
};

function tripsSheet_() { return dataSheet_('Trips', TRIP_COLUMNS); }
function segmentsSheet_() { return dataSheet_('TravelSegments', SEGMENT_COLUMNS); }

function cleanDate_(v) { return v && String(v).length > 10 ? fmt_(new Date(v)) : String(v || ''); }
function cleanTime_(v) {
  if (!v) return '';
  if (String(v).length > 5) { const d = new Date(v); if (!isNaN(d)) return fmt_(d, 'HH:mm'); }
  return String(v);
}

function readTrips_() {
  const trips = rows_(tripsSheet_()).map(t => {
    t.startDate = cleanDate_(t.startDate); t.endDate = cleanDate_(t.endDate);
    try { t.packing = t.packing ? JSON.parse(t.packing) : null; } catch (e) { t.packing = null; }
    try { t.prep = t.prep ? JSON.parse(t.prep) : {}; } catch (e) { t.prep = {}; }
    try { t.places = t.places ? JSON.parse(t.places) : []; } catch (e) { t.places = []; }
    return t;
  });
  const segs = rows_(segmentsSheet_()).map(s => {
    s.startDate = cleanDate_(s.startDate); s.endDate = cleanDate_(s.endDate);
    s.startTime = cleanTime_(s.startTime); s.endTime = cleanTime_(s.endTime);
    return s;
  });
  trips.forEach(t => {
    t.segments = segs.filter(s => s.tripId === t.id)
      .sort((a, b) => (a.startDate + a.startTime < b.startDate + b.startTime ? -1 : 1));
  });
  return trips.sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
}

function writeRow_(sh, cols, obj) {
  const row = cols.map(c => {
    const v = obj[c];
    if (v === undefined || v === null) return '';
    return cellSafe_(typeof v === 'object' ? JSON.stringify(v) : v);
  });
  if (obj._row) sh.getRange(obj._row, 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
}

/** Recomputes a trip's dates and name from its segments. */
function refreshTrip_(trip, segs) {
  if (!segs.length) return;
  const starts = segs.map(s => s.startDate).filter(Boolean).sort();
  const ends = segs.map(s => s.endDate || s.startDate).filter(Boolean).sort();
  trip.startDate = starts[0] || trip.startDate;
  trip.endDate = ends[ends.length - 1] || trip.endDate;
  const locked = (trip.name && trip.name !== 'Trip' && !/^Trip to /.test(trip.name)) || !!trip.destinationId;   // renamed, or named after a saved destination
  if (!locked) {
    const outbound = segs.find(s => s.type === 'flight' || s.type === 'train');
    const hotel = segs.find(s => s.type === 'hotel');
    const dest = trip.destination || (outbound && outbound.to) || (hotel && (hotel.address || hotel.title)) || '';
    trip.destination = dest;
    trip.name = dest ? 'Trip to ' + String(dest).split(',')[0] : 'Trip';
  }
  trip.updatedAt = nowIso_();
}

/** Adds a booking, grouping it into an existing trip when the dates overlap (±2 days). */
function addTravelSegment_(seg, sourceRef) {
  const type = SEGMENT_TYPES.indexOf(seg.type) >= 0 ? seg.type : 'other';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(seg.startDate || '')) throw new Error('Booking needs a start date (YYYY-MM-DD)');
  const trips = readTrips_();

  // Skip duplicates (same confirmation + type + date, or same title + date)
  for (const t of trips) {
    for (const s of t.segments) {
      const sameConf = seg.confirmation && s.confirmation === seg.confirmation && s.type === type && s.startDate === seg.startDate;
      const sameTitle = String(s.title).toLowerCase() === String(seg.title || '').toLowerCase() && s.startDate === seg.startDate;
      if (sameConf || sameTitle) { try { travelPrep_(t); } catch (e) { /* not fatal */ } return { trip: t, segment: s, duplicate: true }; }
    }
  }

  const sStart = seg.startDate, sEnd = seg.endDate || seg.startDate;
  const pad = (d, n) => fmt_(new Date(new Date(d + 'T12:00:00').getTime() + n * 864e5));
  const live = trips.filter(t => (t.endDate || t.startDate) >= pad(today_(), -1));
  const code = String(seg.confirmation || '').trim().toUpperCase();
  const norm = (v) => String(v || '').trim().toUpperCase();
  // 1. same booking reference as a saved booking (one itinerary, several legs)
  let trip = code ? live.find(t => t.segments.some(s => norm(s.confirmation) === code)) : null;
  // 2. the return leg: goes back to where the trip started, within 45 days
  if (!trip && (type === 'flight' || type === 'train') && seg.from && seg.to) {
    trip = live.find(t => {
      const legs = t.segments.filter(s => s.type === 'flight' || s.type === 'train').sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
      return legs.length && norm(legs[0].from) === norm(seg.to) && legs.some(s => norm(s.to) === norm(seg.from)) &&
        sStart >= legs[0].startDate && daysUntil_(legs[0].startDate, sStart) <= 45;
    }) || null;
  }
  // 3. a hotel / car / leg during (or within 2 days of) a trip
  if (!trip) trip = live.find(t => t.endDate >= pad(sStart, -2) && t.startDate <= pad(sEnd, 2));
  const tSheet = tripsSheet_();
  if (!trip) {
    trip = { id: Utilities.getUuid().slice(0, 8), name: 'Trip', destination: '', startDate: sStart, endDate: sEnd,
      packing: '', createdAt: nowIso_(), updatedAt: nowIso_(), segments: [] };
  }
  const segment = {
    id: Utilities.getUuid().slice(0, 8), tripId: trip.id, type: type,
    title: String(seg.title || type).slice(0, 150), provider: seg.provider || '', number: seg.number || '',
    confirmation: seg.confirmation || '', startDate: sStart, startTime: seg.startTime || '',
    endDate: seg.endDate || '', endTime: seg.endTime || '', from: seg.from || '', to: seg.to || '',
    address: seg.address || '', details: String(seg.details || '').slice(0, 500), sourceRef: sourceRef || '', createdAt: nowIso_()
  };
  writeRow_(segmentsSheet_(), SEGMENT_COLUMNS, segment);
  if (!trip.destinationId) {
    const d = safe_(() => destinationForTrip_(trip.segments.concat([segment])), null);
    if (d) applyDestination_(trip, d);
  }
  refreshTrip_(trip, trip.segments.concat([segment]));
  saveTrip_(trip);
  log_('wilma', 'travel', segment.id, segment.title);

  // Calendar entry for the booking (deduplicated by addCalendarEvent_)
  try { if (auto_('travelCalendar')) addSegmentEvent_(segment, trip.name, sourceRef); } catch (e) { /* calendar issues shouldn't lose the booking */ }
  trip.segments = trip.segments.concat([segment]);
  try { travelPrep_(trip); } catch (e) { log_('wilma', 'error', '', 'Trip prep tasks: ' + e.message); }
  return { trip: trip, segment: segment, duplicate: false };
}

function saveTrip_(trip) {
  const row = Object.assign({}, trip);
  row.packing = trip.packing ? JSON.stringify(trip.packing) : '';
  row.prep = trip.prep && Object.keys(trip.prep).length ? JSON.stringify(trip.prep) : '';
  row.places = trip.places && trip.places.length ? JSON.stringify(trip.places) : '';
  delete row.segments;
  writeRow_(tripsSheet_(), TRIP_COLUMNS, row);
  if (!trip._row) trip._row = tripsSheet_().getLastRow();   // a new trip: later saves update this row
}

// ---------------------------------------------------------------------------
// Prep tasks: getting to and from the airport / station, booked a day ahead
// ---------------------------------------------------------------------------

const GROUND_OPTIONS = ['either', 'rideshare', 'parking', 'none'];

/**
 * Creates the "book your ride / parking" tasks for a trip, once each (recorded in the trip's prep column, so a
 * completed or deleted task isn't recreated). TRAVEL_GROUND: rideshare | parking | either (default) | none.
 */
function travelPrep_(trip) {
  const pref = GROUND_OPTIONS.indexOf(prop_('TRAVEL_GROUND', 'either')) >= 0 ? prop_('TRAVEL_GROUND', 'either') : 'either';
  if (pref === 'none') return [];
  const legs = (trip.segments || []).filter(s => (s.type === 'flight' || s.type === 'train') && /^\d{4}-\d{2}-\d{2}$/.test(s.startDate))
    .sort((a, b) => (a.startDate + (a.startTime || '') < b.startDate + (b.startTime || '') ? -1 : 1));
  if (!legs.length) return [];
  const out = legs[0];
  const back = legs.length > 1 ? legs[legs.length - 1] : null;
  if (out.startDate < today_()) return [];
  trip.prep = trip.prep || {};
  const made = [];
  const dayBefore = (d) => fmt_(new Date(new Date(d + 'T12:00:00').getTime() - 864e5));
  const station = (s) => s.from || (s.type === 'flight' ? 'the airport' : 'the station');
  const place = out.type === 'flight' ? 'airport' : 'station';
  const timeTxt = (s) => s.startTime ? fmt_(at_(parseDate_(s.startDate), s.startTime), 'EEE MMM d, h:mm a') : fmt_(new Date(s.startDate + 'T12:00:00'), 'EEE MMM d');
  const leaveBy = (s) => {
    if (!s.startTime) return '';
    const lead = s.type === 'flight' ? Number(prop_('AIRPORT_HOURS', '2.5')) : 0.75;
    return ' Aim to arrive by ' + fmt_(new Date(at_(parseDate_(s.startDate), s.startTime).getTime() - lead * 3600e3), 'h:mm a') + ' (plus travel time).';
  };
  const add = (key, task) => {
    if (trip.prep[key]) {
      // already created: keep its details current (e.g. the return flight arrived in a later email)
      const cur = trip.prep[key] !== 'skipped' && readTasks_().find(x => x.id === trip.prep[key]);
      if (cur && cur.status !== 'done' && (cur.details !== task.details || (task.due && cur.due !== task.due))) {
        cur.details = task.details; if (task.due) cur.due = task.due; cur.updatedAt = nowIso_(); writeTask_(cur);
      }
      return;
    }
    const t = addTask_(Object.assign({ category: 'travel', priority: 'high', needsDecision: false, waitingOn: '', source: 'trip: ' + trip.name, sourceRef: out.sourceRef || '' }, task), 'wilma');
    trip.prep[key] = t ? t.id : 'skipped';
    if (t) made.push(t);
  };
  const outDue = out.startDate > today_() ? dayBefore(out.startDate) : today_();
  const trip_ = out.title + ' departs ' + timeTxt(out) + (out.from ? ' from ' + out.from : '') + '.';
  const home = back ? ' Home: ' + back.title + ' lands ' + fmt_(new Date((back.endDate || back.startDate) + 'T12:00:00'), 'EEE MMM d') + (back.endTime ? ' at ' + fmtHM_(back.endTime) : '') + '.' : '';
  // One task per trip for getting to and from the airport; when it's checked off the board asks which you chose
  // (trip.ground), which decides the parking prompts and ride-home reminder.
  const choice = trip.ground || (pref === 'parking' ? 'parking' : pref === 'rideshare' ? 'rideshare' : '');
  if (choice === 'parking') {
    add('ground-out:' + out.id, { title: 'Book ' + place + ' parking at ' + station(out), due: outDue,
      details: trip_ + ' Park ' + out.startDate + (back ? ' to ' + (back.endDate || back.startDate) : '') + '; booking a day ahead is usually cheaper.' + leaveBy(out) });
  } else if (choice === 'rideshare') {
    add('ground-out:' + out.id, { title: 'Reserve an Uber/Lyft to ' + station(out), due: outDue, details: trip_ + leaveBy(out) + home + (back ? ' Wilma reminds you to book the ride home as you land.' : '') });
  } else {
    add('ground-out:' + out.id, { title: 'Book ' + place + ' parking or a ride to ' + station(out), due: outDue, details: trip_ + leaveBy(out) + home });
  }
  // trips from before this change may still have a separate ride-home task: fold it into the one above
  if (back && trip.prep['ground-back:' + back.id] && trip.prep['ground-back:' + back.id] !== 'merged') {
    const old = readTasks_().find(x => x.id === trip.prep['ground-back:' + back.id]);
    if (old && old.status !== 'done') safe_(() => mutate_({ action: 'delete', id: old.id }), null);
    trip.prep['ground-back:' + back.id] = 'merged';
  }
  if (made.length || Object.keys(trip.prep).length) saveTrip_(trip);
  return made;
}

/** Once: prep tasks for trips that were saved before this existed. */
function backfillTravelPrep_() {
  if (prop_('TRAVEL_PREP_1', '')) return;
  upcomingTrips_().forEach(t => { try { travelPrep_(t); } catch (e) { /* skip one */ } });
  scriptProps_().setProperty('TRAVEL_PREP_1', today_());
}

function deleteSegment_(id) {
  const sh = segmentsSheet_();
  const seg = rows_(sh).find(s => s.id === id);
  if (!seg) throw new Error('Booking not found');
  sh.deleteRow(seg._row);
  const trip = readTrips_().find(t => t.id === seg.tripId);
  if (trip && !trip.segments.length) deleteTrip_(trip.id);
  else if (trip) { refreshTrip_(trip, trip.segments); trip.packing = trip.packing ? JSON.stringify(trip.packing) : ''; writeRow_(tripsSheet_(), TRIP_COLUMNS, trip); }
}

function deleteTrip_(id) {
  const tSheet = tripsSheet_(), sSheet = segmentsSheet_();
  rows_(sSheet).filter(s => s.tripId === id).reverse().forEach(s => sSheet.deleteRow(s._row));
  rows_(tSheet).filter(t => t.id === id).reverse().forEach(t => tSheet.deleteRow(t._row));
}

function setTripPurpose_(id, purpose) {
  const trip = readTrips_().find(t => t.id === id);
  if (!trip) throw new Error('Trip not found');
  trip.purpose = ['work', 'personal', 'mixed'].indexOf(purpose) >= 0 ? purpose : 'personal';
  trip.packing = trip.packing ? JSON.stringify(trip.packing) : '';
  writeRow_(tripsSheet_(), TRIP_COLUMNS, trip);
}

function renameTrip_(id, name) {
  const trip = readTrips_().find(t => t.id === id);
  if (!trip) throw new Error('Trip not found');
  trip.name = String(name || '').slice(0, 80) || trip.name;
  trip.packing = trip.packing ? JSON.stringify(trip.packing) : '';
  writeRow_(tripsSheet_(), TRIP_COLUMNS, trip);
}

const PACKING_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['weatherNote', 'sections'],
  properties: {
    weatherNote: { type: 'string', description: 'One line on the weather for the trip: from the forecast if given, otherwise typical for the season.' },
    sections: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'items'],
        properties: { name: { type: 'string' }, items: { type: 'array', items: { type: 'string' } } }
      }
    }
  }
};

/** Creates (or recreates) the packing checklist for a trip. */
function buildPacking_(trip) {
  const nights = trip.endDate && trip.startDate ? Math.max(daysUntil_(trip.startDate, trip.endDate), 0) : null;
  const fc = safe_(() => tripForecast_(trip), null);
  const prefs = safe_(weatherPrefs_, {});
  const prompt = [
    'Create a practical packing checklist for this trip. ' + (fc
      ? 'Base clothing on the FORECAST below for the trip dates, '
      : 'Base clothing on the TYPICAL weather for the destination and time of year (no forecast is available yet), ') +
    'the trip length, and the bookings (e.g. car rental, flights).',
    'Respect the user\'s clothing preferences: ' + JSON.stringify({ runs: prefs.runs, notes: prefs.style, workDressCode: prefs.workStyle, personalStyle: prefs.personalStyle }),
    'Trip purpose: ' + (trip.purpose || 'personal') + ' (use the work dress code for work days).',
    'Pick clothing from the user\'s WARDROBE by item name where suitable (e.g. "Grey quilted puffer"); avoid packing near-duplicates.',
    'If something the forecast or purpose needs is not in the wardrobe, put it in a section named "Consider buying". If the',
    'wardrobe is empty, give generic items instead.',
    'WARDROBE (use = work / play / both: for a work trip pack work items for work days and play items for free time; for a personal trip, play items): ' + JSON.stringify(safe_(wardrobeForPrompt_, [])),
    'Tailor it to the user and any family members mentioned in what you know about them.',
    'Keep it concise: 5-8 sections, short item names, quantities where useful (e.g. "Socks ×5").',
    'Include a "Before you leave" section (e.g. hold mail, chargers, check-in, passport if international).',
    '', 'TRIP: ' + JSON.stringify({ name: trip.name, destination: trip.destination, startDate: trip.startDate, endDate: trip.endDate, nights: nights,
      bookings: trip.segments.map(s => ({ type: s.type, title: s.title, from: s.from, to: s.to, startDate: s.startDate, details: s.details })) }),
    fc ? 'FORECAST (°' + fc.unit + ', ' + fc.place + '): ' + JSON.stringify(fc.days) : ''
  ].join('\n');
  const res = callClaude_(systemPrompt_(), [{ type: 'text', text: prompt }], PACKING_SCHEMA, 6000, 'packing');
  const packing = {
    weatherNote: res.weatherNote,
    forecast: !!fc,
    generatedAt: nowIso_(),
    sections: res.sections.map(sec => ({ name: sec.name, items: sec.items.map(t => ({ text: t, done: false })) }))
  };
  trip.packing = JSON.stringify(packing);
  writeRow_(tripsSheet_(), TRIP_COLUMNS, trip);
  trip.packing = packing;
  return packing;
}

function togglePacking_(tripId, section, index, done) {
  const trip = readTrips_().find(t => t.id === tripId);
  if (!trip || !trip.packing) throw new Error('Packing list not found');
  const sec = trip.packing.sections[Number(section)];
  if (!sec || !sec.items[Number(index)]) throw new Error('Item not found');
  sec.items[Number(index)].done = !!done;
  trip.packing = JSON.stringify(trip.packing);
  writeRow_(tripsSheet_(), TRIP_COLUMNS, trip);
}

function upcomingTrips_() {
  const today = today_();
  return readTrips_().filter(t => (t.endDate || t.startDate) >= today);
}

/** Daily: packing list 7 days out, trip heads-up 3 days out. */
function travelDaily_() {
  safe_(backfillTravelPrep_, null);
  const today = today_();
  upcomingTrips_().forEach(t => {
    try { travelPrep_(t); } catch (e) { /* not fatal */ }   // once per leg; recorded on the trip
    const d = daysUntil_(today, t.startDate);
    if (d >= 0 && d <= 7 && !t.packing && auto_('travelPacking')) {
      try {
        buildPacking_(t);
        notify_('🧳 Packing list ready', t.name + ' starts ' + fmt_(new Date(t.startDate + 'T12:00:00'), 'EEE MMM d'), { url: './?tab=trips', tag: 'trip-' + t.id });
      } catch (e) { log_('wilma', 'error', '', 'Packing list: ' + e.message); }
    }
    if (d === 3 && auto_('travelHeadsup')) {
      notify_('🧳 ' + t.name + ' in 3 days', t.segments.length + ' booking' + (t.segments.length === 1 ? '' : 's') +
        ' saved. Check your packing list.', { url: './?tab=trips', tag: 'trip-' + t.id });
    }
  });
}

/** Hours before departure to be at the airport (setting) or station. */
function lead_(s) { return s.type === 'flight' ? Number(prop_('AIRPORT_HOURS', '2.5')) : 0.75; }

/** Every 5 minutes (from checkReminders_): check-in and leave-for-the-airport reminders. */
function travelReminders_(reminded) {
  const now = Date.now();
  const airportLead = Number(prop_('AIRPORT_HOURS', '2.5'));
  upcomingTrips_().forEach(t => t.segments.forEach(s => {
    if (!s.startTime || (s.type !== 'flight' && s.type !== 'train')) return;
    const dt = parseDate_(s.startDate);
    const dep = at_(dt, s.startTime).getTime();   // as printed; assumes your home time zone
    const hoursTo = (dep - now) / 3600000;
    const checkKey = 'checkin|' + s.id, leaveKey = 'leave|' + s.id;
    if (s.type === 'flight' && hoursTo <= 24 && hoursTo > 23.4 && !reminded[checkKey] && auto_('travelCheckin')) {
      reminded[checkKey] = now;
      notify_('✈️ Check in now: ' + s.title, 'Departs ' + fmt_(new Date(dep), 'EEE h:mm a') + (s.confirmation ? ' · Conf ' + s.confirmation : ''),
        { url: './?tab=trips', tag: 'checkin-' + s.id });
    }
    const legs = t.segments.filter(x => x.type === 'flight' || x.type === 'train');
    // outbound: ask where they parked, about 30 minutes after they'd expect to reach the airport
    const parkingTrip = t.ground ? t.ground === 'parking' : prop_('TRAVEL_GROUND', 'either') !== 'rideshare';
    if (s === legs[0] && !t.parking && auto_('parkingPrompt') && parkingTrip) {
      const ask = dep - (lead_(s) - 0.5) * 3600e3;
      const askKey = 'parkask|' + s.id;
      if (now >= ask && now < dep + 3600e3 && !reminded[askKey]) {
        reminded[askKey] = now;
        notify_('🅿️ Parked at the airport?', 'Save your spot (e.g. West 5G) so Wilma can remind you when you get back.', { url: './?tab=trips&park=' + t.id, tag: 'parkask-' + t.id });
      }
    }
    // return: the spot, 60 minutes before you'll need the car (about 20 minutes after landing)
    if (t.ground === 'rideshare' && legs.length > 1 && s === legs[legs.length - 1] && auto_('rideHome')) {
      const arr = s.endTime ? at_(parseDate_(s.endDate || s.startDate), s.endTime).getTime() : dep + 2 * 3600e3;
      const rideKey = 'ridehome|' + s.id;
      if (now >= arr - 15 * 60e3 && now <= arr + 2 * 3600e3 && !reminded[rideKey]) {
        reminded[rideKey] = now;
        notify_('🚕 Landing soon: book your ride home', s.title + ' lands ' + fmt_(new Date(arr), 'h:mm a') + (s.to ? ' at ' + s.to : '') + '.', { url: './?tab=trips', tag: 'ride-' + t.id });
      }
    }
    if (t.parking && t.ground !== 'rideshare' && t.ground !== 'dropoff' && legs.length > 1 && s === legs[legs.length - 1] && auto_('parkingReturn')) {
      const arr = s.endTime ? at_(parseDate_(s.endDate || s.startDate), s.endTime).getTime() : dep + 2 * 3600e3;
      const needed = arr + 20 * 60e3;
      const parkKey = 'park|' + s.id;
      if (now >= needed - 60 * 60e3 && now <= needed + 3 * 3600e3 && !reminded[parkKey]) {
        reminded[parkKey] = now;
        notify_('🅿️ Your car: ' + t.parking, 'You parked at ' + t.parking + (s.to ? ' (' + s.to + ')' : '') + '. ' + s.title + ' lands ' + fmt_(new Date(arr), 'h:mm a') + '.', { url: './?tab=trips', tag: 'park-' + t.id });
      }
    }
    const groundId = t.prep && t.prep['ground-out:' + s.id];
    const groundKey = 'ground|' + s.id;
    if (groundId && hoursTo <= 26 && hoursTo > 23.4 && !reminded[groundKey] && auto_('travelGroundPush')) {
      const task = readTasks_().find(x => x.id === groundId);
      if (task && task.status !== 'done') {
        reminded[groundKey] = now;
        notify_('🚕 ' + task.title, 'For ' + s.title + ' tomorrow at ' + fmt_(new Date(dep), 'h:mm a') + '.', { url: './?tab=today', tag: 'ground-' + s.id });
      }
    }
    const lead = s.type === 'flight' ? airportLead : 0.75;
    if (hoursTo <= lead + 0.5 && hoursTo > lead && !reminded[leaveKey] && auto_('travelLeave')) {
      reminded[leaveKey] = now;
      notify_(s.type === 'flight' ? '🚕 Time to head to the airport' : '🚆 Time to head to the station',
        s.title + ' departs ' + fmt_(new Date(dep), 'h:mm a') + (s.from ? ' from ' + s.from : ''), { url: './?tab=trips', tag: 'leave-' + s.id });
    }
  }));
}

// ---------------------------------------------------------------------------
// Places: key addresses for a trip, each opened in Google Maps (plain links: no API key)
// ---------------------------------------------------------------------------

/**
 * Airports / stations, hotel, rental car pickup, addresses of calendar events during the trip (an office, a plant,
 * a venue) and places the user added. Each has a label and the text to search for in Google Maps.
 */
function tripPlaces_(trip, events) {
  const out = [];
  const seen = {};
  const add = (p) => {
    const q = String(p.query || '').trim();
    const k = q.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!q || seen[k]) return;
    seen[k] = true;
    out.push(Object.assign({ source: 'auto' }, p, { query: q }));
  };
  const dest = trip.destinationId ? readDestinations_().find(d => d.id === trip.destinationId) : null;
  if (dest) add({ kind: 'destination', label: 'Destination · ' + dest.name, query: dest.address || dest.name, destinationId: dest.id });
  const segs = (trip.segments || []).slice().sort((a, b) => (a.startDate + (a.startTime || '') < b.startDate + (b.startTime || '') ? -1 : 1));
  const legs = segs.filter(s => s.type === 'flight' || s.type === 'train');
  const term = (code, type) => {
    const c = String(code || '').trim();
    if (!c) return '';
    return type === 'flight' ? (/^[A-Z]{3}$/i.test(c) ? c.toUpperCase() + ' airport' : c + (/airport/i.test(c) ? '' : ' airport')) : c + (/station/i.test(c) ? '' : ' station');
  };
  legs.forEach((s, i) => {
    if (i === 0 && s.from) add({ kind: s.type === 'flight' ? 'airport' : 'station', label: (s.type === 'flight' ? 'Departure airport' : 'Departure station') + ' · ' + s.from, query: term(s.from, s.type) });
    if (s.to) add({ kind: s.type === 'flight' ? 'airport' : 'station', label: (i === legs.length - 1 && legs.length > 1 ? 'Home ' : 'Arrival ') + (s.type === 'flight' ? 'airport' : 'station') + ' · ' + s.to, query: term(s.to, s.type) });
  });
  const arrival = legs[0] && legs[0].to ? term(legs[0].to, legs[0].type) : (trip.destination || '');
  segs.forEach(s => {
    if (s.type === 'hotel') add({ kind: 'hotel', label: 'Hotel · ' + (s.provider || s.title), query: s.address || [s.title, trip.destination].filter(Boolean).join(', ') });
    if (s.type === 'car') add({ kind: 'car', label: 'Rental car · ' + (s.provider || s.title), query: s.address || [s.provider || 'Rental car center', arrival ? 'near ' + arrival : ''].filter(Boolean).join(' ') });
    if (s.type === 'other' && s.address) add({ kind: 'place', label: s.title, query: s.address });
  });
  (events || []).forEach(e => {
    if (!e.location || e.date < trip.startDate || e.date > (trip.endDate || trip.startDate)) return;
    if (/^(✈️|🚆|🏨|🚗)/.test(e.title)) return;   // Wilma's own booking entries
    add({ kind: 'place', label: e.title + ' · ' + fmt_(new Date(e.start), 'EEE MMM d'), query: e.location });
  });
  if (!out.length && trip.destination) add({ kind: 'place', label: 'Destination · ' + trip.destination, query: trip.destination });
  (trip.places || []).forEach(p => add({ kind: 'place', label: p.label, query: p.address, source: 'manual', id: p.id }));
  return out;
}

function addTripPlace_(tripId, label, address) {
  const trip = readTrips_().find(t => t.id === tripId);
  if (!trip) throw new Error('Trip not found');
  address = String(address || '').trim().slice(0, 300);
  if (!address) throw new Error('Give an address or place name');
  trip.places = (trip.places || []).concat([{ id: Utilities.getUuid().slice(0, 6), label: String(label || address).trim().slice(0, 80), address: address }]).slice(-20);
  saveTrip_(trip);
  return trip.places;
}

function deleteTripPlace_(tripId, placeId) {
  const trip = readTrips_().find(t => t.id === tripId);
  if (!trip) throw new Error('Trip not found');
  trip.places = (trip.places || []).filter(p => p.id !== placeId);
  saveTrip_(trip);
  return trip.places;
}

// ---------------------------------------------------------------------------
// Saved destinations: the places you travel to (an office, plant, client site, family's house) — not hotels,
// airports or rental counters. Assign one to a trip; trips into its usual airport get it automatically.
// ---------------------------------------------------------------------------

const DEST_COLUMNS = ['id', 'name', 'address', 'airport', 'kind', 'notes', 'timesUsed', 'lastUsed', 'createdAt', 'updatedAt'];

function destinationsSheet_() { return trackedSheet_('Destinations', DEST_COLUMNS); }

function readDestinations_() {
  return rows_(destinationsSheet_()).map(d => {
    d.timesUsed = Number(d.timesUsed) || 0;
    d.lastUsed = d.lastUsed ? cleanDate_(d.lastUsed) : '';
    d.airport = String(d.airport || '').toUpperCase();
    return d;
  });
}

function saveDestination_(d) {
  d = d || {};
  const name = String(d.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Give the destination a name');
  const all = readDestinations_();
  let rec = d.id ? all.find(x => x.id === d.id) : all.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (d.id && !rec) throw new Error('That destination no longer exists.');
  rec = rec || { id: 'd' + Utilities.getUuid().slice(0, 7), timesUsed: 0, lastUsed: '', createdAt: nowIso_() };
  Object.assign(rec, {
    name: name, address: String(d.address || '').trim().slice(0, 300),
    airport: String(d.airport || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4),
    kind: d.kind === 'personal' ? 'personal' : 'work', notes: String(d.notes || '').trim().slice(0, 500), updatedAt: nowIso_()
  });
  writeRow_(destinationsSheet_(), DEST_COLUMNS, rec);
  log_('me', 'destination', rec.id, rec.name);
  return rec;
}

/** Deletes a saved destination; trips that used it keep their bookings and just lose the link. */
function deleteDestination_(id) {
  const rec = readDestinations_().find(x => x.id === id);
  if (!rec) throw new Error('That destination no longer exists.');
  readTrips_().filter(t => t.destinationId === id).forEach(t => { t.destinationId = ''; saveTrip_(t); });
  destinationsSheet_().deleteRow(rec._row);
}

function applyDestination_(trip, d) {
  trip.destinationId = d.id;
  trip.destination = d.name;
  if (!trip.name || trip.name === 'Trip' || /^Trip to /.test(trip.name)) trip.name = 'Trip to ' + d.name;
  if (!trip.purpose && d.kind === 'work') trip.purpose = 'work';
  const sh = destinationsSheet_();
  const cur = readDestinations_().find(x => x.id === d.id);
  if (cur) { cur.timesUsed = (cur.timesUsed || 0) + 1; cur.lastUsed = trip.startDate || today_(); writeRow_(sh, DEST_COLUMNS, cur); }
}

/** Assigns (or with an empty id, removes) a trip's saved destination. */
function setTripDestination_(tripId, destId) {
  const trip = readTrips_().find(t => t.id === tripId);
  if (!trip) throw new Error('Trip not found');
  if (!destId) {
    trip.destinationId = '';
    if (/^Trip to /.test(trip.name)) { trip.name = 'Trip'; trip.destination = ''; refreshTrip_(trip, trip.segments); }
  } else {
    const d = readDestinations_().find(x => x.id === destId);
    if (!d) throw new Error('That destination no longer exists.');
    if (/^Trip to /.test(trip.name) || trip.name === 'Trip') trip.name = '';   // let it take the destination's name
    applyDestination_(trip, d);
  }
  saveTrip_(trip);
  return trip;
}

/** The saved destination for a new trip: the only one whose usual airport is where the trip flies in. */
function destinationForTrip_(segs) {
  const legs = segs.filter(s => s.type === 'flight' || s.type === 'train').sort((a, b) => (a.startDate + (a.startTime || '') < b.startDate + (b.startTime || '') ? -1 : 1));
  const arrive = legs.length ? String(legs[0].to || '').trim().toUpperCase() : '';
  if (!arrive) return null;
  const matches = readDestinations_().filter(d => d.airport && d.airport === arrive);
  return matches.length === 1 ? matches[0] : null;
}

/** Saved destinations that could fit a trip (same arrival airport), for one-tap assignment on the board. */
function destinationSuggestions_(trip, dests) {
  if (trip.destinationId) return [];
  const legs = (trip.segments || []).filter(s => s.type === 'flight' || s.type === 'train').sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
  const arrive = legs.length ? String(legs[0].to || '').toUpperCase() : '';
  return arrive ? dests.filter(d => d.airport === arrive).map(d => d.id) : [];
}

/** The calendar title Wilma uses for a booking. */
function segmentEventTitle_(segment) {
  if (segment.type === 'flight' || segment.type === 'train') return (segment.type === 'flight' ? '✈️ ' : '🚆 ') + segment.title;
  if (segment.type === 'hotel') return '🏨 Check in: ' + segment.title;
  if (segment.type === 'car') return '🚗 Pick up car: ' + (segment.provider || segment.title);
  return '';
}

function addSegmentEvent_(segment, tripName, sourceRef) {
  calendarChanged_();
  const sStart = segment.startDate, type = segment.type;
  if (type === 'flight' || type === 'train') {
    addCalendarEvent_({ title: segmentEventTitle_(segment), date: sStart, startTime: segment.startTime,
      endTime: segment.endDate && segment.endDate !== sStart ? '' : segment.endTime, location: segment.from,
      notes: [segment.provider, segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.details].filter(Boolean).join(' · ') },
      'Trip: ' + tripName, sourceRef || '');
  } else if (type === 'hotel') {
    addCalendarEvent_({ title: segmentEventTitle_(segment), date: sStart, startTime: '', endTime: '', location: segment.address,
      notes: [segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.endDate ? 'Check out ' + segment.endDate : '', segment.details].filter(Boolean).join(' · ') },
      'Trip: ' + tripName, sourceRef || '');
  } else if (type === 'car') {
    addCalendarEvent_({ title: segmentEventTitle_(segment), date: sStart, startTime: segment.startTime, endTime: '',
      location: segment.address, notes: [segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.details].filter(Boolean).join(' · ') },
      'Trip: ' + tripName, sourceRef || '');
  }
}

/** Removes Wilma's calendar entry for a booking (matched by title, within a day of its date). */
function removeSegmentEvent_(segment) {
  calendarChanged_();
  const title = segmentEventTitle_(segment);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(segment.startDate || '')) return;
  const cal = CalendarApp.getCalendarById(prop_('CALENDAR_ID'));
  if (!cal) return;
  const day = calDay_(cal, segment.startDate);
  cal.getEvents(new Date(day.getTime() - 864e5), new Date(day.getTime() + 2 * 864e5))
    .filter(e => e.getTitle() === title && !e.isRecurringEvent() && /Added by Wilma/.test(e.getDescription() || ''))
    .forEach(e => e.deleteEvent());
}

/** Corrects a booking (dates, times, name, address, confirmation) and moves its calendar entry. */
function updateSegment_(id, p) {
  const sh = segmentsSheet_();
  const seg = readTrips_().flatMap(t => t.segments).find(s => s.id === id);
  if (!seg) throw new Error('Booking not found');
  const before = Object.assign({}, seg);
  const date = (v) => { v = String(v || '').trim(); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Dates must be YYYY-MM-DD'); return v; };
  const time = (v) => { v = String(v || '').trim(); if (v && !/^\d{1,2}:\d{2}$/.test(v)) throw new Error('Times must be HH:MM'); return v; };
  if (p.startDate !== undefined) { seg.startDate = date(p.startDate); if (!seg.startDate) throw new Error('A booking needs a start date'); }
  if (p.endDate !== undefined) seg.endDate = date(p.endDate);
  if (p.startTime !== undefined) seg.startTime = time(p.startTime);
  if (p.endTime !== undefined) seg.endTime = time(p.endTime);
  ['title', 'address', 'confirmation', 'provider', 'from', 'to', 'details'].forEach(k => { if (p[k] !== undefined) seg[k] = String(p[k]).trim().slice(0, k === 'details' ? 500 : 150); });
  delete seg.tripName;
  writeRow_(sh, SEGMENT_COLUMNS, seg);
  const trip = readTrips_().find(t => t.id === seg.tripId);
  if (trip) { refreshTrip_(trip, trip.segments); saveTrip_(trip); }
  const moved = ['startDate', 'startTime', 'endDate', 'endTime', 'title', 'provider', 'address'].some(k => String(before[k] || '') !== String(seg[k] || ''));
  if (moved) {
    try { removeSegmentEvent_(before); if (auto_('travelCalendar')) addSegmentEvent_(seg, trip ? trip.name : 'Trip', seg.sourceRef); } catch (e) { log_('wilma', 'error', '', 'Moving calendar entry: ' + e.message); }
    if (trip) { try { travelPrep_(trip); } catch (e) { /* not fatal */ } }
  }
  log_('me', 'travel-edit', seg.id, seg.title + ' ' + seg.startDate);
  return seg;
}

// ---------------------------------------------------------------------------
// Where I parked: a short note per trip (e.g. "West 5G"), shown on the way home
// ---------------------------------------------------------------------------

/** The trip a "where I parked" note belongs to: underway, or starting within two days (else the next one). */
function currentTrip_() {
  const today = today_(), soon = fmt_(new Date(Date.now() + 2 * 864e5));
  const ups = upcomingTrips_();
  return ups.find(t => t.startDate <= today && (t.endDate || t.startDate) >= today) || ups.find(t => t.startDate <= soon) || ups[0] || null;
}

function setTripParking_(tripId, spot) {
  const trip = tripId ? readTrips_().find(t => t.id === tripId) : currentTrip_();
  if (!trip) throw new Error('No upcoming trip to save the parking spot on.');
  trip.parking = String(spot || '').trim().slice(0, 60);
  trip.parkedAt = trip.parking ? nowIso_() : '';
  if (trip.parking) trip.ground = 'parking';   // saving a spot means they parked
  saveTrip_(trip);
  log_('me', 'parking', trip.id, trip.parking || '(cleared)');
  return trip;
}

// ---------------------------------------------------------------------------
// How you're getting to the airport (asked when the parking / ride task is checked off)
// ---------------------------------------------------------------------------

const GROUND_CHOICES = ['parking', 'rideshare', 'dropoff', 'other'];

/** Records how the user is getting to the airport for a trip, by trip id or by its parking/ride task's id. */
function setTripGround_(p) {
  const trips = readTrips_();
  const trip = p.id ? trips.find(t => t.id === p.id) : trips.find(t => Object.keys(t.prep || {}).some(k => /^ground-out:/.test(k) && t.prep[k] === p.taskId));
  if (!trip) throw new Error('Trip not found');
  trip.ground = GROUND_CHOICES.indexOf(p.choice) >= 0 ? p.choice : '';
  saveTrip_(trip);
  log_('me', 'trip-ground', trip.id, trip.ground || '(not set)');
  return trip;
}

/** Whether the parking task belongs to a trip (so the board can ask how you're getting there when it's done). */
function groundTaskIds_() {
  const ids = {};
  upcomingTrips_().forEach(t => Object.keys(t.prep || {}).forEach(k => { if (/^ground-out:/.test(k) && t.prep[k] && t.prep[k] !== 'skipped') ids[t.prep[k]] = t.id; }));
  return ids;
}
