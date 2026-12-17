import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const analysisStatus = pgEnum('analysis_status', ['queued', 'running', 'needs_category', 'done', 'failed']);
export const currency = pgEnum('currency', ['INR', 'USD']);
export const campaignStatus = pgEnum('campaign_status', ['draft', 'sending', 'completed']);
export const campaignTargetStatus = pgEnum('campaign_target_status', [
  'queued', 'sending', 'sent', 'bounced', 'failed', 'skipped_suppressed', 'skipped_recent', 'skipped_duplicate',
]);
export const contactStatus = pgEnum('contact_status', ['pending', 'found', 'none', 'error']);
export const suppressionReason = pgEnum('suppression_reason', ['unsubscribed', 'hard_bounce', 'complaint']);

// ───────────────────────── auth (better-auth owns the shape of these four + rate_limits) ─────────────────────────
// Property names (camelCase) are what the better-auth drizzle adapter reads and writes.

export const users = pgTable('users', {
  id: id(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  // product fields (spec: users table)
  /** 'free' | 'pro'. Pro sees the full site list; set by ops until self-serve billing exists. */
  plan: text('plan').notNull().default('free'),
  senderName: text('sender_name'),
  senderAddress: text('sender_address'),
  /** Ops kill switch, checked by the send worker before every email. */
  sendingSuspendedAt: timestamp('sending_suspended_at', { withTimezone: true }),
});

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/** Credentials (provider "credential", holds the password hash) and OAuth links (provider "google"). */
export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('accounts_user_idx').on(t.userId), uniqueIndex('accounts_provider_account_uq').on(t.providerId, t.accountId)],
);

/** Email verification and password reset tokens. */
export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('verifications_identifier_idx').on(t.identifier)],
);

