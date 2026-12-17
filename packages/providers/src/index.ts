import { MockCaptchaProvider, MockContactProvider, MockEmailProvider, MockSerpProvider } from './mock';
import { createLlmProvider, type LlmEnv } from './llm-factory';
import { TurnstileCaptchaProvider } from './turnstile';
import { createHash } from 'node:crypto';
import { resolve as resolveDns } from 'node:dns/promises';
import { INDUSTRIES } from '@linktuno/core';
import type { SafeFetcher } from '@linktuno/net';
import { OpenSeoClient, type FetchLike } from './openseo';
import { CachedMetricsProvider, InMemoryMetricsCache, OpenSeoMetricsProvider, type MetricsCache, type MetricsProvider } from './metrics';
import { classifySitesDetailed, extractKeywords } from './llm-tasks';
import { GEMINI_DEFAULT_MODEL } from './llm-gemini';
import { SiteContactProvider } from './site-contacts';
import { SiteProfiler } from './site-profile';
import { heuristicKeywords } from './keywords';
import { detectSiteType, isPlatform, isTrainingInstitute, normalizeDomain, rankCandidates } from './discovery';
import { OpenSeoSerpProvider, parseCompetitor, parseSerpResults } from './serp-openseo';
import { SerpApiSerpProvider } from './serp-serpapi';
import type { ContactProvider, Providers, SerpProvider } from './types';

/**
 * Automatic code fingerprint of the discovery, filtering, keyword, and SERP-parsing rules.
 * Changes automatically whenever any discovery/filter code changes, invalidating stale DB cache rows on deploy.
 */
export const DISCOVERY_FINGERPRINT = createHash('sha256')
  .update(
    [
      isPlatform,
      isTrainingInstitute,
      detectSiteType,
      rankCandidates,
      heuristicKeywords,
      parseSerpResults,
      SiteProfiler.prototype.profile,
      classifySitesDetailed,
      extractKeywords,
      GEMINI_DEFAULT_MODEL,
      JSON.stringify(INDUSTRIES),
    ]
      .map(String)
      .join('\n'),
  )
  .digest('hex')
  .slice(0, 10);

export * from './types';
export * from './mock';
export { TurnstileCaptchaProvider } from './turnstile';
export * from './llm';
export * from './llm-tasks';
export { ClaudeLlmProvider, CLAUDE_DEFAULT_MODEL } from './llm-claude';
export { GeminiLlmProvider, GEMINI_DEFAULT_MODEL } from './llm-gemini';
export { createLlmProvider, type LlmEnv } from './llm-factory';
export { SiteContactProvider, CONTACT_PATHS } from './site-contacts';
export { heuristicKeywords };
export * from './metrics';
export { SiteProfiler, type SiteProfile } from './site-profile';
export { extractEmails, rankEmails } from './emails';
export { OpenSeoClient, OpenSeoError, OPENSEO_DEFAULT_URL } from './openseo';
export { OpenSeoSerpProvider, parseCompetitor, parseSerpResults };
export { SerpApiSerpProvider, SerpApiError, fetchSerpApiAccount, type SerpApiAccountQuota } from './serp-serpapi';
export { rankCandidates, isPlatform, isTrainingInstitute, normalizeDomain, detectSiteType };

export interface ProviderEnv extends LlmEnv {
  PROVIDER_MODE: 'mock' | 'live';
  TURNSTILE_SECRET?: string | undefined;
  /** Where target sites come from. Default mock (fake `.example` domains). */
  SERP_PROVIDER?: 'mock' | 'openseo' | 'serpapi' | undefined;
  /** SerpApi key (SERP_PROVIDER=serpapi). The free plan has 250 searches a month. */
  SERPAPI_API_KEY?: string | undefined;
  /** Google country for SerpApi, e.g. in or us. */
  SERPAPI_GL?: string | undefined;
  /** Authority numbers (rank, spam score) for each target. none = not shown. */
  METRICS_PROVIDER?: 'none' | 'openseo' | undefined;
  /** Where contact emails come from. Default mock. `site` = read the target site's own public pages. */
  CONTACT_PROVIDER?: 'mock' | 'site' | undefined;
  OPENSEO_API_KEY?: string | undefined;
  /** Legacy name: accepted when it holds an `oseo_` key. */
  DATAFORSEO_API_KEY?: string | undefined;
  OPENSEO_PROJECT_ID?: string | undefined;
  /** Google location code (2356 = India, 2840 = United States). */
  SERP_LOCATION_CODE?: number | undefined;
  SERP_LANGUAGE?: string | undefined;
}

