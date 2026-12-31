/**
 * answerStates.js: what is known about an incident, what nobody knows, what
 * nobody has asked, and which question helps most now.
 *
 *   the answer's value         in the incident or person (wizardRows.js)
 *   who said it, when, before  in one timeline entry per answer (details.kind
 *                              'answer'; the start writes one, kind 'start')
 *
 * An entry is a timeline row or event: { event_type, description, details,
 * created_at } or { type, description, details, timestamp }. Both apps write
 * and read the same `details` (docs in wizardSchema.json, held by
 * wizardContract.fixtures.json). Pure functions.
 */
import schema from './wizardSchema.json';

const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const text = (v) => (v === undefined || v === null ? '' : String(v));

// ── the fields ───────────────────────────────────────────────────────────

/** Is a field asked, given the other answers (its `when`, `onlyFor`)? */
export function fieldShown(answers, field, incidentType = answers.incidentType) {
  if (field.onlyFor && !field.onlyFor.includes(incidentType)) return false;
  return Object.entries(field.when || {}).every(([k, v]) => answers[k] === v);
}

/** The groups of the full list for a kind of incident, each with its fields. */
export function groupsFor(incidentType) {
  return schema.groups
    .filter((g) => g.for.includes(incidentType))
    .map((g) => ({ ...g, fields: g.fields.filter((f) => !f.onlyFor || f.onlyFor.includes(incidentType)) }))
    .filter((g) => g.fields.length);
}

/** One field by its key: { ...field, group, person }. */
export function fieldOf(key, incidentType) {
  for (const g of groupsFor(incidentType)) {
    const f = g.fields.find((x) => x.key === key);
    if (f) return { ...f, group: g.id, person: g.person || false };
  }
  return null;
}

export const fieldLabel = (field, incidentType) => field.labels?.[incidentType] || field.label;

export const optionsOf = (field) => (field.options === 'INCIDENT_TYPES'
  ? schema.incidentTypes.map((t) => ({ value: t.id, label: t.startLabel }))
  : schema.options[field.options] || []);

/** Which of the clothing answers a person's clothing fields stand for, or null. */
export function clothingChoice(person = {}) {
  const word = (v) => text(v).trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/^t_shirt$/, 'tshirt');
  const type = word(person.clothingType);
  const upper = word(person.upperClothing);
  if (['immersion_suit', 'survival_suit', 'drysuit'].includes(type)) return 'survival_suit';
  if (upper === 'wetsuit_top' || word(person.lowerClothing) === 'wetsuit_bottom') return 'wetsuit';
  if (type === 'heavy') return 'warm';
  if (type === 'light') return 'everyday';
  if (['none', 'swimsuit', 'minimal'].includes(type)) return 'swimwear';
  if (['hoodie', 'jacket', 'windbreaker', 'fleece', 'sweater', 'coat'].includes(upper)) return 'warm';
  if (['tshirt', 'long_sleeve', 'tank_top', 'rash_guard'].includes(upper)) return 'everyday';
  if (['swimsuit_top', 'none'].includes(upper)) return 'swimwear';
  return null;
}

// ── values ───────────────────────────────────────────────────────────────

const num = (v) => (blank(v) || !Number.isFinite(Number(v)) ? null : Number(v));
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/**
 * The answer to a field in the form an entry keeps it: { value, about }.
 * `value` null: no answer. `source` is the incident's answers, or the
 * person's for a person's field.
 */
