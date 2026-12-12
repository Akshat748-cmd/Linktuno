import { randomBytes } from 'node:crypto';
import {
  DAILY_SEND_CAP,
  effectivePriceMinor,
  parsePriceToMinor,
  remainingQuota,
  utcDay,
  validateTemplate,
  BODY_MAX_URLS,
} from '@linktuno/core';
import { hashEmail } from '@linktuno/core/server';
import type { SafeFetcher } from '@linktuno/net';
import { CreateCampaignRequest, type ApiErrorBody, type CampaignView, type CreateCampaignResponse } from '@linktuno/shared-types';
import type { FastifyInstance } from 'fastify';
import type { AccountStore } from '../account-store';
import type { Auth } from '../auth/create-auth';
import type { CampaignStore, NewCampaignTarget, StoredCampaign } from '../campaign-store';
import { renderForTarget } from '../campaigns/render';
import type { Config } from '../config';
import type { AnalysisStore } from '../store';
import { hasTargetContact } from '../views';
import { checkSendGates } from '../campaigns/gates';
import { resolveSessionUser } from './auth';

export interface CampaignRouteDeps {
  auth: Auth;
  config: Config;
  store: AnalysisStore;
  accounts: AccountStore;
  campaigns: CampaignStore;
  fetcher: SafeFetcher;
}

const err = (code: string, message: string, details?: unknown): ApiErrorBody =>
  ({ error: { code, message, ...(details !== undefined ? { details } : {}) } }) as ApiErrorBody;

export function toCampaignView(c: StoredCampaign): CampaignView {
  const counts: Record<string, number> = {};
  for (const t of c.targets) counts[t.status] = (counts[t.status] ?? 0) + 1;
  return {
    id: c.id,
    analysisId: c.analysisId,
    status: c.status,
    currency: c.currency,
    subject: c.subject,
    body: c.body,
    linkExchange: { enabled: c.linkExchangeEnabled, urls: c.linkExchangeUrls },
    targets: c.targets.map((t) => ({ targetId: t.targetId, domain: t.domain, priceMinor: t.priceMinor, status: t.status })),
    counts,
    totalOfferedMinor: c.targets.filter((t) => t.status === 'queued').reduce((sum, t) => sum + t.priceMinor, 0),
  };
}

function normaliseExchangeUrl(raw: string, verifiedDomains: string[]): string | null {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!verifiedDomains.some((d) => host === d || host.endsWith(`.${d}`))) return null;
  return u.href;
}

