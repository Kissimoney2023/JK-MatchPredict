import {sameTeam, teamTokens} from './strikerapi.mjs';
import {DAY} from './util.mjs';

/**
 * openfootball (https://openfootball.github.io): public-domain league results kept by
 * volunteers, published as one JSON file per league and season in the football.json
 * repository. No key and no quota. Finished seasons are complete (full-time and usually
 * half-time scores); the running season is entered by hand and can trail by weeks or months,
 * so this is an archive for head-to-head records and league base rates, never a live source.
 */
export const OF_BASE_URL = 'https://raw.githubusercontent.com/openfootball/football.json/master/';
export const OF_FIRST_SEASON = 2010;

/**
 * Leagues with an archive: `file` is the football.json file name, `calendar` marks leagues
 * whose season is a calendar year, `fd` the football-data.org style code used by the app and
 * `ap` the API-Football league id, so a fixture from either source finds its archive.
 */
export const OF_LEAGUES = [
  {file: 'en.1', name: 'Premier League', fd: 'PL', ap: 39},
  {file: 'en.2', name: 'Championship', fd: 'ELC', ap: 40},
  {file: 'en.3', name: 'League One', ap: 41},
  {file: 'en.4', name: 'League Two', ap: 42},
  {file: 'de.1', name: 'Bundesliga', fd: 'BL1', ap: 78},
  {file: 'de.2', name: '2. Bundesliga', ap: 79},
  {file: 'es.1', name: 'La Liga', fd: 'PD', ap: 140},
  {file: 'es.2', name: 'Segunda División', ap: 141},
  {file: 'it.1', name: 'Serie A', fd: 'SA', ap: 135},
  {file: 'it.2', name: 'Serie B', ap: 136},
  {file: 'fr.1', name: 'Ligue 1', fd: 'FL1', ap: 61},
  {file: 'fr.2', name: 'Ligue 2', ap: 62},
  {file: 'nl.1', name: 'Eredivisie', fd: 'DED', ap: 88},
  {file: 'pt.1', name: 'Primeira Liga', fd: 'PPL', ap: 94},
  {file: 'at.1', name: 'Austrian Bundesliga', ap: 218},
  {file: 'at.2', name: 'Austrian 2. Liga', ap: 219},
  {file: 'be.1', name: 'Belgian Pro League', ap: 144},
  {file: 'tr.1', name: 'Süper Lig', ap: 203},
  {file: 'gr.1', name: 'Super League Greece', ap: 197},
  {file: 'sco.1', name: 'Scottish Premiership', fd: 'SPL', ap: 179},
  {file: 'br.1', name: 'Brasileirão Série A', fd: 'BSA', ap: 71, calendar: true},
];

/** The archive league of a fixture (by its competition code, else its API-Football id). */
export function ofLeagueFor(fixture) {
  const code = fixture?.fdCode ?? fixture?.canonicalLeague;
  const apId = fixture?.apLeagueId;
  return (
    OF_LEAGUES.find((l) => l.fd && l.fd === code) ??
    OF_LEAGUES.find((l) => Number.isInteger(apId) && l.ap === apId) ??
    null
  );
}

/** Season folders to read for a league, oldest first ("2010-11" … or "2010" … for calendar). */
export function seasonFolders(league, now = Date.now()) {
  const d = new Date(now);
  const year = d.getUTCFullYear();
  const out = [];
  if (league.calendar) {
    for (let y = OF_FIRST_SEASON; y <= year; y++) out.push(String(y));
    return out;
  }
  // A European season starts in summer: from July the folder is this year's.
  const start = d.getUTCMonth() >= 6 ? year : year - 1;
  for (let y = OF_FIRST_SEASON; y <= start; y++)
    out.push(`${y}-${String((y + 1) % 100).padStart(2, '0')}`);
  return out;
}

const goals = (v) => (Number.isInteger(v) && v >= 0 && v <= 30 ? v : null);
const pair = (v) =>
  Array.isArray(v) && v.length === 2 && goals(v[0]) !== null && goals(v[1]) !== null
    ? [v[0], v[1]]
    : null;
const cleanName = (v) => (typeof v === 'string' && v.trim() && v.length <= 80 ? v.trim() : null);

