import { categoryLabel, detectCategory, detectIndustries, registrableDomain, sanitizeScraped, sameRegistrableDomain } from '@linktuno/core';
import { SafeFetchError, type SafeFetcher } from '@linktuno/net';
import { SiteProfiler, classifySitesDetailed, detectSiteType, extractKeywords, heuristicKeywords, isTrainingInstitute, passesQuality, type Candidate, type Providers, type SiteClassification, type SiteSummary } from '@linktuno/providers';
import type { AnalysisErrorCode } from '@linktuno/shared-types';
import { mapLimit } from './concurrency';
import { extractSiteSignals, looksJsOnly, mergeSignals, pickInfoLinks, type SiteSignals } from './extract';
import { COST, type SpendTracker } from '../infra/spend';
import type { QuotaAlertService } from '../infra/quota-alerts';
import type { AnalysisStore, StoredTarget } from '../store';

export const MAX_TARGETS = 40;
/** Contact lookups run this many at a time: each reads several pages, so one after another takes minutes. */
const CONTACT_CONCURRENCY = 8;
const ANON_CONTACT_LOOKUPS = 3;

export interface AnalysisRunner {
  start(analysisId: string): void | Promise<void>;
  /** Called after the user picks a category for a needs_category analysis. */
  resume(analysisId: string): void | Promise<void>;
  /** Called after an analysis is claimed: look up contacts for the targets that were hidden from the preview. */
  enrichContacts(analysisId: string): void | Promise<void>;
}

