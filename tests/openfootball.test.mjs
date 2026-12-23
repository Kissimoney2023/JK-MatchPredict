import test from 'node:test';
import assert from 'node:assert/strict';
import {createService} from '../server/service.mjs';
import {createStorage} from '../server/service/storage.mjs';
import {createMemoryStore} from '../server/store/memory.mjs';
import {createOpenFootball} from '../server/service/openfootball.mjs';
import {
  OF_BASE_URL,
  archiveHeadToHead,
  archiveThrough,
  buildArchive,
  leagueProfile,
  ofLeagueFor,
  parseSeason,
  resolveTeam,
  seasonFolders,
} from '../server/openfootball.mjs';

const base = Date.parse('2026-12-23T10:00:00Z');
const DAY = 86_400_000;
const LISTING = 'b'.repeat(64);

const match = (date, team1, team2, ft, ht) => ({
  round: 'Matchday',
  date,
  team1,
  team2,
  ...(ft ? {score: ht ? {ht, ft} : {ft}} : {}),
});

// ---------- pure helpers ----------

test('a fixture finds its archive league by competition code or API-Football id', () => {
  assert.equal(ofLeagueFor({fdCode: 'PL'}).file, 'en.1');
  assert.equal(ofLeagueFor({apLeagueId: 79}).file, 'de.2');
  assert.equal(ofLeagueFor({fdCode: 'BSA'}).calendar, true);
  assert.equal(ofLeagueFor({fdCode: 'CL'}), null, 'no archive for the Champions League');
  assert.equal(ofLeagueFor({}), null);
});

test('season folders run from 2010 to the season in progress', () => {
  const league = {file: 'en.1'};
  const dec = seasonFolders(league, Date.parse('2026-12-23T00:00:00Z'));
  assert.equal(dec[0], '2010-11');
  assert.equal(dec.at(-1), '2026-27');
  assert.equal(dec.length, 17);
  // Before July the running season started the year before.
  assert.equal(seasonFolders(league, Date.parse('2027-03-01T00:00:00Z')).at(-1), '2026-27');
  assert.equal(seasonFolders(league, Date.parse('2027-07-01T00:00:00Z')).at(-1), '2027-28');
  assert.equal(seasonFolders(league, Date.parse('2099-12-01T00:00:00Z')).at(-1), '2099-00');
  const calendar = seasonFolders({file: 'br.1', calendar: true}, base);
  assert.equal(calendar[0], '2010');
  assert.equal(calendar.at(-1), '2026');
});

test('a season file is read defensively: only played, well-formed matches count', () => {
  const rows = parseSeason({
    name: 'Test League',
    matches: [
      match('2025-08-15', 'Liverpool FC', 'AFC Bournemouth', [4, 2], [1, 0]),
      {date: '2025-08-16', team1: 'Aston Villa FC', team2: 'Newcastle United FC', score: [0, 0]},
      match('2025-08-17', 'A', 'B', [2, 1]), // no half-time score
      match('2025-08-18', 'C', 'D'), // not played yet
      {date: '2025-08-19', team1: 'E', team2: 'F', status: 'postponed'},
      match('2025-08-20', 'G', 'H', [1, 0], [2, 0]), // impossible half-time score
      match('20 Aug', 'I', 'J', [1, 0]), // bad date
      match('2025-08-21', '', 'K', [1, 0]),
      match('2025-08-22', 'L', 'M', [1, -1]),
      {date: '2025-08-23', team1: {name: 'N'}, team2: 'O', score: {ft: [1, 0]}},
      null,
    ],
  });
  assert.deepEqual(
    rows.map((r) => [r.home, r.hg, r.ag, r.hth, r.hta]),
    [
      ['Liverpool FC', 4, 2, 1, 0],
      ['Aston Villa FC', 0, 0, 0, 0], // a bare [0, 0] is a goalless final
      ['A', 2, 1, null, null],
      ['G', 1, 0, null, null],
    ],
  );
  assert.deepEqual(parseSeason(null), []);
  assert.deepEqual(parseSeason({matches: 'nope'}), []);
});