/**
 * Played matches of one season file as {date, home, away, hg, ag, hth, hta} (half-time goals
 * null when the file has none). A score is {ft: [h, a], ht: [h, a]}; the files write a
 * goalless final as a bare [0, 0]. Unplayed, postponed and malformed entries are skipped.
 */
export function parseSeason(json) {
  const out = [];
  for (const m of Array.isArray(json?.matches) ? json.matches : []) {
    const home = cleanName(m?.team1);
    const away = cleanName(m?.team2);
    if (!home || !away || !/^\d{4}-\d{2}-\d{2}$/.test(m.date ?? '')) continue;
    if (!Number.isFinite(Date.parse(m.date))) continue;
    const bare = pair(m.score);
    const ft = bare ?? pair(m.score?.ft);
    if (!ft) continue;
    // A goalless final was goalless at the break too.
    const ht = bare ? (ft[0] + ft[1] === 0 ? [0, 0] : null) : pair(m.score?.ht);
    const validHt = ht && ht[0] <= ft[0] && ht[1] <= ft[1] ? ht : null;
    out.push({
      date: m.date,
      home,
      away,
      hg: ft[0],
      ag: ft[1],
      hth: validHt ? validHt[0] : null,
      hta: validHt ? validHt[1] : null,
    });
  }
  return out;
}

const dayNumber = (date) => Math.round(Date.parse(date) / DAY);
const dateOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);

/**
 * A compact archive from parsed rows: `teams` (every spelling seen), `seasons` (per spelling,
 * a bit per season it played in) and `matches` as [day, homeIndex, awayIndex, homeGoals,
 * awayGoals, halfTimeHome, halfTimeAway] with -1 for an unknown half-time score, oldest first.
 * Small enough to keep in the key-value store. A row's `season` is its season's start year;
 * without one it is taken from the date (a season running July to June).
 */