class PipelineError extends Error {
  constructor(
    readonly code: AnalysisErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const ERROR_MESSAGES: Record<AnalysisErrorCode, string> = {
  UNREACHABLE: "We couldn't reach that website. Check the address and try again.",
  BOT_BLOCKED: 'That website blocked our request. Sites behind strict bot protection cannot be analysed yet.',
  JS_ONLY: "That website only shows content after JavaScript runs, so we couldn't read it.",
  INTERNAL: 'Something went wrong on our side. Please try again.',
};

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

export interface RunnerDeps {
  /** Search phrases checked per analysis. Default 15. */
  keywordCount?: number;
  /** Read each target's homepage for its industries. On for real data; off for the fake mock sites. */
  profileSites?: boolean;
  /** Authority filter; only used when providers.metrics is set. */
  quality?: { minRank: number; maxSpam: number; lookups: number };
  /** Namespaces the domain_cache by discovery code hash + provider/market config so code or env updates auto-invalidate old rows. */
  cacheScope?: string;
  /** Cache TTL in ms (0 disables reading/writing domain_cache, e.g. in local dev). Undefined uses store default (24h). */
  cacheTtlMs?: number;
  store: AnalysisStore;
  providers: Providers;
  fetcher: SafeFetcher;
  stepDelayMs: number;
  /** Global provider-spend accounting (daily limit enforced at analysis creation). */
  spend?: SpendTracker;
  /** Optional free-tier quota threshold alerts (50/75/90%). */
  quotas?: Pick<QuotaAlertService, 'record'>;
  /** True when each keyword triggers a separate external SERP query (e.g. SerpApi). */
  serpCallsPerKeyword?: boolean;
  log: { error: (obj: unknown, msg?: string) => void };
}

/** Runs one unit of background work. Used in-process (dev/test) and by the BullMQ worker, so behaviour is identical. */
export class AnalysisPipeline {
  constructor(private readonly deps: RunnerDeps) {}

  private cacheKey(domain: string): string {
    return this.deps.cacheScope ? `${domain}#${this.deps.cacheScope}` : domain;
  }

  private async findContact(domain: string) {
    await this.deps.spend?.add(COST.contactLookup);
    return this.deps.providers.contacts.findContact(domain);
  }

  /**
   * With a metrics provider: only the first `lookups` candidates (already ordered by "keywords above you") are checked,
   * in small parallel batches; each paid lookup is counted in the spend tracker, cache hits are free. A site whose
   * metrics cannot be fetched is dropped (we do not show unverified quality). Without one, candidates pass unchanged.
   * Anonymous runs cap paid metrics lookups to 10 so unauthenticated traffic cannot drain monthly vendor rows.
   */
  private async vet(candidates: Candidate[], isAnonymous = false): Promise<Candidate[]> {
    const { providers, quality, spend } = this.deps;
    if (!providers.metrics || !quality) return candidates;
    const cap = isAnonymous ? Math.min(quality.lookups, 10) : quality.lookups;
    const pool = candidates.slice(0, cap);
    const out: Candidate[] = [];
    for (let i = 0; i < pool.length; i += 4) {
      const batch = await Promise.all(
        pool.slice(i, i + 4).map(async (c) => {
          try {
            const r = await (providers.metrics as NonNullable<Providers['metrics']>).getMetrics(c.domain);
            if (!r.fromCache) await spend?.add(COST.metricsLookup);
            if (!r.metrics || !passesQuality(r.metrics, quality)) return null;
            const m = r.metrics;
            return { ...c, metrics: { ...c.metrics, rank: m.rank, spamScore: m.spamScore, backlinks: m.backlinks, referringDomains: m.referringDomains, metricsDate: m.fetchedAt.slice(0, 10) } };
          } catch (err) {
            this.deps.log.error({ err, domain: c.domain }, 'metrics lookup failed');
            return null;
          }
        }),
      );
      for (const c of batch) if (c) out.push(c);
    }
    return out;
  }

  /**
   * Reads each candidate's homepage to learn which industries it covers (and its real title). Small parallel batches,
   * robots.txt respected; a site that cannot be read keeps its other data and simply shows no industries.
   */
  private fallbackIndustries(c: Candidate): string[] {
    const kwText = (c.details?.rankingKeywords ?? []).map((k) => k.keyword).join(' ');
    return detectIndustries(`${c.title} ${c.title} ${kwText}`, { max: 2, minHits: 2 }).map((h) => h.id);
  }

  private async profile(candidates: Candidate[], excludeTraining = false): Promise<{ candidates: Candidate[]; agencyDomains: Set<string> }> {
    const agencyDomains = new Set<string>();
    if (!this.deps.profileSites) {
      const kept = excludeTraining ? candidates.filter((c) => !isTrainingInstitute(c.domain, c.title)) : candidates;
      return { candidates: kept, agencyDomains };
    }
    const profiler = new SiteProfiler({ fetcher: this.deps.fetcher });
    const out = await mapLimit(candidates, 8, async (c) => {
      const p = await profiler.profile(c.domain);
      if (!p) {
        if (excludeTraining && isTrainingInstitute(c.domain, c.title)) return null;
        const inferred = this.fallbackIndustries(c);
        return inferred.length > 0 ? { ...c, details: { ...c.details, industries: inferred } } : c;
      }
      if (excludeTraining && (p.isTraining || isTrainingInstitute(c.domain, p.title || c.title))) return null;
      if (p.isAgency) agencyDomains.add(c.domain.toLowerCase());
      const industries = p.industries.length > 0 ? p.industries : this.fallbackIndustries({ ...c, title: p.title || c.title });
      return { ...c, title: p.title || c.title, details: { ...c.details, industries } };
    });
    return { candidates: out.filter((c): c is Candidate => c !== null), agencyDomains };
  }

  /**
   * Search phrases that describe the user's business. The model is asked first; if there is none, or it fails or
   * returns junk, built-in heuristics are used so an analysis never fails because of the model.
   * On a resumed analysis the page is not in memory, so it is fetched again (cheap, same safe fetcher).
   */
  /**
   * Drops search phrases that are really the user's own brand (e.g. "appic softwares" for appicsoftwares.com): the site
   * always ranks #1 for them, so they say nothing about the niche. Keeps the list as is if nothing else would remain.
   */
  static withoutBrand(keywords: string[], ownDomain?: string, siteTitle?: string): string[] {
    const reg = ownDomain ? (registrableDomain(ownDomain) ?? ownDomain) : '';
    const label = reg.split('.')[0]?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? '';
    // The business name as written on the page ("Ashish Memorial Public School (AMPS)" -> "ashish memorial public school"; a domain like ampsschool.in would not catch it).
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const name = norm((siteTitle ?? '').split(/[|\u2013\u2014]| - |:/)[0]?.replace(/\([^)]*\)/g, ' ') ?? '');
    const nameWords = name.split(' ').filter(Boolean);
    if (label.length < 4 && nameWords.length < 2) return keywords;
    const isBrand = (kw: string) => {
      if (nameWords.length >= 2 && (norm(kw).includes(name) || (norm(kw).split(' ').length >= 2 && name.includes(norm(kw))))) return true;
      if (label.length < 4) return false;
      const compact = kw.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (compact.length >= 5 && (compact.includes(label) || label.includes(compact))) return true;
      return kw.toLowerCase().split(/\s+/).some((w) => w.length >= 4 && label.startsWith(w));
    };
    const kept = keywords.filter((k) => !isBrand(k));
    return kept.length > 0 ? kept : keywords;
  }

  /** Reads up to two more pages that say what the business does (services, products, about) and merges them in. Never throws. */
  private async withInfoPages(home: SiteSignals, html: string, baseUrl: string): Promise<SiteSignals> {
    const links = pickInfoLinks(html, baseUrl, 2);
    if (links.length === 0) return home;
    const pages = await Promise.all(
      links.map(async (l) => {
        try {
          const r = await this.deps.fetcher(l, { acceptContentTypes: ['text/html', 'application/xhtml+xml'] });
          return r.status < 400 ? extractSiteSignals(r.text()) : null;
        } catch {
          return null;
        }
      }),
    );
    return mergeSignals(home, pages.filter((p): p is SiteSignals => p !== null));
  }

  private async keywordsFor(url: string, known: SiteSummary | null, niche: string, ownDomain?: string): Promise<string[]> {
    const { providers, fetcher, keywordCount = 15 } = this.deps;
    let site = known;
    if (!site) {
      try {
        const res = await fetcher(url, { acceptContentTypes: ['text/html', 'application/xhtml+xml'] });
        if (res.status < 400) {
          const home = extractSiteSignals(res.text());
          site = looksJsOnly(home) ? home : await this.withInfoPages(home, res.text(), res.finalUrl);
        }
      } catch {
        site = null;
      }
    }
    if (!site) return [niche.toLowerCase()];
    // JS-rendered pages leave (almost) no text: describe the business by the category the user picked so the model has something to go on.
    if (site.text.length < 150) site = { ...site, description: site.description || `A website in the ${niche} category.`, text: `${site.text} ${niche}`.trim() };
    if (providers.llm) {
      try {
        await this.deps.spend?.add(COST.llmCall);
        const result = AnalysisPipeline.withoutBrand((await extractKeywords(providers.llm, site, { max: keywordCount })).keywords, ownDomain, site.title);
        await this.deps.quotas?.record('llm', 1);
        return result;
      } catch (err) {
        this.deps.log.error({ err }, 'keyword extraction failed; using heuristics');
      }
    }
    const h = AnalysisPipeline.withoutBrand(heuristicKeywords(site, keywordCount, ownDomain), ownDomain, site.title);
    return h.length > 0 ? h : [niche.toLowerCase()];
  }

  /**
   * Looks up contacts for targets still `pending` (idempotent: finished targets are skipped, so a retry only redoes the rest).
   * Throws if any lookup failed so the caller can retry; call `markEnrichmentFailed` after the last attempt.
   */
  async enrichContacts(id: string): Promise<void> {
    const { store } = this.deps;
    const analysis = await store.get(id);
    if (!analysis || !analysis.userId) return; // only claimed analyses are enriched
    const pending = analysis.targets.filter((t) => t.contactStatus === 'pending');
    let failures = 0;
    await mapLimit(
      pending,
      CONTACT_CONCURRENCY,
      async (t) => {
        try {
          const lookup = await this.findContact(t.domain);
          await store.updateTargetContact(id, t.id, {
            contactEmail: lookup?.email ?? null,
            contactSource: lookup?.source ?? null,
            contactStatus: lookup ? 'found' : 'none',
          });
        } catch (err) {
          failures += 1;
          this.deps.log.error({ err, analysisId: id, domain: t.domain }, 'contact lookup failed');
        }
      },
    );
    if (failures > 0) throw new Error(`${failures} contact lookup(s) failed`);
  }

  /** After the final failed attempt: stop showing "finding contact…" forever. */
  async markEnrichmentFailed(id: string): Promise<void> {
    const analysis = await this.deps.store.get(id);
    for (const t of analysis?.targets ?? []) {
      if (t.contactStatus === 'pending') {
        await this.deps.store.updateTargetContact(id, t.id, { contactEmail: null, contactSource: null, contactStatus: 'error' });
      }
    }
  }

  /**
   * Runs the analysis. Known failures (unreachable site, JS-only, ...) mark the analysis `failed` and return.
   * Unknown failures are rethrown when `retry` is true so the queue can retry; otherwise they mark it `failed`.
   * Progress is checkpointed in the store (category/niche, then targets), so a retry resumes instead of restarting.
   */
  async run(id: string, opts: { retry: boolean } = { retry: false }): Promise<void> {
    const { store, providers, fetcher, stepDelayMs } = this.deps;
    const analysis = await store.get(id);
    if (!analysis) return;

    try {
      // Checkpoint: targets already stored by an earlier attempt that died before marking done.
      if (analysis.targets.length > 0 && analysis.category) {
        await store.update(id, { status: 'done', step: 'finding_contacts' });
        return;
      }
      await store.update(id, { status: 'running', step: 'fetching_site' });

      // Domain cache (scoped by active discovery code fingerprint + provider/market config; disabled when cacheTtlMs === 0 or fresh === true).
      const useCache = !analysis.category && !analysis.fresh && (this.deps.cacheTtlMs === undefined || this.deps.cacheTtlMs > 0);
      const cached = useCache ? await store.getCache(this.cacheKey(analysis.analysedDomain)) : null;
      if (cached) {
        await sleep(stepDelayMs);
        const targets = analysis.userId
          ? await mapLimit(
              cached.targets,
              CONTACT_CONCURRENCY,
              async (t) => {
                if (t.contactStatus !== 'pending') return t;
                const lookup = await this.findContact(t.domain);
                return {
                  ...t,
                  ...(lookup?.pageUrl ? { details: { ...t.details, contactPageUrl: lookup.pageUrl } } : {}),
                  acceptsGuestPosts: t.acceptsGuestPosts ?? lookup?.acceptsGuestPosts ?? null,
                  contactEmail: lookup?.email ?? null,
                  contactSource: lookup?.source ?? null,
                  contactStatus: (lookup ? 'found' : 'none') as StoredTarget['contactStatus'],
                };
              },
            )
          : cached.targets;
        await store.setTargets(id, targets);
        await store.update(id, {
          niche: cached.niche,
          category: cached.category,
          ownRank: cached.ownRank ?? null,
          ...(cached.keywords ? { keywords: cached.keywords } : {}),
          status: 'done',
          step: 'finding_contacts',
        });
        return;
      }

      // 1. fetch site
      let category = analysis.category;
      let niche = analysis.niche;
      let summary: SiteSummary | null = null;
      if (!category) {
        const res = await fetcher(analysis.inputUrl, { acceptContentTypes: ['text/html', 'application/xhtml+xml'] }).catch((e) => {
          if (e instanceof SafeFetchError) throw new PipelineError('UNREACHABLE', ERROR_MESSAGES.UNREACHABLE);
          throw e;
        });
        if (res.status === 403 || res.status === 429 || res.status === 503) throw new PipelineError('BOT_BLOCKED', ERROR_MESSAGES.BOT_BLOCKED);
        if (res.status >= 400) throw new PipelineError('UNREACHABLE', ERROR_MESSAGES.UNREACHABLE);

        // If the site redirected to another registrable domain, analyse the final host and show it.
        const finalHost = new URL(res.finalUrl).hostname;
        const finalDomain = registrableDomain(finalHost);
        if (finalDomain && !sameRegistrableDomain(finalDomain, analysis.analysedDomain)) {
          await store.update(id, { redirectedFrom: analysis.analysedDomain, analysedDomain: finalDomain });
          analysis.analysedDomain = finalDomain;
        }

        const signals = extractSiteSignals(res.text());
        if (looksJsOnly(signals)) {
          // A page that only renders with JavaScript has no text for us to read. With at least a title we can still carry on:
          // the user picks the closest category (same step as for unclassifiable sites) and keywords come from that category.
          if (!signals.title.trim()) throw new PipelineError('JS_ONLY', ERROR_MESSAGES.JS_ONLY);
          await store.update(id, { status: 'needs_category', niche: null });
          return;
        }
        summary = await this.withInfoPages(signals, res.text(), res.finalUrl);
        await sleep(stepDelayMs);

        // 2. detect niche / category
        await store.update(id, { step: 'detecting_niche' });
        const corpus = [summary.title, summary.description, ...summary.headings, summary.text].join(' ');
        category = detectCategory(corpus);
        if (!category) {
          // Park: the user picks one (POST /category) which calls resume().
          await store.update(id, { status: 'needs_category', niche: sanitizeScraped(signals.title, 120) || null });
          return;
        }
        niche = categoryLabel(category);
        await sleep(stepDelayMs);
      }

      niche = niche ?? categoryLabel(category);
      await store.update(id, { status: 'running', step: 'detecting_niche', category, niche });

      // 3. competitors (own registrable domain excluded, duplicates removed)
      await store.update(id, { step: 'finding_competitors' });
      const keywords = providers.serp.needsKeywords ? await this.keywordsFor(analysis.inputUrl, summary, niche, analysis.analysedDomain) : undefined;
      const candidates = await providers.serp.findCompetitors({ niche, category, ownDomain: analysis.analysedDomain, limit: MAX_TARGETS, ...(keywords ? { keywords } : {}) });
      await this.deps.spend?.add(COST.serpQuery);
      if (!providers.isMock || providers.serp.needsKeywords) {
        await this.deps.quotas?.record('serp', this.deps.serpCallsPerKeyword ? Math.max(1, keywords?.length ?? 1) : 1);
      }
      const seen = new Set<string>();
      const unique = candidates.filter((c) => {
        const d = registrableDomain(c.domain) ?? c.domain;
        if (seen.has(d) || sameRegistrableDomain(c.domain, analysis.analysedDomain)) return false;
        seen.add(d);
        return true;
      });
      await sleep(stepDelayMs);

      // 3b. authority: look up rank / spam score for the best candidates, drop weak or spammy sites.
      // Own-site rank is resolved lazily only when a user requests a peer link exchange (saving 1 paid vendor lookup per analysis).
      let ownRank: number | null = null;
      if (!providers.metrics && providers.isMock) {
        let h = 0;
        for (const ch of analysis.analysedDomain) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        ownRank = 24 + (h % 26);
      }

      const { candidates: profiled, agencyDomains } = await this.profile(await this.vet(unique, !analysis.userId), category !== 'education');
      let llmInfo: Map<string, SiteClassification> | null = null;
      if (providers.llm && profiled.length > 0) {
        try {
          const llmCount = Math.ceil(profiled.length / 30);
          await this.deps.spend?.add(llmCount * COST.llmCall);
          llmInfo = await classifySitesDetailed(
            providers.llm,
            { domain: analysis.analysedDomain, niche },
            profiled.map((c) => {
              const kwHints = (c.details?.rankingKeywords ?? []).slice(0, 3).map((k) => k.keyword).join(', ');
              return { domain: c.domain, title: c.title, description: kwHints || c.nicheLabel };
            }),
          );
          await this.deps.quotas?.record('llm', llmCount);
        } catch (err) {
          this.deps.log.error({ err }, 'site classification failed; using rule-based labels');
        }
      }
      const vetted = profiled.map((c) => {
        const info = llmInfo?.get(c.domain.toLowerCase());
        const siteType = info && info.type !== 'other' ? info.type : detectSiteType(c.domain, c.title);
        const industries = info && info.industries.length > 0 ? info.industries : c.details?.industries;
        return { ...c, details: { ...c.details, siteType, ...(industries ? { industries } : {}) } };
      });

      // 4. contacts: only for the 3 shown to anonymous users; authenticated owners get all contacts immediately.
      await store.update(id, { step: 'finding_contacts' });
      const contactLimit = analysis.userId ? vetted.length : ANON_CONTACT_LOOKUPS;
      const targets: Omit<StoredTarget, 'id' | 'analysisId'>[] = await mapLimit(vetted, CONTACT_CONCURRENCY, async (c, i) => {
        const contactRes = i < contactLimit ? await this.findContact(c.domain) : undefined;
        const acceptsGuestPosts = c.acceptsGuestPosts ?? contactRes?.acceptsGuestPosts ?? null;
        const isAgency = agencyDomains.has(c.domain.toLowerCase());
        const currentSiteType = c.details?.siteType;
        const siteType =
          isAgency && acceptsGuestPosts !== true && currentSiteType !== 'listicle' && currentSiteType !== 'directory'
            ? 'competitor'
            : currentSiteType;
        const details =
          c.details || contactRes?.pageUrl
            ? {
                ...c.details,
                ...(siteType ? { siteType } : {}),
                ...(contactRes?.pageUrl ? { contactPageUrl: contactRes.pageUrl } : {}),
              }
            : undefined;
        return {
          domain: sanitizeScraped(c.domain),
          title: sanitizeScraped(c.title),
          nicheLabel: sanitizeScraped(c.nicheLabel, 80),
          category: c.category,
          metrics: c.metrics,
          ...(details ? { details } : {}),
          acceptsGuestPosts,
          contactEmail: contactRes?.email ?? null,
          contactSource: contactRes?.source ?? null,
          contactStatus: (i < contactLimit ? (contactRes ? 'found' : 'none') : 'pending') as StoredTarget['contactStatus'],
        };
      });
      await sleep(stepDelayMs);

      await store.setTargets(id, targets);
      await store.putCache(
        this.cacheKey(analysis.analysedDomain),
        { niche, category, ownRank, ...(keywords ? { keywords } : {}), targets },
        this.deps.cacheTtlMs,
      );
      await store.update(id, { ownRank, ...(keywords ? { keywords } : {}), status: 'done' });
    } catch (err) {
      const code: AnalysisErrorCode = err instanceof PipelineError ? err.code : 'INTERNAL';
      if (!(err instanceof PipelineError)) {
        this.deps.log.error({ err, analysisId: id }, 'analysis failed');
        if (opts.retry) throw err; // transient: let the queue retry; state stays `running`
      }
      await store.update(id, { status: 'failed', error: { code, message: ERROR_MESSAGES[code] } });
    }
  }
}

/**
 * Runs everything in-process. This is the dev/test runner (no Redis); production uses QueueRunner + the worker,
 * which call the very same AnalysisPipeline.
 */
export class InlineRunner implements AnalysisRunner {
  private readonly running = new Set<string>();
  private readonly pipeline: AnalysisPipeline;

  constructor(private readonly deps: RunnerDeps) {
    this.pipeline = new AnalysisPipeline(deps);
  }

  start(id: string) {
    this.launch(`a:${id}`, () => this.pipeline.run(id));
  }
  resume(id: string) {
    this.launch(`a:${id}`, () => this.pipeline.run(id));
  }
  enrichContacts(id: string) {
    this.launch(`c:${id}`, () => this.pipeline.enrichContacts(id).catch(async () => this.pipeline.markEnrichmentFailed(id)));
  }

  private launch(key: string, job: () => Promise<void>) {
    if (this.running.has(key)) return;
    this.running.add(key);
    job()
      .catch((err) => this.deps.log.error({ err, job: key }, 'background job crashed'))
      .finally(() => this.running.delete(key));
  }
}