const ROWS = [
  // 2013/14: the old spellings.
  {date: '2013-09-22', home: 'Roma', away: 'Lazio Roma', hg: 2, ag: 0, hth: 0, hta: 0},
  {date: '2014-02-09', home: 'Lazio Roma', away: 'Roma', hg: 0, ag: 0, hth: 0, hta: 0},
  {date: '2013-10-05', home: 'Inter', away: 'Roma', hg: 0, ag: 3, hth: 0, hta: 3},
  // 2025/26: the new ones.
  {date: '2025-09-21', home: 'SS Lazio', away: 'AS Roma', hg: 0, ag: 1, hth: 0, hta: 1},
  {date: '2026-05-17', home: 'AS Roma', away: 'SS Lazio', hg: 2, ag: 0, hth: null, hta: null},
  {date: '2025-10-18', home: 'AS Roma', away: 'FC Internazionale Milano', hg: 0, ag: 1},
  {date: '2025-11-01', home: 'AC Milan', away: 'AS Roma', hg: 1, ag: 0},
  {date: '2025-11-23', home: 'FC Internazionale Milano', away: 'AC Milan', hg: 0, ag: 1},
];

test('a club is followed through respellings, and two clubs of one season stay apart', () => {
  const archive = buildArchive(ROWS);
  const names = (query) =>
    resolveTeam(archive, query)
      ?.map((i) => archive.teams[i])
      .sort();
  assert.deepEqual(names('AS Roma'), ['AS Roma', 'Roma'], '"Lazio Roma" shared a season with Roma');
  assert.deepEqual(names('SS Lazio'), ['Lazio Roma', 'SS Lazio']);
  assert.deepEqual(names('FC Internazionale Milano'), ['FC Internazionale Milano', 'Inter']);
  assert.deepEqual(names('AC Milan'), ['AC Milan']);
  assert.equal(names('Juventus'), undefined, 'a club the archive never saw');
  assert.equal(names(''), undefined);
});

test('a name that could be two clubs is refused rather than guessed', () => {
  const archive = buildArchive([
    {date: '2025-09-01', home: 'Manchester United FC', away: 'Manchester City FC', hg: 1, ag: 1},
    {date: '2025-09-08', home: 'Sporting CP', away: 'Sporting Braga', hg: 1, ag: 0},
  ]);
  assert.equal(resolveTeam(archive, 'Manchester'), null);
  assert.equal(archiveHeadToHead(archive, 'Manchester', 'Sporting CP'), null);
  assert.deepEqual(resolveTeam(archive, 'Manchester City'), [1]);
});

test('head-to-head is told from the home side, with the record at its ground', () => {
  const archive = buildArchive(ROWS);
  const h = archiveHeadToHead(archive, 'AS Roma', 'SS Lazio');
  assert.equal(h.meetings, 4);
  assert.deepEqual(
    [h.winsHome, h.draws, h.winsAway, h.goalsHome, h.goalsAway],
    [3, 1, 0, 5, 0],
    'Roma: three wins and a draw',
  );
  assert.deepEqual(h.atHome, {played: 2, wins: 2, draws: 0, losses: 0});
  assert.equal(h.firstMeeting, '2013-09-22');
  assert.deepEqual(h.matches[0], {
    date: '2026-05-17',
    home: 'AS Roma',
    away: 'SS Lazio',
    score: '2–0',
    halfTime: null,
  });
  assert.equal(h.matches[1].halfTime, '0–1');
  // The same meetings seen from the other side.
  const back = archiveHeadToHead(archive, 'SS Lazio', 'AS Roma');
  assert.deepEqual([back.winsHome, back.draws, back.winsAway], [0, 1, 3]);
  assert.deepEqual(back.atHome, {played: 2, wins: 0, draws: 1, losses: 1});
  // Clubs that never met, a club that is absent, a club against itself.
  assert.equal(archiveHeadToHead(archive, 'AC Milan', 'SS Lazio').meetings, 0);
  assert.equal(archiveHeadToHead(archive, 'AS Roma', 'Juventus'), null);
  assert.equal(archiveHeadToHead(archive, 'AS Roma', 'Roma'), null);
  assert.equal(archiveHeadToHead(archive, 'AS Roma', 'SS Lazio', 2).matches.length, 2);
  assert.equal(archiveThrough(archive), '2026-05-17');
});