export function answerValue(field, source = {}) {
  const about = field.estimate ? source[field.estimate] === true : false;
  const out = (value, est = about) => (blank(value) ? { value: null } : { value, ...(est ? { about: true } : {}) });
  switch (field.kind) {
    case 'place': {
      const lat = num(source.lkpLat);
      const lng = num(source.lkpLng);
      const has = lat != null && lng != null;
      const words = text(source.areaDescription).trim() || null;
      if (!has && !words) return { value: null };
      const radiusNm = has && num(source.positionRadiusNm) > 0 ? num(source.positionRadiusNm) : null;
      return { value: { lat: has ? round6(lat) : null, lng: has ? round6(lng) : null, radiusNm, exact: has && source.positionKnown === true, words } };
    }
    case 'when': return out(source.lkpTime, source.lkpTimeEstimated === true);
    case 'time': return out(source[field.key]);
    case 'position': {
      const lat = num(source[field.lat]);
      const lng = num(source[field.lng]);
      return { value: lat != null && lng != null ? { lat: round6(lat), lng: round6(lng) } : null };
    }
    case 'height': {
      const feet = text(source[field.feet]).trim();
      return out(feet ? { feet, inches: text(source[field.inches]).trim() || '0' } : null);
    }
    case 'age': return text(source.age).trim() ? out(text(source.age).trim()) : { value: source.ageGroup || null };
    case 'clothing': return { value: clothingChoice(source) };
    case 'yesno': return { value: typeof source[field.key] === 'boolean' ? source[field.key] : null };
    // The password itself is never shown, compared or written down.
    case 'password': return { value: source[field.key] || source.joinPolicy === 'password' ? 'set' : null };
    case 'number': return out(text(source[field.key]).trim());
    default: return { value: blank(source[field.key]) ? null : source[field.key] };
  }
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isTime = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v);
/** Two answers that say the same: a time to the minute, a place to about a meter. */
export function sameAnswer(a, b) {
  if (isTime(a) && isTime(b)) return Math.floor(Date.parse(a) / 60000) === Math.floor(Date.parse(b) / 60000);
  if (a && b && typeof a === 'object' && 'lat' in a && 'lat' in b) {
    const near = (x, y) => (x == null || y == null ? x == null && y == null : Math.abs(x - y) < 1e-5);
    return near(a.lat, b.lat) && near(a.lng, b.lng) && (a.radiusNm ?? null) === (b.radiusNm ?? null)
      && (a.exact ?? false) === (b.exact ?? false) && (a.words ?? null) === (b.words ?? null);
  }
  return typeof a === 'object' || typeof b === 'object' ? sameValue(a, b) : text(a) === text(b);
}

// ── entries ──────────────────────────────────────────────────────────────

const timeOf = (entry) => entry.created_at || entry.timestamp || null;

/** Entries that were taken back: { kind: 'undo', entryId }. They stay in the log and count for nothing. */
const undoneIn = (entries) => new Set(entries.filter((e) => e?.details?.kind === 'undo').map((e) => e.details.entryId));

