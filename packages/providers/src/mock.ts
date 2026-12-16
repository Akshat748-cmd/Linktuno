import { createHash } from 'node:crypto';
import { categoryLabel } from '@linktuno/core';
import type { Candidate, CaptchaProvider, Contact, ContactProvider, EmailProvider, SerpProvider } from './types';

function seed(input: string): number {
  return createHash('sha256').update(input).digest().readUInt32BE(0);
}
function rng(s: number) {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ['north', 'bright', 'quiet', 'maple', 'lumen', 'harbor', 'ember', 'atlas', 'willow', 'summit', 'cedar', 'orbit', 'pine', 'solstice', 'tidal', 'velvet', 'copper', 'meridian', 'fable', 'drift', 'ridge', 'nimbus', 'saffron', 'lantern'];
const LAST = ['journal', 'review', 'weekly', 'notes', 'digest', 'hub', 'press', 'guide', 'lab', 'desk', 'post', 'daily', 'times', 'club', 'works', 'index'];
const TITLES = ['Guides & Reviews', 'Stories and Practical Advice', 'Independent Insights', 'Expert Tips & How-tos', 'News, Trends & Analysis', 'The Complete Resource'];

/**
 * Deterministic fake SERP. Domains use the reserved ".example" TLD on purpose:
 * we never invent claims about real websites.
 */
export class MockSerpProvider implements SerpProvider {
  async findCompetitors(q: { niche: string; category: string; ownDomain: string; limit: number }): Promise<Candidate[]> {
    const rand = rng(seed(`${q.category}|${q.niche}`));
    const seen = new Set<string>([q.ownDomain]);
    const out: Candidate[] = [];
    let guard = 0;
    while (out.length < q.limit && guard++ < q.limit * 10) {
      const first = FIRST[Math.floor(rand() * FIRST.length)] as string;
      const last = LAST[Math.floor(rand() * LAST.length)] as string;
      const domain = `${first}${last}.example`;
      if (seen.has(domain)) continue;
      seen.add(domain);
      const title = `${first[0]?.toUpperCase()}${first.slice(1)} ${last[0]?.toUpperCase()}${last.slice(1)} — ${TITLES[Math.floor(rand() * TITLES.length)]}`;
      out.push({
        domain,
        title,
        nicheLabel: categoryLabel(q.category),
        category: q.category,
        metrics: {
          authority: Math.round(18 + rand() * 62),
          monthlyVisits: Math.round((2 + rand() * 180) * 1000),
        },
        acceptsGuestPosts: rand() < 0.2 ? null : rand() < 0.75,
      });
    }
    return out;
  }
}

export class MockContactProvider implements ContactProvider {
  async findContact(domain: string): Promise<Contact | null> {
    const r = rng(seed(`contact|${domain}`))();
    if (r < 0.25) return null;
    return { email: `editor@${domain}`, source: r < 0.6 ? 'contact_page' : 'hunter' };
  }
}

export class MockCaptchaProvider implements CaptchaProvider {
  async verify(): Promise<boolean> {
    return true;
  }
}

/** Records messages in memory. Never touches the network. */
export class MockEmailProvider implements EmailProvider {
  readonly sent: Array<{ to: string; subject: string; text: string; html?: string; replyTo: string; headers: Record<string, string>; idempotencyKey: string }> = [];
  /** Test hook: make the next N sends throw (provider outage). */
  failNext = 0;
  async send(msg: { to: string; subject: string; text?: string; html?: string; replyTo?: string; headers?: Record<string, string> }, opts: { idempotencyKey: string }) {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error('provider unavailable');
    }
    // Idempotent like a real provider: the same key never produces a second message.
    if (!this.sent.some((m) => m.idempotencyKey === opts.idempotencyKey)) {
      this.sent.push({
        to: msg.to,
        subject: msg.subject,
        text: msg.text ?? '',
        ...(msg.html ? { html: msg.html } : {}),
        replyTo: msg.replyTo ?? '',
        headers: msg.headers ?? {},
        idempotencyKey: opts.idempotencyKey,
      });
    }
    return { messageId: `mock-${opts.idempotencyKey}` };
  }
}
