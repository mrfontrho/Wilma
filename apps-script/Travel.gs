/**
 * Trip hub: flight / hotel / car / train bookings found in emails (or told to Ask Wilma) are grouped
 * into trips. Wilma adds calendar entries, check-in and leave-for-the-airport notifications, and an
 * AI packing list. No external travel APIs: times are as printed on the confirmation, and the
 * packing list uses typical weather for the destination and season.
 */

const TRIP_COLUMNS = ['id', 'name', 'destination', 'startDate', 'endDate', 'packing', 'createdAt', 'updatedAt', 'purpose'];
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
  const locked = trip.name && trip.name !== 'Trip' && !/^Trip to /.test(trip.name);   // renamed by the user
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
      if (sameConf || sameTitle) return { trip: t, segment: s, duplicate: true };
    }
  }

  const sStart = seg.startDate, sEnd = seg.endDate || seg.startDate;
  const pad = (d, n) => fmt_(new Date(new Date(d + 'T12:00:00').getTime() + n * 864e5));
  let trip = trips.find(t => t.endDate >= pad(sStart, -2) && t.startDate <= pad(sEnd, 2) && t.endDate >= today_());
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
  refreshTrip_(trip, trip.segments.concat([segment]));
  const packing = trip.packing;
  trip.packing = packing ? JSON.stringify(packing) : '';
  writeRow_(tSheet, TRIP_COLUMNS, trip);
  trip.packing = packing;
  log_('wilma', 'travel', segment.id, segment.title);

  // Calendar entry for the booking (deduplicated by addCalendarEvent_)
  try {
    if (type === 'flight' || type === 'train') {
      addCalendarEvent_({ title: (type === 'flight' ? '✈️ ' : '🚆 ') + segment.title, date: sStart, startTime: segment.startTime,
        endTime: segment.endDate && segment.endDate !== sStart ? '' : segment.endTime, location: segment.from,
        notes: [segment.provider, segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.details].filter(Boolean).join(' · ') },
        'Trip: ' + trip.name, sourceRef || '');
    } else if (type === 'hotel') {
      addCalendarEvent_({ title: '🏨 Check in: ' + segment.title, date: sStart, startTime: '', endTime: '', location: segment.address,
        notes: [segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.endDate ? 'Check out ' + segment.endDate : '', segment.details].filter(Boolean).join(' · ') },
        'Trip: ' + trip.name, sourceRef || '');
    } else if (type === 'car') {
      addCalendarEvent_({ title: '🚗 Pick up car: ' + (segment.provider || segment.title), date: sStart, startTime: segment.startTime, endTime: '',
        location: segment.address, notes: [segment.confirmation ? 'Conf: ' + segment.confirmation : '', segment.details].filter(Boolean).join(' · ') },
        'Trip: ' + trip.name, sourceRef || '');
    }
  } catch (e) { /* calendar issues shouldn't lose the booking */ }
  return { trip: trip, segment: segment, duplicate: false };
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
  const today = today_();
  upcomingTrips_().forEach(t => {
    const d = daysUntil_(today, t.startDate);
    if (d >= 0 && d <= 7 && !t.packing) {
      try {
        buildPacking_(t);
        notify_('🧳 Packing list ready', t.name + ' starts ' + fmt_(new Date(t.startDate + 'T12:00:00'), 'EEE MMM d'), { url: './?tab=trips', tag: 'trip-' + t.id });
      } catch (e) { log_('wilma', 'error', '', 'Packing list: ' + e.message); }
    }
    if (d === 3) {
      notify_('🧳 ' + t.name + ' in 3 days', t.segments.length + ' booking' + (t.segments.length === 1 ? '' : 's') +
        ' saved. Check your packing list.', { url: './?tab=trips', tag: 'trip-' + t.id });
    }
  });
}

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
    if (s.type === 'flight' && hoursTo <= 24 && hoursTo > 23.4 && !reminded[checkKey]) {
      reminded[checkKey] = now;
      notify_('✈️ Check in now: ' + s.title, 'Departs ' + fmt_(new Date(dep), 'EEE h:mm a') + (s.confirmation ? ' · Conf ' + s.confirmation : ''),
        { url: './?tab=trips', tag: 'checkin-' + s.id });
    }
    const lead = s.type === 'flight' ? airportLead : 0.75;
    if (hoursTo <= lead + 0.5 && hoursTo > lead && !reminded[leaveKey]) {
      reminded[leaveKey] = now;
      notify_(s.type === 'flight' ? '🚕 Time to head to the airport' : '🚆 Time to head to the station',
        s.title + ' departs ' + fmt_(new Date(dep), 'h:mm a') + (s.from ? ' from ' + s.from : ''), { url: './?tab=trips', tag: 'leave-' + s.id });
    }
  }));
}
