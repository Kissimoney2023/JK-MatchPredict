import {DAY, HOUR, MINUTE} from '../util.mjs';
import {
  OF_BASE_URL,
  archiveGaps,
  archiveHeadToHead,
  archiveThrough,
  buildArchive,
  leagueProfile,
  ofLeagueFor,
  parseSeason,
  seasonFolders,
} from '../openfootball.mjs';

const ARCHIVE_TTL = 7 * DAY; // finished seasons never change; the running one is added slowly
const PARTIAL_TTL = HOUR; // a season file failed to load: keep what loaded, retry soon
const FAILED_TTL = 30 * MINUTE; // nothing loaded: do not slow every request down retrying
const STALE_MS = 60 * DAY; // an older archive is still right about the past
const REQUEST_TIMEOUT_MS = 6_000;
const PARALLEL = 9;
const MAX_FILE_BYTES = 2_000_000;

const off = (v) => ['off', 'false', '0', 'no'].includes(String(v ?? '').toLowerCase());

/**
 * The openfootball results archive (public domain, no key): all league meetings of two clubs
 * since 2010/11 and the league's base rates, for the match insights. A league's seasons are
 * fetched once from GitHub's file server, compiled into one compact record and kept for a
 * week. Everything here is optional: any failure means the section is simply absent.
 */
export function createOpenFootball({env, store, storage, fetcher = fetch, now = Date.now}) {
  const enabled = () => !off(env.OPENFOOTBALL);
  const memo = new Map(); // per function instance: league file -> stored record
  const pending = new Map();

  /** One season file's played matches; [] when the league has no file for that season. */
  async function season(league, folder) {
    const response = await fetcher(`${OF_BASE_URL}${folder}/${league.file}.json`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) return [];
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const text = await response.text();
    if (text.length > MAX_FILE_BYTES) throw new Error('file too large');
    return parseSeason(JSON.parse(text));
  }

  async function load(league) {
    const folders = seasonFolders(league, now());
    const rows = [];
    let failed = 0;
    for (let i = 0; i < folders.length; i += PARALLEL) {
      const batch = await Promise.allSettled(
        folders.slice(i, i + PARALLEL).map(async (folder) => {
          const start = Number(folder.slice(0, 4));
          return (await season(league, folder)).map((row) => ({...row, season: start}));
        }),
      );
      for (const r of batch) {
        if (r.status === 'fulfilled') rows.push(...r.value);
        else failed++;
      }
    }
    const archive = buildArchive(rows);
    const empty = !archive.matches.length;
    if (failed) console.warn(`[openfootball] ${league.file}: ${failed} season file(s) failed`);
    return {
      ...archive,
      at: now(),
      until: now() + (empty && failed ? FAILED_TTL : failed ? PARTIAL_TTL : ARCHIVE_TTL),
      partial: failed > 0,
    };
  }

  /** The league's compiled archive, from memory, the store or GitHub (in that order). */
  async function archiveFor(league) {
    const key = 'openfootball/' + league.file;
    const known = memo.get(key) ?? (await storage.read(key));
    if (known?.until > now()) {
      memo.set(key, known);
      return known;
    }
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      try {
        const fresh = await load(league);
        // Never replace a good archive with an empty one from a bad moment.
        if (!fresh.matches.length && known?.matches?.length && now() - known.at < STALE_MS) {
          const kept = {...known, until: now() + FAILED_TTL, stale: true};
          memo.set(key, kept);
          return kept;
        }
        memo.set(key, fresh);
        await store.setJSON(key, fresh);
        return fresh;
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, task);
    return task;
  }

  /**
   * Archive insights for a fixture: head-to-head in league matches since 2010/11 and the
   * league's base rates. Null when the league has no archive, it is switched off, the
   * archive is unreachable, or nothing can be said about these two clubs or this league.
   */
  async function insightsFor(fixture) {
    try {
      const league = ofLeagueFor(fixture);
      if (!enabled() || !league) return null;
      const archive = await archiveFor(league);
      if (!archive.matches.length) return null;
      const headToHead = archiveHeadToHead(archive, fixture.home, fixture.away);
      const profile = leagueProfile(archive, now());
      if (!headToHead && !profile) return null;
      return {
        league: league.name,
        headToHead,
        profile,
        through: archiveThrough(archive),
        since: archive.matches.length
          ? new Date(archive.matches[0][0] * DAY).toISOString().slice(0, 4)
          : null,
        missingSeasons: archiveGaps(archive).map((y) =>
          league.calendar ? String(y) : `${y}/${String((y + 1) % 100).padStart(2, '0')}`,
        ),
        fetchedAt: archive.at,
        partial: !!archive.partial,
      };
    } catch (e) {
      console.warn(`[openfootball] archive unavailable: ${e?.message ?? e}`);
      return null;
    }
  }

  return {enabled, archiveFor, insightsFor};
}
