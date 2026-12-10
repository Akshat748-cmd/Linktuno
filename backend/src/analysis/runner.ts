import { categoryLabel, detectCategory, registrableDomain, sanitizeScraped, sameRegistrableDomain } from '@linktuno/core';
import { SafeFetchError, type SafeFetcher } from '@linktuno/net';
import type { Providers } from '@linktuno/providers';
import type { AnalysisErrorCode } from '@linktuno/shared-types';
import { extractSiteSignals, looksJsOnly } from './extract';
import { COST, type SpendTracker } from '../infra/spend';
import type { AnalysisStore, StoredTarget } from '../store';

export const MAX_TARGETS = 40;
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
  store: AnalysisStore;
  providers: Providers;
  fetcher: SafeFetcher;
  stepDelayMs: number;
  /** Global provider-spend accounting (daily limit enforced at analysis creation). */
  spend?: SpendTracker;
  log: { error: (obj: unknown, msg?: string) => void };
}

/** Runs one unit of background work. Used in-process (dev/test) and by the BullMQ worker, so behaviour is identical. */
export class AnalysisPipeline {
  constructor(private readonly deps: RunnerDeps) {}

  private async findContact(domain: string) {
    await this.deps.spend?.add(COST.contactLookup);
    return this.deps.providers.contacts.findContact(domain);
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
    await Promise.all(
      pending.map(async (t) => {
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
      }),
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

      // 24h cache per analysed domain.
      const cached = analysis.category ? null : await store.getCache(analysis.analysedDomain);
      if (cached) {
        await sleep(stepDelayMs);
        const targets = analysis.userId
          ? await Promise.all(
              cached.targets.map(async (t) => {
                if (t.contactStatus !== 'pending') return t;
                const lookup = await this.findContact(t.domain);
                return {
                  ...t,
                  contactEmail: lookup?.email ?? null,
                  contactSource: lookup?.source ?? null,
                  contactStatus: (lookup ? 'found' : 'none') as StoredTarget['contactStatus'],
                };
              }),
            )
          : cached.targets;
        await store.setTargets(id, targets);
        await store.update(id, { niche: cached.niche, category: cached.category, status: 'done', step: 'finding_contacts' });
        return;
      }

      // 1. fetch site
      let category = analysis.category;
      let niche = analysis.niche;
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
        if (looksJsOnly(signals)) throw new PipelineError('JS_ONLY', ERROR_MESSAGES.JS_ONLY);
        await sleep(stepDelayMs);

        // 2. detect niche / category
        await store.update(id, { step: 'detecting_niche' });
        const corpus = [signals.title, signals.description, ...signals.headings, signals.text].join(' ');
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
      const candidates = await providers.serp.findCompetitors({ niche, category, ownDomain: analysis.analysedDomain, limit: MAX_TARGETS });
      await this.deps.spend?.add(COST.serpQuery);
      const seen = new Set<string>();
      const unique = candidates.filter((c) => {
        const d = registrableDomain(c.domain) ?? c.domain;
        if (seen.has(d) || sameRegistrableDomain(c.domain, analysis.analysedDomain)) return false;
        seen.add(d);
        return true;
      });
      await sleep(stepDelayMs);

      // 4. contacts: only for the 3 shown to anonymous users; authenticated owners get all contacts immediately.
      await store.update(id, { step: 'finding_contacts' });
      const contactLimit = analysis.userId ? unique.length : ANON_CONTACT_LOOKUPS;
      const targets: Omit<StoredTarget, 'id' | 'analysisId'>[] = [];
      for (const [i, c] of unique.entries()) {
        const lookup = i < contactLimit ? await this.findContact(c.domain) : undefined;
        targets.push({
          domain: sanitizeScraped(c.domain),
          title: sanitizeScraped(c.title),
          nicheLabel: sanitizeScraped(c.nicheLabel, 80),
          category: c.category,
          metrics: c.metrics,
          acceptsGuestPosts: c.acceptsGuestPosts,
          contactEmail: lookup?.email ?? null,
          contactSource: lookup?.source ?? null,
          contactStatus: i < contactLimit ? (lookup ? 'found' : 'none') : 'pending',
        });
      }
      await sleep(stepDelayMs);

      await store.setTargets(id, targets);
      await store.putCache(analysis.analysedDomain, { niche, category, targets });
      await store.update(id, { status: 'done' });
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
