import type { OrderStatus, OrderView } from './api';

export const STATUS_LABEL: Record<OrderStatus, { text: string; tone: 'ok' | 'accent' | 'warn' | '' }> = {
  matched: { text: 'Waiting to contact', tone: '' },
  contacted: { text: 'Asked for a price', tone: 'accent' },
  quoted: { text: 'Quote ready: your approval', tone: 'accent' },
  approved: { text: 'Approved', tone: 'accent' },
  held: { text: 'Money held, awaiting publication', tone: 'accent' },
  published: { text: 'Published, verifying link', tone: 'accent' },
  verified: { text: 'Link verified', tone: 'ok' },
  released: { text: 'Complete', tone: 'ok' },
  declined: { text: 'Declined', tone: 'warn' },
  expired: { text: 'Expired', tone: 'warn' },
  cancelled: { text: 'Cancelled', tone: 'warn' },
  failed_verification: { text: 'Link not found: refunded', tone: 'warn' },
  refunded: { text: 'Refunded', tone: 'warn' },
};

/** Plain money formatting (formatPrice would print "No fee" for 0, which is wrong for a wallet balance). */
export const money = (minor: number | null, currency: OrderView['currency']) =>
  minor === null ? '–' : new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency, minimumFractionDigits: 2 }).format(minor / 100);