test('a duplicated match is counted once', () => {
  const archive = buildArchive([ROWS[0], {...ROWS[0]}]);
  assert.equal(archive.matches.length, 1);
});

function leagueRows(n, start = '2025-08-01') {
  const rows = [];
  const t = Date.parse(start);
  for (let i = 0; i < n; i++) {
    // A fixed cycle: 2-1 (1-0 at the break), 1-1 (0-0), 0-2 (0-1), 3-0 (2-0).
    const [hg, ag, hth, hta] = [
      [2, 1, 1, 0],
      [1, 1, 0, 0],
      [0, 2, 0, 1],
      [3, 0, 2, 0],
    ][i % 4];
    rows.push({
      date: new Date(t + i * DAY).toISOString().slice(0, 10),
      home: 'Team ' + (i % 10),
      away: 'Team ' + ((i % 10) + 10),
      hg,
      ag,
      hth,
      hta,
    });
  }
  return rows;
}

test('league base rates come from the last three years and need a hundred matches', () => {
  const p = leagueProfile(buildArchive(leagueRows(200)), base);
  assert.equal(p.matches, 200);
  assert.equal(p.homeWin, 0.5);
  assert.equal(p.draw, 0.25);
  assert.equal(p.awayWin, 0.25);
  assert.equal(p.goalsPerMatch, 2.5);
  assert.equal(p.over25, 0.5);
  assert.equal(p.bothScored, 0.5);
  assert.equal(p.firstHalfShare, 0.4, '4 of every 10 goals came before the break');
  assert.equal(p.from, '2025-08-01');
  assert.equal(leagueProfile(buildArchive(leagueRows(99)), base), null);
  // Results older than three years are not "what usually happens" now.
  assert.equal(leagueProfile(buildArchive(leagueRows(200, '2015-08-01')), base), null);
  // Without half-time scores the rest still stands.
  const noBreak = leagueRows(200).map((r) => ({...r, hth: null, hta: null}));
  assert.equal(leagueProfile(buildArchive(noBreak), base).firstHalfShare, null);
});

// ---------- the cached loader ----------

function loader({files, env = {}, fail = () => false}) {
  let clock = base;
  const calls = [];
  const store = createMemoryStore();
  const fetcher = async (url, opts) => {
    calls.push({url, opts});
    const path = url.slice(OF_BASE_URL.length);
    if (fail(path)) return new Response('busy', {status: 503});
    return path in files ? Response.json(files[path]) : new Response('404', {status: 404});
  };
  const make = () =>
    createOpenFootball({
      env,
      store,
      storage: createStorage({store, now: () => clock}),
      fetcher,
      now: () => clock,
    });
  return {archive: make(), make, calls, store, advance: (ms) => (clock += ms)};
}

const SERIE_A = {
  '2013-14/it.1.json': {
    matches: [
      match('2013-09-22', 'Roma', 'Lazio Roma', [2, 0], [0, 0]),
      match('2014-02-09', 'Lazio Roma', 'Roma', [0, 0]),
    ],
  },
  '2025-26/it.1.json': {
    matches: [
      match('2025-09-21', 'SS Lazio', 'AS Roma', [0, 1], [0, 1]),
      match('2026-05-17', 'AS Roma', 'SS Lazio', [2, 0], [1, 0]),
    ],
  },
  '2026-27/it.1.json': {matches: [match('2026-12-28', 'SS Lazio', 'AS Roma')]}, // not played
};
const DERBY = {fdCode: 'SA', home: 'AS Roma', away: 'SS Lazio', kickoff: '2026-12-28T19:45:00Z'};

