import {createStorage} from './service/storage.mjs';
import {createProviderClient} from './service/provider.mjs';
import {createCatalog} from './service/catalog.mjs';
import {createFixtures} from './service/fixtures.mjs';
import {createLookup} from './service/lookup.mjs';
import {createHistory} from './service/history.mjs';
import {createStandings} from './service/standings.mjs';
import {createStrikerApi} from './service/strikerapi.mjs';
import {createOpenFootball} from './service/openfootball.mjs';
import {createInsights} from './service/insights.mjs';
import {createForecast} from './service/forecast.mjs';
import {createPicks} from './service/picks.mjs';
import {createPrefetch} from './service/prefetch.mjs';
import {createAccounts} from './service/accounts.mjs';
import {createPickStore} from './service/pickstore.mjs';
import {createReminders} from './service/reminders.mjs';
import {createPickOfTheDay} from './service/potd.mjs';
import {createDiagnostics} from './service/diagnostics.mjs';
import {createClv} from './service/clv.mjs';
import {createCalibration} from './service/calibration.mjs';
import {createLineups} from './service/lineups.mjs';
import {createShares} from './service/shares.mjs';
import {createSupabase} from './supabase.mjs';
import {settle} from './model.mjs';

export {AppError} from './errors.mjs';
export {hash, dates} from './util.mjs';

const off = (v) => ['off', 'false', '0', 'no'].includes(String(v ?? '').toLowerCase());

/** Wires the football service from its parts. All I/O is injected for testability. */
export function createService({env: rawEnv, store, fetcher = fetch, now = Date.now, sendPush}) {
  // API_FOOTBALL=off leaves API-Football out while its key stays set (a suspended account, a
  // used-up quota): every part then behaves as if there were no key.
  const apiFootballOff = off(rawEnv.API_FOOTBALL);
  const env = apiFootballOff ? {...rawEnv, API_FOOTBALL_KEY: ''} : rawEnv;
  const storage = createStorage({store, now});
  const provider = createProviderClient({env, store, fetcher, now, storage});
  const strikerApi = createStrikerApi({env, provider, now});
  const openFootball = createOpenFootball({env, store, storage, fetcher, now});
  const {catalog, league} = createCatalog({env, provider, strikerApi});
  const {fixtures} = createFixtures({env, store, provider, league, strikerApi});
  const lookup = createLookup({env, provider, strikerApi});
  const history = createHistory({provider, now});
  const {standings} = createStandings({env, provider, league, strikerApi});
  const lineups = createLineups({storage, strikerApi, now});
  const {withForm, insights} = createInsights({
    env,
    now,
    storage,
    history,
    lookup,
    strikerApi,
    standings,
    lineups,
    openFootball,
  });
  // Fixture lists include each team's recent form when its history is already cached.
  const fixturesWithForm = async (params) => {
    const result = await fixtures(params);
    return {...result, fixtures: await withForm(result.fixtures)};
  };
  const calibration = createCalibration({storage, now, lookup});
  const {forecast} = createForecast({
    env,
    store,
    now,
    storage,
    provider,
    lookup,
    history,
    strikerApi,
    calibration,
  });
  // Accounts and their picks live in Supabase (optional); everything else uses the store.
  const supabaseUrl = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseSecret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const supabasePublishable =
    env.SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const supabase =
    supabaseUrl && supabaseSecret
      ? createSupabase({
          url: supabaseUrl,
          key: supabaseSecret,
          authKey: supabasePublishable,
          fetcher,
        })
      : null;
  const pickStore = createPickStore({storage, supabase});
  const clv = createClv({storage, strikerApi, now});
  const {picks, save, settlePicks, settleDue, deletePick, mergePicks} = createPicks({
    now,
    storage,
    lookup,
    pickStore,
    clv,
  });
  const shares = createShares({supabase, pickStore, storage, now});
  const accounts = createAccounts({env, supabase, storage, now, mergePicks});
  // Looks up a finished match and says whether the pick was right (null while it is not over).
  const settleMatch = async (item, outcome) => settle((await lookup.fresh(item)).raw, outcome);
  const diagnostics = createDiagnostics({
    env,
    now,
    storage,
    store,
    supabase,
    accountProviders: () => accounts.info().providers ?? [],
  });
  const potd = createPickOfTheDay({env, now, storage, fixtures, forecast, settleMatch});
  const reminders = createReminders({env, now, storage, pickStore, settleDue, send: sendPush});
  const prefetch = createPrefetch({
    env,
    now,
    provider,
    catalog,
    fixtures,
    standings,
    history,
    strikerApi,
  });

  const status = () => ({
    connected: !!(env.API_FOOTBALL_KEY || env.FOOTBALL_DATA_ORG_KEY),
    storage: store.kind ?? 'unknown',
    accounts: accounts.info(),
    push: reminders.info(),
    providers: [
      {
        name: 'API-Football',
        configured: !!env.API_FOOTBALL_KEY,
        role: 'Primary',
        ...(apiFootballOff ? {disabled: true} : {}),
      },
      {name: 'football-data.org', configured: !!env.FOOTBALL_DATA_ORG_KEY, role: 'Fallback'},
      {name: 'StrikerAPI', configured: !!env.STRIKERAPI_API_KEY, role: 'Enrichment'},
      // Public-domain results archive: no key, on unless OPENFOOTBALL=off.
      {
        name: 'openfootball',
        configured: openFootball.enabled(),
        role: 'Archive',
        keyless: true,
        ...(openFootball.enabled() ? {} : {disabled: true}),
      },
    ],
  });

  return {
    status,
    catalog,
    fixtures: fixturesWithForm,
    insights,
    standings,
    forecast,
    picks,
    save,
    settlePicks,
    deletePick,
    accounts,
    shares,
    reminders,
    potd,
    diagnostics,
    clv,
    calibration,
    lineups,
    prefetch: prefetch.run,
    budget: storage.budget,
  };
}