/** better-auth rate limiting (storage: database). Keys are per IP + path. */
export const rateLimits = pgTable('rate_limits', {
  id: id(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

export const userDomains = pgTable(
  'user_domains',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    verifyToken: text('verify_token').notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('user_domains_user_domain_uq').on(t.userId, t.domain)],
);

// ───────────────────────── analysis ─────────────────────────

export const analyses = pgTable(
  'analyses',
  {
    id: id(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    claimTokenHash: text('claim_token_hash'),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    inputUrl: text('input_url').notNull(),
    analysedDomain: text('analysed_domain').notNull(),
    redirectedFrom: text('redirected_from'),
    niche: text('niche'),
    category: text('category'),
    status: analysisStatus('status').notNull().default('queued'),
    step: text('step'),
    /** { code, message } shown to the user when status = failed. */
    error: jsonb('error'),
    /** Resumable checkpoint so a retried job continues from the last completed step. */
    state: jsonb('state'),
    attempt: integer('attempt').notNull().default(0),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    index('analyses_user_idx').on(t.userId),
    index('analyses_ip_created_idx').on(t.ipHash, t.createdAt),
    // Cleanup of unclaimed anonymous analyses.
    index('analyses_unclaimed_idx').on(t.createdAt).where(sql`user_id is null`),
  ],
);

export const targets = pgTable(
  'targets',
  {
    id: id(),
    analysisId: uuid('analysis_id').notNull().references(() => analyses.id, { onDelete: 'cascade' }),
    /** Relevance rank within the analysis (0 = best). */
    position: integer('position').notNull().default(0),
    domain: text('domain').notNull(),
    title: text('title').notNull(),
    nicheLabel: text('niche_label').notNull(),
    category: text('category').notNull(),
    metrics: jsonb('metrics').notNull().default({}),
    /** Keywords the site ranks for and the industries it covers: { rankingKeywords, industries }. */
    details: jsonb('details').notNull().default({}),
    /** AES-256-GCM encrypted (see crypto.ts). Decrypted only inside the send worker. */
    contactEmailEnc: bytea('contact_email_enc'),
    contactEmailHash: text('contact_email_hash'),
    hashKid: smallint('hash_kid'),
    contactStatus: contactStatus('contact_status').notNull().default('pending'),
    contactSource: text('contact_source'),
    acceptsGuestPosts: boolean('accepts_guest_posts'),
  },
  (t) => [
    uniqueIndex('targets_analysis_domain_uq').on(t.analysisId, t.domain),
    index('targets_analysis_contact_idx').on(t.analysisId, t.contactStatus),
    index('targets_analysis_position_idx').on(t.analysisId, t.position),
  ],
);

export const domainCache = pgTable('domain_cache', {
  domain: text('domain').primaryKey(),
  payload: jsonb('payload').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

// ───────────────────────── campaigns (used from Phase 3/4) ─────────────────────────

export const campaigns = pgTable(
  'campaigns',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    analysisId: uuid('analysis_id').notNull().references(() => analyses.id),
    currency: currency('currency').notNull(),
    linkExchangeEnabled: boolean('link_exchange_enabled').notNull().default(false),
    linkExchangeUrls: text('link_exchange_urls').array().notNull().default(sql`'{}'::text[]`),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** Verified email of the sender at creation time; used as Reply-To. */
    replyTo: text('reply_to').notNull().default(''),
    status: campaignStatus('status').notNull().default('draft'),
    createdAt: createdAt(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [index('campaigns_user_idx').on(t.userId)],
);

export const campaignTargets = pgTable(
  'campaign_targets',
  {
    id: id(),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id').notNull().references(() => targets.id),
    /** Effective price captured at creation. */
    price: numeric('price', { precision: 12, scale: 2 }).notNull(),
    recipientEmailHash: text('recipient_email_hash').notNull(),
    hashKid: smallint('hash_kid').notNull().default(1),
    unsubscribeToken: text('unsubscribe_token').notNull().unique(),
    status: campaignTargetStatus('status').notNull().default('queued'),
    /** Deterministic Message-ID so a retry can never produce a second distinct email. */
    messageId: text('message_id'),
    providerMessageId: text('provider_message_id'),
    sendingStartedAt: timestamp('sending_started_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('campaign_targets_campaign_target_uq').on(t.campaignId, t.targetId),
    index('campaign_targets_campaign_idx').on(t.campaignId),
    index('campaign_targets_target_idx').on(t.targetId),
    index('campaign_targets_recipient_sent_idx').on(t.recipientEmailHash, t.sentAt),
    // Reaper: find rows stuck in sending.
    index('campaign_targets_inflight_idx').on(t.status, t.sendingStartedAt).where(sql`status in ('queued','sending')`),
  ],
);

export const categoryDefaults = pgTable(
  'category_defaults',
  {
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    price: numeric('price', { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.category] })],
);

export const suppressionList = pgTable('suppression_list', {
  emailHash: text('email_hash').primaryKey(),
  hashKid: smallint('hash_kid').notNull().default(1),
  reason: suppressionReason('reason').notNull(),
  createdAt: createdAt(),
});

/** Daily send quota: reserved at /send, refunded on skips, consumed on provider accept. */
export const sendQuotaLedger = pgTable(
  'send_quota_ledger',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    dayUtc: date('day_utc').notNull(),
    reserved: integer('reserved').notNull().default(0),
    consumed: integer('consumed').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.dayUtc] })],
);

/** Transactional outbox: written in the same tx as the state change, relayed to BullMQ. */
export const outbox = pgTable(
  'outbox',
  {
    id: id(),
    topic: text('topic').notNull(),
    /** BullMQ jobId: makes publishing idempotent. */
    dedupeKey: text('dedupe_key').notNull().unique(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (t) => [index('outbox_unpublished_idx').on(t.createdAt).where(sql`published_at is null`)],
);

/** Raw provider events (bounce/complaint/delivery). Primary key makes webhook replay a no-op. */
export const emailEvents = pgTable('email_events', {
  providerEventId: text('provider_event_id').primaryKey(),
  campaignTargetId: uuid('campaign_target_id').references(() => campaignTargets.id, { onDelete: 'set null' }),
  type: text('type').notNull(),
  raw: jsonb('raw').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

// ───────────────────────── marketplace: ledger ─────────────────────────
// Append-only. `ledger_balances` is a locked running total per account, updated in the same transaction as the entries,
// so concurrent holds cannot overspend; `ledger_entries` is the audit trail the balances can always be rebuilt from.

export const ledgerTransactions = pgTable(
  'ledger_transactions',
  {
    id: id(),
    /** Makes every money movement apply once (webhook replays, queue redelivery). */
    idempotencyKey: text('idempotency_key').notNull().unique(),
    kind: text('kind').notNull(),
    currency: currency('currency').notNull(),
    orderId: uuid('order_id'),
    /** Hash of the content, to catch a key reused with different content. */
    fingerprint: text('fingerprint').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ledger_tx_order_idx').on(t.orderId)],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: id(),
    txId: uuid('tx_id').notNull().references(() => ledgerTransactions.id, { onDelete: 'restrict' }),
    account: text('account').notNull(),
    /** Signed minor units (paise / cents). */
    amount: bigint('amount', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_entries_account_idx').on(t.account, t.createdAt),
    index('ledger_entries_tx_idx').on(t.txId),
    check('ledger_entries_nonzero', sql`${t.amount} <> 0`),
  ],
);

export const ledgerBalances = pgTable('ledger_balances', {
  account: text('account').primaryKey(),
  currency: currency('currency').notNull(),
  balance: bigint('balance', { mode: 'number' }).notNull().default(0),
  updatedAt: updatedAt(),
}, (t) => [
  // Last line of defence behind the application check: a customer account can never be overdrawn.
  check('ledger_user_accounts_nonneg', sql`${t.account} not like 'user:%' or ${t.balance} >= 0`),
]);

// ───────────────────────── marketplace: orders ─────────────────────────
export const orderStatus = pgEnum('order_status', [
  'matched', 'contacted', 'quoted', 'approved', 'held', 'published', 'verified', 'released',
  'declined', 'expired', 'cancelled', 'failed_verification', 'refunded',
]);

/** One customer, one publisher site, one placement. Money moves only through the ledger, in the same transaction as the status change. */
export const orders = pgTable(
  'orders',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    /** Publisher site (normalised registrable domain). Also the publisher's ledger account id. */
    domain: text('domain').notNull(),
    analysisId: uuid('analysis_id').references(() => analyses.id, { onDelete: 'set null' }),
    /** 'paid' = money placement; 'exchange' = reciprocal link, no money moves. */
    kind: text('kind').notNull().default('paid'),
    status: orderStatus('status').notNull().default('matched'),
    currency: currency('currency').notNull().default('INR'),
    publisherPrice: bigint('publisher_price', { mode: 'number' }),
    fee: bigint('fee', { mode: 'number' }),
    total: bigint('total', { mode: 'number' }),
    /** URL of the published placement, set by the publisher or operator. */
    liveUrl: text('live_url'),
    /** Where the customer's link should point. */
    targetUrl: text('target_url'),
    /** The most the customer wants to pay for this site (minor units). Shown to the operator; approval is still the customer's call. */
    budget: bigint('budget', { mode: 'number' }),
    /** Pages of the customer's own verified site offered in a link exchange. */
    exchangeUrls: jsonb('exchange_urls').notNull().default(sql`'[]'::jsonb`),
    /** Proposed editorial article headlines when `kind = 'free'`. */
    pitchTopics: jsonb('pitch_topics').notNull().default(sql`'[]'::jsonb`),
    /** Writing sample URLs on the customer's verified domains when `kind = 'free'`. */
    sampleUrls: jsonb('sample_urls').notNull().default(sql`'[]'::jsonb`),
    /** Headline approved by the publisher when accepting a free editorial pitch. */
    acceptedTopic: text('accepted_topic'),
    /** Exact anchor text the customer wants on the link (verified by our link check when set). */
    anchorText: text('anchor_text'),
    /** Customer's article brief or draft for the publisher (plain text). */
    articleBrief: text('article_brief'),
    /** Optional dev/sandbox recipient override chosen by the user for testing 3-role flows. */
    contactEmailOverride: text('contact_email_override'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('orders_user_idx').on(t.userId, t.createdAt), index('orders_status_idx').on(t.status)],
);

/** Opt-in publisher supply catalog: populated whenever a site owner submits a 1-click reply card. */
export const publisherCatalog = pgTable('publisher_catalog', {
  domain: text('domain').primaryKey(),
  acceptsPaid: boolean('accepts_paid').notNull().default(false),
  paidPriceMinor: bigint('paid_price_minor', { mode: 'number' }),
  currency: currency('currency').notNull().default('INR'),
  acceptsExchange: boolean('accepts_exchange').notNull().default(false),
  exchangeWantUrl: text('exchange_want_url'),
  acceptsFree: boolean('accepts_free').notNull().default(false),
  turnaroundDays: integer('turnaround_days'),
  notes: text('notes'),
  optedInAt: timestamp('opted_in_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: updatedAt(),
});

/** Where to send a publisher's money (manual payouts). Details are encrypted; only the operator payout screen reads them. */
export const publisherPayoutDetails = pgTable('publisher_payout_details', {
  domain: text('domain').primaryKey(),
  method: text('method').notNull(),
  detailsEnc: bytea('details_enc').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: updatedAt(),
});

export const orderEvents = pgTable(
  'order_events',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: orderStatus('from_status'),
    toStatus: orderStatus('to_status').notNull(),
    actor: text('actor').notNull(),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [index('order_events_order_idx').on(t.orderId, t.createdAt)],
);

/** Outreach sent for an order and replies received (replies arrive at order+<id>@inbound domain). */
export const orderMessages = pgTable(
  'order_messages',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    direction: text('direction').notNull(),
    /** Recipient (out) hash, for the per-recipient cooldown. */
    recipientHash: text('recipient_hash'),
    /** Sender address of an inbound reply. Shown to the operator only. */
    fromAddr: text('from_addr'),
    subject: text('subject').notNull().default(''),
    body: text('body').notNull().default(''),
    /** Provider message id: makes an inbound webhook retry a no-op. */
    externalId: text('external_id').unique(),
    /** The mail provider's id for an outbound message: lets bounce/complaint webhooks find the order. */
    providerMessageId: text('provider_message_id'),
    hashKid: integer('hash_kid'),
    createdAt: createdAt(),
  },
  (t) => [index('order_messages_provider_msg_idx').on(t.providerMessageId), index('order_messages_order_idx').on(t.orderId, t.createdAt), index('order_messages_recipient_idx').on(t.recipientHash, t.createdAt)],
);

/** Wallet top-ups through a payment provider. A row is `succeeded` only after the provider's signed webhook (or the dev-only mock). */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    /** The provider's own id for the checkout (payment link / order). Unique per provider. */
    providerRef: text('provider_ref'),
    /** Captured payment transaction id used for direct refunds (e.g. PayPal capture id). */
    captureId: text('capture_id'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: currency('currency').notNull().default('INR'),
    /** created -> succeeded | failed | refunded */
    status: text('status').notNull().default('created'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('payments_user_idx').on(t.userId, t.createdAt),
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_provider_ref_uq').on(t.provider, t.providerRef),
  ],
);