test('a league is compiled from its season files once, then served from the store', async () => {
  const x = loader({files: SERIE_A});
  const r = await x.archive.insightsFor(DERBY);
  assert.equal(r.league, 'Serie A');
  assert.equal(r.headToHead.meetings, 4);
  assert.equal(r.through, '2026-05-17');
  assert.equal(r.since, '2013');
  assert.equal(r.partial, false);
  assert.equal(r.missingSeasons.length, 11, 'the seasons between 2013/14 and 2025/26');
  assert.equal(r.missingSeasons[0], '2014/15');
  assert.equal(r.profile, null, 'four matches are no base rate');
  assert.equal(x.calls.length, 17, 'one request per season since 2010/11');
  assert.ok(x.calls.every((c) => c.url.startsWith(OF_BASE_URL) && c.url.endsWith('/it.1.json')));
  assert.ok(
    x.calls.every((c) => !c.opts.headers && !c.opts.body),
    'a public file: no key, no headers, nothing sent',
  );

  await x.archive.insightsFor({...DERBY, home: 'SS Lazio', away: 'AS Roma'});
  assert.equal(x.calls.length, 17, 'the same instance reuses the archive');
  await x.make().insightsFor(DERBY);
  assert.equal(x.calls.length, 17, 'a new instance reads it from the store');

  x.advance(8 * DAY);
  await x.make().insightsFor(DERBY);
  assert.equal(x.calls.length, 34, 'after a week it is compiled again');
});

test('an API-Football fixture uses the same archive through its league id', async () => {
  const x = loader({files: SERIE_A});
  const r = await x.archive.insightsFor({apLeagueId: 135, home: 'AS Roma', away: 'Lazio'});
  assert.equal(r.headToHead.meetings, 4);
});

test('no archive for the competition, or switched off: nothing is fetched', async () => {
  const x = loader({files: SERIE_A});
  assert.equal(await x.archive.insightsFor({...DERBY, fdCode: 'CL'}), null);
  const offSwitch = loader({files: SERIE_A, env: {OPENFOOTBALL: 'off'}});
  assert.equal(offSwitch.archive.enabled(), false);
  assert.equal(await offSwitch.archive.insightsFor(DERBY), null);
  assert.equal(x.calls.length + offSwitch.calls.length, 0);
});

test('a failed season file keeps what loaded and is retried within the hour', async () => {
  let broken = true;
  const x = loader({files: SERIE_A, fail: (path) => broken && path.startsWith('2025-26/')});
  const first = await x.archive.insightsFor(DERBY);
  assert.equal(first.partial, true);
  assert.equal(first.headToHead.meetings, 2, 'only the seasons that loaded');
  broken = false;
  x.advance(61 * 60_000);
  const second = await x.make().insightsFor(DERBY);
  assert.equal(second.partial, false);
  assert.equal(second.headToHead.meetings, 4);
});

test('an unreachable archive gives nothing, waits half an hour, and never throws', async () => {
  let down = true;
  const x = loader({files: SERIE_A, fail: () => down});
  assert.equal(await x.archive.insightsFor(DERBY), null);
  assert.equal(x.calls.length, 17);
  assert.equal(await x.make().insightsFor(DERBY), null);
  assert.equal(x.calls.length, 17, 'no retry storm while it is down');
  down = false;
  x.advance(31 * 60_000);
  assert.equal((await x.make().insightsFor(DERBY)).headToHead.meetings, 4);

  // A fetch that rejects outright (DNS, timeout) is the same as a failed file.
  const store = createMemoryStore();
  const dead = createOpenFootball({
    env: {},
    store,
    storage: createStorage({store, now: () => base}),
    fetcher: async () => {
      throw new Error('network');
    },
    now: () => base,
  });
  assert.equal(await dead.insightsFor(DERBY), null);
});

test('a good archive is not replaced by an empty one from a bad moment', async () => {
  let down = false;
  const x = loader({files: SERIE_A, fail: () => down});
  await x.archive.insightsFor(DERBY);
  down = true;
  x.advance(8 * DAY);
  const r = await x.make().insightsFor(DERBY);
  assert.equal(r.headToHead.meetings, 4, 'the older copy is still right about the past');
});

// ---------- in the service ----------

function serviceWith(env = {}) {
  const store = createMemoryStore();
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.startsWith(OF_BASE_URL)) {
      const path = url.slice(OF_BASE_URL.length);
      return path in SERIE_A ? Response.json(SERIE_A[path]) : new Response('404', {status: 404});
    }
    return Response.json({matches: []}); // football-data.org team histories
  };
  const service = createService({
    env: {FOOTBALL_DATA_ORG_KEY: 'fd-test', ...env},
    store,
    fetcher,
    now: () => base,
  });
  return {service, store, calls};
}