export function registerCampaignRoutes(app: FastifyInstance, deps: CampaignRouteDeps): void {
  const { auth, config, store, accounts, campaigns, fetcher } = deps;

  app.post('/api/campaigns', async (req, reply) => {
    // 1. authenticated
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const parsed = CreateCampaignRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(err('BAD_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid request.'));
    const body = parsed.data;

    // 2. analysis owned (ADR-006: never decrypt contact_email_enc in API process)
    const analysis = await store.get(body.analysisId, { decryptContacts: false });
    if (!analysis) return reply.code(404).send(err('NOT_FOUND', 'Analysis not found.'));
    if (analysis.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this analysis.'));

    // 3. every targetId belongs to that analysis (and none repeated)
    const ids = body.targets.map((t) => t.targetId);
    if (new Set(ids).size !== ids.length) return reply.code(400).send(err('BAD_REQUEST', 'A site was selected more than once.'));
    const byId = new Map(analysis.targets.map((t) => [t.id, t]));
    const selected = body.targets.map((s) => ({ sel: s, target: byId.get(s.targetId) }));
    if (selected.some((s) => !s.target)) {
      return reply.code(403).send(err('FORBIDDEN_TARGET', 'One or more selected sites do not belong to this analysis.'));
    }
    const noContact = selected.filter((s) => !s.target || !hasTargetContact(s.target)).map((s) => s.target?.domain ?? '');
    if (noContact.length > 0) {
      return reply.code(422).send(err('NO_CONTACT', `No contact email for: ${noContact.join(', ')}.`, { domains: noContact }));
    }

    // 4-6. email verified, profile complete, not suspended, analysed domain verified (re-verified if stale)
    const gate = await checkSendGates({ user, analysis, accounts, fetcher });
    if (!gate.ok) return reply.code(gate.status).send(err(gate.code, gate.message));
    const profile = gate.profile;
    const verifiedDomains = gate.domains.filter((d) => d.verifiedAt).map((d) => d.domain);

    // 7. template valid
    const templateErrors = validateTemplate({ subject: body.subject, body: body.body });
    if (templateErrors.length > 0) return reply.code(422).send(err('TEMPLATE_INVALID', templateErrors[0] as string, { errors: templateErrors }));

    // 8. prices valid and every selected target has an effective price
    const defaultsMinor: Record<string, number> = {};
    const selectedCategories = new Set(selected.map((s) => s.target?.category ?? ''));
    for (const [category, raw] of Object.entries(body.categoryDefaults)) {
      if (!selectedCategories.has(category)) return reply.code(400).send(err('BAD_REQUEST', `Unknown category default "${category}".`));
      const p = parsePriceToMinor(raw);
      if (!p.ok) return reply.code(422).send(err('PRICE_INVALID', `Invalid default price for ${category}.`, { category }));
      defaultsMinor[category] = p.minor;
    }
    const priced: Array<{ targetId: string; priceMinor: number }> = [];
    const missing: string[] = [];
    const invalid: string[] = [];
    for (const { sel, target } of selected) {
      let own: number | null = null;
      if (sel.price !== null && sel.price !== undefined && String(sel.price).trim() !== '') {
        const p = parsePriceToMinor(sel.price);
        if (!p.ok) {
          invalid.push(target?.domain ?? '');
          continue;
        }
        own = p.minor;
      }
      const eff = effectivePriceMinor({ targetPriceMinor: own, category: target?.category ?? '', categoryDefaultsMinor: defaultsMinor });
      if (eff === null) missing.push(target?.domain ?? '');
      else priced.push({ targetId: sel.targetId, priceMinor: eff });
    }
    if (invalid.length > 0) return reply.code(422).send(err('PRICE_INVALID', `Invalid price for: ${invalid.join(', ')}.`, { domains: invalid }));
    if (missing.length > 0) {
      return reply.code(422).send(err('PRICE_MISSING', `Set a price (or a category default) for: ${missing.join(', ')}.`, { domains: missing }));
    }

    // 9. link-exchange URLs on a verified domain
    let exchangeUrls: string[] = [];
    if (body.linkExchange.enabled) {
      const raw = body.linkExchange.urls.map((u) => u.trim()).filter(Boolean);
      if (raw.length === 0 || raw.length > BODY_MAX_URLS) {
        return reply.code(422).send(err('EXCHANGE_INVALID', `Add 1 to ${BODY_MAX_URLS} link exchange URLs.`));
      }
      const normalised = raw.map((u) => normaliseExchangeUrl(u, verifiedDomains));
      if (normalised.some((u) => u === null)) {
        return reply.code(422).send(err('EXCHANGE_INVALID', 'Link exchange URLs must be on one of your verified domains.'));
      }
      exchangeUrls = normalised as string[];
    }

    // Build recipients: first occurrence of an address wins, later ones are marked skipped_duplicate (FR-S5).
    const seen = new Set<string>();
    let duplicates = 0;
    const rows: NewCampaignTarget[] = selected.map(({ target }, i) => {
      const preHashed = target?.contactEmailHash ? { hash: target.contactEmailHash, kid: target.hashKid ?? 1 } : null;
      const { hash, kid } = preHashed ?? hashEmail(target?.contactEmail as string, config.HASH_SECRET);
      const dup = seen.has(hash);
      seen.add(hash);
      if (dup) duplicates += 1;
      return {
        targetId: (target as { id: string }).id,
        domain: (target as { domain: string }).domain,
        priceMinor: (priced[i] as { priceMinor: number }).priceMinor,
        recipientEmailHash: hash,
        hashKid: kid,
        unsubscribeToken: randomBytes(32).toString('base64url'),
        status: dup ? 'skipped_duplicate' : 'queued',
      };
    });

    const stored = await campaigns.create({
      userId: user.id,
      analysisId: analysis.id,
      currency: body.currency,
      linkExchangeEnabled: body.linkExchange.enabled,
      linkExchangeUrls: exchangeUrls,
      subject: body.subject,
      body: body.body,
      replyTo: user.email,
      categoryDefaultsMinor: defaultsMinor,
      targets: rows,
    });

    const first = stored.targets.find((t) => t.status === 'queued') ?? stored.targets[0];
    const firstRow = rows.find((r) => r.targetId === first?.targetId);
    const sample = renderForTarget(
      stored,
      { domain: first?.domain ?? '', priceMinor: first?.priceMinor ?? 0, unsubscribeToken: firstRow?.unsubscribeToken ?? '' },
      { senderName: profile.senderName, senderAddress: profile.senderAddress, userSite: analysis.analysedDomain, publicUrl: config.PUBLIC_URL },
    );

    const reserved = await campaigns.reservedToday(user.id, utcDay());
    const res: CreateCampaignResponse = {
      campaign: toCampaignView(stored),
      sample,
      quota: { cap: DAILY_SEND_CAP, remaining: remainingQuota(reserved) },
      duplicates,
    };
    return reply.code(201).send(res);
  });

  app.get<{ Params: { id: string } }>('/api/campaigns/:id', async (req, reply) => {
    const user = await resolveSessionUser(req, auth);
    if (!user) return reply.code(401).send(err('UNAUTHORIZED', 'Please log in.'));
    const c = await campaigns.get(req.params.id);
    if (!c) return reply.code(404).send(err('NOT_FOUND', 'Campaign not found.'));
    if (c.userId !== user.id) return reply.code(403).send(err('FORBIDDEN', 'You do not have access to this campaign.'));
    reply.header('cache-control', 'no-store');
    return toCampaignView(c);
  });
}