export interface ProviderDeps {
  /** Required for CONTACT_PROVIDER=site. */
  fetcher?: SafeFetcher;
  /** Shared metrics cache (Postgres in production). Defaults to in-memory. */
  metricsCache?: MetricsCache;
  /** Test seam for OpenSEO. */
  openSeoFetch?: FetchLike;
}

async function mailDomainAcceptsMail(domain: string): Promise<boolean> {
  try {
    return (await resolveDns(domain, 'MX')).length > 0;
  } catch {
    return false;
  }
}

/**
 * Picks implementations from env. Each data source is chosen separately (SERP_PROVIDER, CONTACT_PROVIDER) so real data can be
 * tried locally while mail stays fake. PROVIDER_MODE=live refuses to start unless every source is real: never silently serve fake data.
 */
export function createProviders(env: ProviderEnv, deps: ProviderDeps = {}): Providers {
  const serpKind = env.SERP_PROVIDER ?? 'mock';
  const contactKind = env.CONTACT_PROVIDER ?? 'mock';
  if (env.PROVIDER_MODE === 'live') {
    const missing = [serpKind === 'mock' && 'SERP_PROVIDER', contactKind === 'mock' && 'CONTACT_PROVIDER', !env.TURNSTILE_SECRET && 'TURNSTILE_SECRET'].filter(Boolean);
    if (missing.length > 0) throw new Error(`PROVIDER_MODE=live needs real adapters/keys: ${missing.join(', ')}.`);
  }

  let serp: SerpProvider = new MockSerpProvider();
  let metrics: MetricsProvider | null = null;
  if (serpKind === 'openseo' || env.METRICS_PROVIDER === 'openseo') {
    const key = env.OPENSEO_API_KEY ?? (env.DATAFORSEO_API_KEY?.startsWith('oseo_') ? env.DATAFORSEO_API_KEY : undefined);
    if (!key) throw new Error('SERP_PROVIDER=openseo needs OPENSEO_API_KEY');
    if (!env.OPENSEO_PROJECT_ID) throw new Error('SERP_PROVIDER=openseo needs OPENSEO_PROJECT_ID');
    const client = new OpenSeoClient({ apiKey: key, projectId: env.OPENSEO_PROJECT_ID, ...(deps.openSeoFetch ? { fetch: deps.openSeoFetch } : {}) });
    if (serpKind === 'openseo') {
      serp = new OpenSeoSerpProvider(client, {
        ...(env.SERP_LOCATION_CODE ? { locationCode: env.SERP_LOCATION_CODE } : {}),
        ...(env.SERP_LANGUAGE ? { languageCode: env.SERP_LANGUAGE } : {}),
      });
    }
    if (env.METRICS_PROVIDER === 'openseo') metrics = new CachedMetricsProvider(new OpenSeoMetricsProvider(client), deps.metricsCache ?? new InMemoryMetricsCache());
  }

  if (serpKind === 'serpapi') {
    if (!env.SERPAPI_API_KEY) throw new Error('SERP_PROVIDER=serpapi needs SERPAPI_API_KEY');
    serp = new SerpApiSerpProvider({ apiKey: env.SERPAPI_API_KEY, ...(env.SERPAPI_GL ? { gl: env.SERPAPI_GL } : {}), ...(env.SERP_LANGUAGE ? { hl: env.SERP_LANGUAGE } : {}) });
  }

  let contacts: ContactProvider = new MockContactProvider();
  if (contactKind === 'site') {
    if (!deps.fetcher) throw new Error('CONTACT_PROVIDER=site needs a fetcher');
    contacts = new SiteContactProvider({ fetcher: deps.fetcher, hasMx: mailDomainAcceptsMail });
  }

  return {
    serp,
    metrics,
    contacts,
    captcha: env.TURNSTILE_SECRET ? new TurnstileCaptchaProvider(env.TURNSTILE_SECRET) : new MockCaptchaProvider(),
    email: new MockEmailProvider(),
    llm: createLlmProvider(env),
    isMock: serpKind === 'mock' || contactKind === 'mock',
  };
}