const listed = (store) =>
  store.setJSON('listing/' + LISTING, {
    items: [
      {
        key: 'fd:300',
        provider: 'fd',
        leagueKey: 'fd:SA',
        fdCode: 'SA',
        home: 'AS Roma',
        away: 'SS Lazio',
        homeTeamId: 100,
        awayTeamId: 110,
        kickoff: '2026-12-28T19:45:00Z',
      },
    ],
  });

test('the match insights carry the archive beside the other sections', async () => {
  const {service, store} = serviceWith();
  await listed(store);
  const d = await service.insights('fd:300', LISTING);
  assert.equal(d.archive.headToHead.meetings, 4);
  assert.equal(d.archive.league, 'Serie A');
  assert.ok(d.home && d.away, 'form is still there');
});

test('OPENFOOTBALL=off leaves the archive out and says so', async () => {
  const {service, store, calls} = serviceWith({OPENFOOTBALL: 'off'});
  await listed(store);
  const d = await service.insights('fd:300', LISTING);
  assert.equal(d.archive, null);
  assert.ok(!calls.some((u) => u.startsWith(OF_BASE_URL)));
  const row = service.status().providers.find((p) => p.name === 'openfootball');
  assert.deepEqual(row, {
    name: 'openfootball',
    configured: false,
    role: 'Archive',
    keyless: true,
    disabled: true,
  });
});

test('the status lists the archive as a keyless source, on by default', () => {
  const {service} = serviceWith();
  const row = service.status().providers.find((p) => p.name === 'openfootball');
  assert.deepEqual(row, {name: 'openfootball', configured: true, role: 'Archive', keyless: true});
});

test('the setup check reports the archive', async () => {
  const on = await serviceWith({CRON_SECRET: 's'}).service.diagnostics.run();
  assert.match(on.items.find((i) => i.id === 'openfootball').detail, /No key needed/);
  const offCheck = await serviceWith({
    CRON_SECRET: 's',
    OPENFOOTBALL: 'off',
  }).service.diagnostics.run();
  assert.match(offCheck.items.find((i) => i.id === 'openfootball').detail, /Switched off/);
});

// ---------- on the page ----------

test('the page block shows the record, the base rates and where they come from, escaped', async () => {
  const {archiveBlockForTest} = await import('../public/js/views/insights.js');
  const names = {home: '<b>Roma</b>', away: 'Lazio'};
  const archive = buildArchive(ROWS);
  const html = archiveBlockForTest(
    {
      league: 'Serie A',
      headToHead: archiveHeadToHead(archive, 'AS Roma', 'SS Lazio'),
      profile: leagueProfile(buildArchive(leagueRows(200)), base),
      through: '2026-09-20',
      missingSeasons: ['2021/22', '2022/23'],
    },
    names,
  );
  assert.ok(!html.includes('<b>Roma'));
  assert.match(html, /4 league meetings on record since 2013/);
  assert.match(html, /3W · 1D · Lazio 0W \(goals 5–0\)/);
  assert.match(html, /2W · 0D · 0L in 2/);
  assert.match(html, /half-time 0–1/);
  assert.match(html, /home win 50% · draw 25% · away win 25% · 2\.50 goals a match/);
  assert.match(html, /40% of goals before the break/);
  assert.match(html, /newest result is from 2026-09-20/);
  assert.match(html, /Base rates, not a forecast/);
  assert.match(html, /no results for 2021\/22, 2022\/23, so this record is incomplete/);

  const never = archiveBlockForTest(
    {
      league: 'Serie A',
      headToHead: archiveHeadToHead(archive, 'AC Milan', 'SS Lazio'),
      profile: null,
    },
    names,
  );
  assert.match(never, /No league meetings on record/);
  assert.equal(archiveBlockForTest(null, names), '');
  assert.equal(archiveBlockForTest({league: 'x', headToHead: null, profile: null}, names), '');
});

test('the connection line does not ask for a key the archive does not need', async () => {
  const source = await (
    await import('node:fs/promises')
  ).readFile(new URL('../public/js/views/connection.js', import.meta.url), 'utf8');
  assert.match(source, /filter\(\(p\) => !p\.keyless\)/);
});