/** Every answer the entries hold, oldest first: { key, personId, state, value, about, from, by, at, saidBy, source, proposal, id }. */
export function answersIn(entries = []) {
  const out = [];
  const undone = undoneIn(entries);
  for (const e of entries) {
    const d = e?.details;
    if (!d || (e.id && undone.has(e.id)) || (d.kind !== 'answer' && d.kind !== 'start')) continue;
    const common = { by: d.by || null, at: timeOf(e), source: d.source || null, id: e.id || null };
    for (const a of d.kind === 'start' ? d.answers || [] : [d]) {
      out.push({
        ...common, ...(d.kind === 'start' ? { source: 'start' } : {}),
        key: a.key, personId: a.personId ?? null, state: a.state, value: a.value ?? null, about: a.about === true,
        from: a.from ?? null, saidBy: a.saidBy ?? d.saidBy ?? null, words: a.words ?? null, proposal: d.proposal === true,
        ...(d.proposalId ? { proposalId: d.proposalId } : {}),
      });
    }
  }
  return out.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

const TWO_ANSWERS_MS = 10 * 60 * 1000;
const who = (a) => text(a?.by?.id || a?.by?.label);

/**
 * Two people answered the same question within minutes and the later one had
 * not seen the other's answer: both are kept, and the line says so.
 */
function twoAnswers(list) {
  const last = list[list.length - 1];
  const before = list.slice(0, -1).reverse().find((a) => who(a) !== who(last));
  if (!last || !before || last.source === 'start' || before.source === 'start') return null;
  if ((Date.parse(last.at) || 0) - (Date.parse(before.at) || 0) > TWO_ANSWERS_MS) return null;
  if (before.state === last.state && sameAnswer(before.value, last.value)) return null;
  // `from` is what the later one saw on the screen when answering.
  const saw = last.from && (last.from.state === before.state) && sameAnswer(last.from.value, before.value);
  return saw ? null : before;
}

/**
 * Every answer of the full list, with what is known about it:
 * [{ key, personId, person, group, state: 'known'|'not_known'|'not_asked',
 *    value, about, by, at, saidBy, source, previous, two, differs }]
 *
 * by/at   who gave the value that is in the record, and when. null with a
 *         value: entered without an entry ("entered earlier").
 * two     another answer to the same question, given within minutes.
 * differs the newest answer, when the record says something else now.
 */
export function answerStates(answers = {}, entries = []) {
  const type = answers.incidentType;
  if (!type) return [];
  const said = answersIn(entries).filter((a) => !a.proposal);
  const people = answers.victims || [];
  const out = [];
  const add = (field, group, source, personId, person) => {
    if (!fieldShown({ ...answers, ...source }, field, type)) return;
    const { value, about } = answerValue(field, source);
    const known = value !== null && value !== 'unknown';
    const list = said.filter((a) => a.key === field.key && (a.personId === personId || (a.personId == null && person === 0)));
    const last = list[list.length - 1] || null;
    const fits = (a) => (a.state === 'known' ? known && sameAnswer(a.value, value) : !known);
    const mine = [...list].reverse().find(fits) || null;
    if (field.old && !known && !last) return;
    const before = mine ? list.slice(0, list.indexOf(mine)).reverse().find((a) => !fits(a)) : last;
    out.push({
      key: field.key, personId, person, group: group.id, field,
      state: known ? 'known' : value === 'unknown' || (last && last.state === 'not_known') || mine ? 'not_known' : 'not_asked',
      value: known ? value : null, ...(known && about ? { about: true } : {}),
      by: mine?.by || null, at: mine?.at || null, saidBy: mine?.saidBy || null, source: mine?.source || null, words: mine?.words || null,
      previous: before ? { state: before.state, value: before.value, about: before.about, by: before.by, at: before.at, ...(before.saidBy ? { saidBy: before.saidBy } : {}) } : null,
      two: last && last === mine ? twoAnswers(list) : null,
      differs: last && last !== mine && !fits(last) && last.source !== 'start' ? last : null,
    });
  };
  for (const g of groupsFor(type)) {
    for (const f of g.fields) {
      if (g.person === true) continue;
      if (g.person === 'all') { if (people.length) add(f, g, people[0], null, null); continue; }
      add(f, g, answers, null, null);
    }
    if (g.person === true) people.forEach((p, i) => { for (const f of g.fields) add(f, g, p, p.rowId || p.id || null, i); });
  }
  return out;
}

export const countStates = (states) => states.reduce((n, s) => ({ ...n, [s.state]: n[s.state] + 1 }), { known: 0, not_known: 0, not_asked: 0 });

/**
 * What a crew sent that waits for command: "Use it" writes an answer with
 * `proposalId`, "Keep" writes { kind: 'keep', entryId }. Only the newest of
 * each question, and only while the record says something else.
 */
export function openProposals(states = [], entries = []) {
  const all = answersIn(entries);
  const settled = new Set([
    ...all.map((a) => a.proposalId).filter(Boolean),
    ...entries.filter((e) => e?.details?.kind === 'keep').map((e) => e.details.entryId),
  ]);
  return states.map((s) => {
    const sent = all.filter((a) => a.proposal && a.key === s.key && (a.personId === s.personId || a.personId == null)).pop();
    if (!sent || settled.has(sent.id)) return null;
    if (sent.state === 'known' ? s.state === 'known' && sameAnswer(sent.value, s.value) : s.state !== 'known') return null;
    return { ...sent, now: s };
  }).filter(Boolean);
}

/** The three answers a search starts with, as questions. */
export const startQuestion = (key, incidentType) => {
  const q = schema.start.find((s) => s.key === key);
  return typeof q.question === 'string' ? q.question : q.question[incidentType] || q.question.other;
};

/** The facts that change most for this kind of incident: the start's three, then these, per person where they are about a person. */
export function keyFactStates(answers = {}, states = []) {
  const type = answers.incidentType;
  const facts = schema.keyFacts[type] || [];
  const start = schema.start.map((s) => {
    const at = states.find((x) => x.key === s.key);
    return at && { ...at, question: startQuestion(s.key, type), changes: s.key === 'incidentType' ? '' : 'Needed for the drift and the search area.', effect: 'both', answers: null };
  }).filter(Boolean);
  const rest = [];
  const of = (state) => {
    const f = facts.find((x) => x.key === state.key);
    return {
      ...state, ...f,
      question: f.questionNoTime && !answers.lkpTime ? f.questionNoTime : f.question,
      answers: f.questionNoTime && !answers.lkpTime ? f.answers.filter((a) => a.value !== 'then').map((a) => (a.value === 'time' ? { ...a, label: 'Set a time' } : a)) : f.answers,
    };
  };
  const mine = states.filter((s) => facts.some((f) => f.key === s.key));
  const order = (a, b) => facts.findIndex((f) => f.key === a.key) - facts.findIndex((f) => f.key === b.key);
  const persons = [...new Set(mine.filter((s) => s.person != null).map((s) => s.person))].sort((a, b) => a - b);
  // One person: in the order of the list. More: what is about the incident and the first person, then the others.
  rest.push(...mine.filter((s) => s.person == null || s.person === persons[0]).sort(order).map(of));
  for (const p of persons.slice(1)) rest.push(...mine.filter((s) => s.person === p).sort(order).map(of));
  return [...start, ...rest];
}

/**
 * The questions still worth asking, best first. A place or time nobody knew at
 * the start comes first, once more; after that "not known" is an answer.
 * `also`: keys of extraQuestions to add at the end (the caller knows if they apply).
 */
export function nextQuestions(answers = {}, entries = [], states = answerStates(answers, entries), also = []) {
  const facts = keyFactStates(answers, states);
  const open = (s) => s.state === 'not_asked' || (s.state === 'not_known' && s.source === 'start');
  const first = facts.filter((s) => (s.key === 'where' || s.key === 'when') && open(s));
  const rest = facts.filter((s) => s.key !== 'where' && s.key !== 'when' && s.state === 'not_asked');
  const extra = (schema.extraQuestions[answers.incidentType] || [])
    .filter((q) => also.includes(q.key))
    .map((q) => ({ ...states.find((s) => s.key === q.key), ...q }))
    .filter((s) => s.state === 'not_asked');
  return [...first, ...rest, ...extra];
}

/** Is this log entry about a detail (an answer, a correction, one taken back), not something that happened? */
export const isDetailEntry = (e) => ['start', 'answer', 'undo', 'keep'].includes(e?.details?.kind);

// ── writing entries ──────────────────────────────────────────────────────

/** One answer as an entry keeps it. `from`: what the record said before, or null. */
export function answerDetails({ key, personId = null, value = null, about = false, from = null, source = 'command', saidBy = null, by = null, proposal = false, proposalId = null }) {
  const known = !blank(value) && value !== 'unknown';
  return {
    kind: 'answer', v: 1, key, personId,
    state: known ? 'known' : 'not_known', value: known ? value : null, ...(known && about ? { about: true } : {}),
    from, source, saidBy: saidBy || null, by, proposal, ...(proposalId ? { proposalId } : {}),
  };
}

/** What an entry says it was before: the state row of that answer. */
export const fromState = (state) => (!state || state.state === 'not_asked' ? null
  : { state: state.state, value: state.value ?? null, ...(state.about ? { about: true } : {}) });

/**
 * The start's one entry: every start answer, also the ones nobody knew.
 * `answers.notKnown` lists the questions answered "Not known" ('where',
 * 'when', a field key); a person's own are in the person's `notKnown`.
 * `answers.words` has the words of the pasted text an answer came from.
 */
export function startDetails(answers, { source = 'command', by = null, via = null } = {}) {
  const type = answers.incidentType;
  const list = [];
  const put = (field, from, personId, notKnown) => {
    const { value, about } = answerValue(field, from);
    const known = value !== null && value !== 'unknown';
    if (!known && value !== 'unknown' && !(notKnown || []).includes(field.key)) return;
    const words = from.words?.[field.key];
    list.push({
      key: field.key, personId, state: known ? 'known' : 'not_known', value: known ? value : null,
      ...(known && about ? { about: true } : {}), ...(words ? { words } : {}),
    });
  };
  for (const g of groupsFor(type)) {
    if (g.person) continue;
    for (const f of g.fields) if (f.kind !== 'password') put(f, answers, null, answers.notKnown);
  }
  for (const g of groupsFor(type)) {
    if (g.person !== true) continue;
    for (const p of answers.victims || []) for (const f of g.fields) put(f, p, p.rowId || null, p.notKnown);
  }
  return { kind: 'start', v: 1, source, by, ...(via ? { via } : {}), answers: list };
}
