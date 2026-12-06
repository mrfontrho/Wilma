/**
 * Wardrobe database and outfit-selfie review.
 *
 * A selfie of the day's outfit is sent to Claude (the photo itself is not stored). Claude reviews the
 * outfit against today's weather, locations and plans, and lists the clothing it can see. Items are
 * matched to the existing wardrobe (times worn / last worn updated) or added as new items.
 * The wardrobe is then used for daily outfit advice and trip packing lists.
 */

const WARDROBE_COLUMNS = ['id', 'name', 'category', 'color', 'warmth', 'waterproof', 'formality', 'notes',
  'timesWorn', 'lastWorn', 'createdAt', 'updatedAt', 'source'];
const WARDROBE_CATEGORIES = ['outerwear', 'top', 'layer', 'bottom', 'dress', 'footwear', 'accessory', 'activewear', 'other'];
const FORMALITY = ['casual', 'smart casual', 'business', 'formal', 'athletic'];

function wardrobeSheet_() { return dataSheet_('Wardrobe', WARDROBE_COLUMNS); }

function readWardrobe_() {
  return rows_(wardrobeSheet_()).map(w => {
    w.warmth = Number(w.warmth) || 0;
    w.timesWorn = Number(w.timesWorn) || 0;
    w.waterproof = bool_(w.waterproof);
    if (w.lastWorn && String(w.lastWorn).length > 10) w.lastWorn = fmt_(new Date(w.lastWorn));
    return w;
  });
}

function cleanItem_(it) {
  return {
    name: String(it.name || '').trim().slice(0, 100),
    category: WARDROBE_CATEGORIES.indexOf(it.category) >= 0 ? it.category : 'other',
    color: String(it.color || '').trim().slice(0, 40),
    warmth: Math.min(Math.max(Math.round(Number(it.warmth) || 0), 0), 5),
    waterproof: bool_(it.waterproof),
    formality: FORMALITY.indexOf(it.formality) >= 0 ? it.formality : 'casual',
    notes: String(it.notes || '').trim().slice(0, 300)
  };
}

/** Add or update an item (by id). */
function saveWardrobeItem_(it, source) {
  const sh = wardrobeSheet_();
  const clean = cleanItem_(it);
  if (!clean.name) throw new Error('Give the item a name');
  const all = readWardrobe_();
  let rec = it.id ? all.find(w => w.id === it.id) : null;
  if (!rec && !it.id) {
    rec = all.find(w => w.name.toLowerCase() === clean.name.toLowerCase() && String(w.color).toLowerCase() === clean.color.toLowerCase()) || null;
  }
  if (it.id && !rec) throw new Error('Item not found');
  rec = rec || { id: 'w' + Utilities.getUuid().slice(0, 7), timesWorn: 0, lastWorn: '', createdAt: nowIso_(), source: source || 'me' };
  Object.assign(rec, clean, { updatedAt: nowIso_() });
  writeRow_(sh, WARDROBE_COLUMNS, rec);
  return rec;
}

function deleteWardrobeItem_(id) {
  const sh = wardrobeSheet_();
  const rec = readWardrobe_().find(w => w.id === id);
  if (!rec) throw new Error('Item not found');
  sh.deleteRow(rec._row);
}

function wardrobeForPrompt_() {
  return readWardrobe_().map(w => ({
    id: w.id, name: w.name, category: w.category, color: w.color, warmth: w.warmth,
    waterproof: w.waterproof, formality: w.formality, notes: w.notes || undefined, timesWorn: w.timesWorn
  }));
}

function reviewSchema_() {
  return {
    type: 'object', additionalProperties: false,
    required: ['isOutfitPhoto', 'items', 'woreSummary', 'weatherFit', 'verdict', 'summary', 'good', 'improve', 'later'],
    properties: {
      isOutfitPhoto: { type: 'boolean', description: 'False if no clothing is visible.' },
      items: {
        type: 'array', description: 'Every distinct clothing item / accessory visible.',
        items: {
          type: 'object', additionalProperties: false,
          required: ['matchId', 'name', 'category', 'color', 'warmth', 'waterproof', 'formality', 'notes'],
          properties: {
            matchId: { type: 'string', description: 'id of the SAME item in the existing wardrobe if it is clearly that item, else empty.' },
            name: { type: 'string', description: 'Short descriptive name, e.g. "Grey quilted puffer jacket".' },
            category: { type: 'string', enum: WARDROBE_CATEGORIES },
            color: { type: 'string' },
            warmth: { type: 'integer', description: '0 (minimal) to 5 (very warm).' },
            waterproof: { type: 'boolean' },
            formality: { type: 'string', enum: FORMALITY },
            notes: { type: 'string', description: 'Distinguishing detail (material, fit, pattern). Short.' }
          }
        }
      },
      woreSummary: { type: 'string', description: 'One line describing the whole outfit, e.g. "Grey puffer, navy sweater, jeans, white sneakers".' },
      weatherFit: { type: 'integer', description: '1-10: how well the outfit suits today\'s weather, plans and dress code.' },
      verdict: { type: 'string', enum: ['great', 'good', 'okay', 'rethink'] },
      summary: { type: 'string', description: 'One or two sentences.' },
      good: { type: 'array', items: { type: 'string' } },
      improve: { type: 'array', items: { type: 'string' }, description: 'Specific changes, preferring items they own. Empty if none.' },
      later: { type: 'array', items: { type: 'string' }, description: 'Tips for later today (evening drop, rain at pickup). Empty if none.' }
    }
  };
}

