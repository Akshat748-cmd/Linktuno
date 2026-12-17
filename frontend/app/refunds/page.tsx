import { LegalPage } from '../../components/LegalPage';
import { SUPPORT_EMAIL } from '../../lib/site';

export const metadata = { title: 'Refunds and escrow · Linktuno' };

export default function Refunds() {
  return (
    <LegalPage title="Refunds & escrow" updated="17 December 2026" draft={false}>
      <h2>How your money is protected</h2>
      <ol>
        <li>You pay per order only after a site owner quotes a price you approve — no prepaid wallet balance is required under PayPal checkout.</li>
        <li>Once payment is captured, the order total is locked under escrow protection. Neither party can withdraw it while publication is pending.</li>
        <li>The site owner publishes your link. Our automated check then confirms the link is live, on an indexable page, uses your requested anchor text when you set one, and meets disclosure rules (rel=&quot;sponsored&quot; is accepted on paid placements; editorial and exchange links must be followed without nofollow, sponsored, or UGC).</li>
        <li>Only after that check passes and the 7-day post-verification cooling window clears is the payout settled to the site owner.</li>
      </ol>
      <h2>When you get your money back</h2>
      <ul>
        <li>The site owner declines, never replies, or the quote expires before payment: nothing is charged.</li>
        <li>You cancel before verification, or the site owner declines after payment: the captured order amount is refunded automatically to your original payment method (PayPal / card).</li>
        <li>The link is not found live when we check: the captured order amount is refunded automatically to your original payment method.</li>
      </ul>
      <h2>Our role and refund requests</h2>
      <p>Linktuno is a platform provider: we connect you with site owners, protect order payments in escrow and verify the published link. The publishing agreement is between you and the site owner.</p>
      <ul>
        <li><strong>Platform-level problems</strong> (for example a payment that was captured without activating the order, or a refund delayed by the payment processor): contact {SUPPORT_EMAIL}. We resolve these and complete refunds within 7 working days.</li>
        <li><strong>Disputes with a site owner</strong> (for example about the content or the link): contact {SUPPORT_EMAIL} with your order details. When you raise a refund request, we will give you the details of the other party and the order contract so you can take it up with them.</li>
      </ul>
      <h2>Fees</h2>
      <p>Our fee is shown with every quote before you approve: 20% of the site owner&apos;s price (minimum ₹200 or $5, capped at ₹5,000 or $100 per order), and is not charged for link-exchange or free editorial orders.</p>
      <h2>After release</h2>
      <p>Once released, funds belong to the site owner. If a link is later removed within 90 days, contact {SUPPORT_EMAIL} and we will help resolve it with the site owner; refunds after release are at our discretion unless the law says otherwise.</p>
    </LegalPage>
  );
}
