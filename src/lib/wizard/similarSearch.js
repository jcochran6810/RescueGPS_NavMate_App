/**
 * similarSearch.js: was a similar search just opened? Two people take the
 * same call and open two searches; this finds the other one. RescueGPS and
 * NavMate use this file byte for byte, with the same cases
 * (similarSearch.fixtures.json). Pure: it only compares what the app has
 * loaded already, says so in one line and changes nothing.
 *
 * A search here is { id, clientId, type, status, exercise, lat, lng,
 * radiusNm, openedAt, lastSeenAt }; what is not known is null. `mine` has
 * openedAt null while the start screen is open, and its time after Start.
 */
export const SAME_WITHIN_H = 12;
export const NO_PLACE_WITHIN_MIN = 60;
export const AFTER_START_MIN = 5;
export const PLACE_MARGIN_NM = 5;

const MIN = 60_000;
const EARTH_NM = 3440.065;
const rad = (deg) => (deg * Math.PI) / 180;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hasPlace = (s) => isNum(s.lat) && isNum(s.lng);

function distanceNm(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Minutes since a time. null: no time, or one still to come (up to 5 min is another clock, and counts as now). */
function minutesSince(iso, nowMs) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t) || t - nowMs > 5 * MIN) return null;
  return Math.max(0, nowMs - t) / MIN;
}

/**
 * The search that could be the same as `mine`: { id, type, distanceNm (one
 * decimal, null without two places), openedMinutesAgo (null: not known),
 * hasPlace, more }, or null. `notTheSame`: ids answered "This is another
 * one". `told`: ids this screen has said already; after Start they stay
 * until they are answered.
 *
 * What it is about has to be answered, and then every two kinds can be the
 * same thing: a person, a missing boat and an empty boat belong together,
 * debris and "something else" fit all.
 */
export function similarSearch(mine, others, nowMs, { notTheSame = [], told = [] } = {}) {
  if (!mine?.type) return null;
  const mineAgo = minutesSince(mine.openedAt, nowMs);
  const found = [];
  for (const o of others || []) {
    if (!o?.id || o.id === mine.id || (o.clientId && o.clientId === mine.clientId) || notTheSame.includes(o.id)) continue;
    if (o.status !== 'active' || (o.exercise === true) !== (mine.exercise === true)) continue;
    const opened = minutesSince(o.openedAt, nowMs);
    const seen = minutesSince(o.lastSeenAt, nowMs);
    if (!((opened !== null && opened <= SAME_WITHIN_H * 60) || (seen !== null && seen <= SAME_WITHIN_H * 60))) continue;
    // After Start it is said for 5 minutes from the later of the two starts, so on both sides.
    if (mine.openedAt && !told.includes(o.id) && !(Math.min(mineAgo ?? Infinity, opened ?? Infinity) <= AFTER_START_MIN)) continue;
    let far = null;
    if (hasPlace(mine) && hasPlace(o)) {
      far = distanceNm(mine, o);
      if (far > (mine.radiusNm || 0) + (o.radiusNm || 0) + PLACE_MARGIN_NM) continue;
    } else if (opened === null || opened >= NO_PLACE_WITHIN_MIN) continue;
    found.push({
      id: o.id, type: o.type || null, distanceNm: far === null ? null : Math.round(far * 10) / 10,
      openedMinutesAgo: opened === null ? null : Math.round(opened), hasPlace: hasPlace(o),
    });
  }
  // The nearest first, then the newest; one without a distance after those with one.
  const far = (f) => f.distanceNm ?? Infinity;
  const old = (f) => f.openedMinutesAgo ?? Infinity;
  found.sort((a, b) => (far(a) === far(b) ? 0 : far(a) - far(b)) || (old(a) === old(b) ? 0 : old(a) - old(b)));
  return found.length ? { ...found[0], more: found.length - 1 } : null;
}

const WHAT = {
  missing_person_piw: 'A search for a person in the water',
  missing_vessel: 'A search for a missing or overdue boat',
  found_watercraft: 'A search about an empty boat',
  debris_found: 'A search about debris or gear',
};
const agoWords = (min) => (min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}` : `${Math.floor(min / 1440)} days`);

/** "A search for a person in the water was opened 4 min ago, 1.2 nm from yours." */
export function similarLine(found) {
  if (!found) return '';
  const min = found.openedMinutesAgo;
  const opened = min === null ? 'is open' : min === 0 ? 'was opened just now' : `was opened ${agoWords(min)} ago`;
  const where = found.distanceNm === null ? '' : found.distanceNm === 0 ? ', at the same place' : `, ${found.distanceNm.toFixed(1)} nm from yours`;
  return `${WHAT[found.type] || 'Another search'} ${opened}${where}.${found.hasPlace ? '' : ' It has no place on the map yet.'}${found.more ? ` ${found.more} more could be the same one.` : ''}`;
}