/** image: { mediaType, data(base64) } */
function reviewOutfitPhoto_(image, note) {
  if (!image || !image.data || !/^image\/(jpeg|png|webp|gif)$/.test(image.mediaType || '')) throw new Error('Please send a photo');
  const w = safe_(weatherNow_, null);
  const rec = JSON.parse(prop_('WEATHER_OUTFIT', 'null'));
  const prefs = weatherPrefs_();
  const events = safe_(() => upcomingEvents_(1).filter(e => e.date === today_())
    .map(e => ({ title: e.title, time: e.allDay ? 'all day' : e.time, location: e.location })), []);
  const prompt = [
    'This is the user\'s outfit photo for today (' + fmt_(new Date(), 'EEEE h:mm a') + '). Review ONLY the clothing: do not comment on',
    'the person\'s face, body, or appearance beyond what they are wearing.',
    '1. List each clothing item/accessory you can see. If an item is clearly the same as one in WARDROBE, set matchId to its id.',
    '2. Judge how well it suits today\'s weather (feels-like temps, rain, wind) at today\'s locations, their plans, and the dress code',
    '   for the location type (work vs personal). Use their preferences and feedback history (e.g. they run cold).',
    '3. Be specific and kind; suggest swaps from their own wardrobe where possible.',
    note ? 'User note: ' + String(note).slice(0, 300) : '',
    '', 'TODAY: ' + JSON.stringify(w && !w.needsLocation ? { unit: w.unit, locations: (w.locations || []).map(l => ({ name: l.name, type: l.type, notes: l.notes, current: l.current, today: l.today })) } : 'weather unavailable'),
    'DRESS CODES: ' + JSON.stringify({ work: prefs.workStyle, personal: prefs.personalStyle || prefs.style, runs: prefs.runs }),
    'TODAY\'S RECOMMENDATION: ' + JSON.stringify(rec && rec.date === today_() ? rec.outfit.summary : null),
    'CALENDAR: ' + JSON.stringify(events),
    'FEEDBACK HISTORY: ' + JSON.stringify(weatherFeedback_().slice(-10)),
    'WARDROBE: ' + JSON.stringify(wardrobeForPrompt_())
  ].join('\n');
  const content = [
    { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } },
    { type: 'text', text: prompt }
  ];
  const review = callClaude_(systemPrompt_(), content, reviewSchema_(), 6000, 'selfie');
  if (!review.isOutfitPhoto) return { review: review, added: 0, updated: 0 };

  // Update the wardrobe
  const sh = wardrobeSheet_();
  const all = readWardrobe_();
  const today = today_();
  const lastReview = JSON.parse(prop_('OUTFIT_REVIEW', 'null'));
  const alreadyCountedToday = lastReview && lastReview.date === today ? (lastReview.itemIds || []) : [];
  let added = 0, updated = 0;
  const itemIds = [];
  review.items.forEach(it => {
    const clean = cleanItem_(it);
    if (!clean.name) return;
    let existing = it.matchId ? all.find(w => w.id === it.matchId) : null;
    if (!existing) existing = all.find(w => w.name.toLowerCase() === clean.name.toLowerCase() && String(w.color).toLowerCase() === clean.color.toLowerCase());
    if (existing) {
      if (alreadyCountedToday.indexOf(existing.id) < 0) existing.timesWorn = (existing.timesWorn || 0) + 1;
      existing.lastWorn = today;
      ['color', 'notes'].forEach(k => { if (!existing[k] && clean[k]) existing[k] = clean[k]; });
      existing.updatedAt = nowIso_();
      writeRow_(sh, WARDROBE_COLUMNS, existing);
      itemIds.push(existing.id);
      updated++;
    } else {
      const rec2 = Object.assign({ id: 'w' + Utilities.getUuid().slice(0, 7), timesWorn: 1, lastWorn: today, createdAt: nowIso_(), updatedAt: nowIso_(), source: 'selfie' }, clean);
      writeRow_(sh, WARDROBE_COLUMNS, rec2);
      all.push(rec2);
      itemIds.push(rec2.id);
      added++;
    }
  });
  const stored = { date: today, at: nowIso_(), review: review, itemIds: itemIds.concat(alreadyCountedToday.filter(id => itemIds.indexOf(id) < 0)) };
  PropertiesService.getScriptProperties().setProperty('OUTFIT_REVIEW', JSON.stringify(stored));
  log_('me', 'outfit-review', '', review.woreSummary);
  return { review: review, added: added, updated: updated };
}

function todaysReview_() {
  const r = JSON.parse(prop_('OUTFIT_REVIEW', 'null'));
  return r && r.date === today_() ? r : null;
}