export function buildArchive(rows) {
  const teams = [];
  const seasons = [];
  const index = new Map();
  const id = (name, bit) => {
    if (!index.has(name)) {
      index.set(name, teams.length);
      teams.push(name);
      seasons.push(0);
    }
    const i = index.get(name);
    seasons[i] |= bit;
    return i;
  };
  const seen = new Set();
  const matches = [];
  for (const r of rows) {
    const d = new Date(r.date);
    const start = r.season ?? (d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
    const bit = 1 << Math.max(0, Math.min(30, start - OF_FIRST_SEASON));
    const row = [
      dayNumber(r.date),
      id(r.home, bit),
      id(r.away, bit),
      r.hg,
      r.ag,
      r.hth ?? -1,
      r.hta ?? -1,
    ];
    const key = row.slice(0, 3).join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push(row);
  }
  matches.sort((a, b) => a[0] - b[0]);
  return {teams, seasons, matches};
}

/**
 * The archive's spellings of one club (team indexes), or null when the club is absent or the
 * name could mean two clubs. The files respell clubs over the years ("Real Sociedad", "Real
 * Sociedad de Fútbol"), so every spelling that matches the name is a candidate; two spellings
 * that played in the same season are two clubs ("AS Roma" and "Lazio Roma"). When candidates
 * clash like that, only spellings whose distinctive words equal the name's are trusted, plus
 * the candidates that never shared a season with them; with no such spelling, nothing is.
 */
export function resolveTeam(archive, name) {
  const {teams, seasons = []} = archive;
  const key = (n) => teamTokens(n).slice().sort().join(' ');
  const wanted = key(name);
  if (!wanted) return null;
  const loose = [];
  teams.forEach((t, i) => {
    if (sameTeam(t, name)) loose.push(i);
  });
  if (!loose.length) return null;
  const clash = (a, b) => a !== b && ((seasons[a] ?? 0) & (seasons[b] ?? 0)) !== 0;
  const clean = (set) => set.every((a) => set.every((b) => !clash(a, b)));
  if (clean(loose)) return loose;
  const exact = loose.filter((i) => key(teams[i]) === wanted);
  if (!exact.length || !clean(exact)) return null;
  const club = loose.filter((i) => exact.includes(i) || exact.every((e) => !clash(i, e)));
  return clean(club) ? club : exact;
}

const round = (v, places = 3) => Math.round(v * 10 ** places) / 10 ** places;

/**
 * League meetings of two clubs in the archive, from the home side's point of view, with the
 * record at the home side's ground and the latest `limit` matches (newest first). Null when
 * either club cannot be identified with certainty; `meetings: 0` when they never met.
 */
export function archiveHeadToHead(archive, homeName, awayName, limit = 6) {
  const home = resolveTeam(archive, homeName);
  const away = resolveTeam(archive, awayName);
  if (!home || !away || home.some((i) => away.includes(i))) return null;
  const isHome = new Set(home);
  const isAway = new Set(away);
  const found = archive.matches.filter(
    (m) => (isHome.has(m[1]) && isAway.has(m[2])) || (isAway.has(m[1]) && isHome.has(m[2])),
  );
  const tally = {winsHome: 0, draws: 0, winsAway: 0, goalsHome: 0, goalsAway: 0};
  const atHome = {played: 0, wins: 0, draws: 0, losses: 0};
  for (const m of found) {
    const here = isHome.has(m[1]); // played at this fixture's home side
    const gf = here ? m[3] : m[4];
    const ga = here ? m[4] : m[3];
    tally.goalsHome += gf;
    tally.goalsAway += ga;
    if (gf > ga) tally.winsHome++;
    else if (gf < ga) tally.winsAway++;
    else tally.draws++;
    if (here) {
      atHome.played++;
      if (gf > ga) atHome.wins++;
      else if (gf < ga) atHome.losses++;
      else atHome.draws++;
    }
  }
  return {
    meetings: found.length,
    ...tally,
    atHome,
    firstMeeting: found.length ? dateOf(found[0][0]) : null,
    matches: found
      .slice(-limit)
      .reverse()
      .map((m) => ({
        date: dateOf(m[0]),
        home: archive.teams[m[1]],
        away: archive.teams[m[2]],
        score: `${m[3]}–${m[4]}`,
        halfTime: m[5] >= 0 ? `${m[5]}–${m[6]}` : null,
      })),
  };
}

const PROFILE_WINDOW_DAYS = 3 * 365;
const PROFILE_MIN_MATCHES = 100;

/**
 * What usually happens in this league: result and goal base rates over the archive's last
 * three years of results, and the share of goals scored before the break (from matches with a
 * half-time score). Null under 100 matches. Observed frequencies, not a forecast.
 */
export function leagueProfile(archive, now = Date.now()) {
  const from = Math.round(now / DAY) - PROFILE_WINDOW_DAYS;
  const recent = archive.matches.filter((m) => m[0] >= from);
  if (recent.length < PROFILE_MIN_MATCHES) return null;
  const n = recent.length;
  const share = (test) => round(recent.filter(test).length / n);
  const total = recent.reduce((s, m) => s + m[3] + m[4], 0);
  const withBreak = recent.filter((m) => m[5] >= 0 && m[3] + m[4] > 0);
  const breakGoals = withBreak.reduce((s, m) => s + m[5] + m[6], 0);
  const breakTotal = withBreak.reduce((s, m) => s + m[3] + m[4], 0);
  return {
    matches: n,
    from: dateOf(recent[0][0]),
    to: dateOf(recent[n - 1][0]),
    homeWin: share((m) => m[3] > m[4]),
    draw: share((m) => m[3] === m[4]),
    awayWin: share((m) => m[3] < m[4]),
    goalsPerMatch: round(total / n, 2),
    over25: share((m) => m[3] + m[4] > 2),
    bothScored: share((m) => m[3] > 0 && m[4] > 0),
    firstHalfShare: withBreak.length >= PROFILE_MIN_MATCHES ? round(breakGoals / breakTotal) : null,
  };
}

/**
 * Season start years with no results at all between the archive's first and last season: the
 * files have holes (a league can lack whole seasons), and a record across one is incomplete.
 */
export function archiveGaps(archive) {
  const all = (archive.seasons ?? []).reduce((mask, s) => mask | s, 0);
  const out = [];
  if (!all) return out;
  const first = 31 - Math.clz32(all & -all);
  const last = 31 - Math.clz32(all);
  for (let bit = first + 1; bit < last; bit++)
    if (!(all & (1 << bit))) out.push(OF_FIRST_SEASON + bit);
  return out;
}

/** Date of the newest result in the archive (how far the volunteers have got), or null. */
export const archiveThrough = (archive) =>
  archive.matches.length ? dateOf(archive.matches[archive.matches.length - 1][0]) : null;
