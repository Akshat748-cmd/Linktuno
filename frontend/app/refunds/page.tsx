import { LegalPage } from '../../components/LegalPage';
import { SUPPORT_EMAIL } from '../../lib/site';

export const metadata = { title: 'Refunds and escrow · Linktuno' };

export default function Refunds() {
  return (
    <LegalPage title="Refunds & escrow" updated="15 December 2026">
      <h2>How your money is protected</h2>
      <ol>
        <li>You add funds to your Linktuno wallet. Unused wallet funds are yours and can be refunded on request.</li>
        <li>When you approve a quote, the amount moves from your available balance into escrow. Nobody can spend it yet.</li>
        <li>The site owner publishes your link. Our own automated check then confirms the link is live, followed (no nofollow, sponsored or UGC), on an indexable page, and uses your requested anchor text when you set one.</li>
        <li>Only after that check passes do we pay the site owner and keep our fee.</li>
      </ol>
      <h2>When you get your money back</h2>
      <ul>
        <li>The site owner declines, never replies, or the quote expires: nothing was held, or the hold is returned in full.</li>
        <li>You cancel before publication: the hold is returned in full.</li>
        <li>The link is not found live when we check: the hold is returned in full.</li>
      </ul>
      <h2>Our role and refund requests</h2>
      <p>Linktuno is a platform provider: we connect you with site owners, hold payment in escrow and verify the published link. The publishing agreement is between you and the site owner.</p>
      <ul>
        <li><strong>Platform-level problems</strong> (for example a payment that was taken but not credited, or a payment stuck during processing): contact {SUPPORT_EMAIL}. We resolve these and refund where due within 7 working days.</li>
        <li><strong>Disputes with a site owner</strong> (for example about the content or the link): contact {SUPPORT_EMAIL} with your order details. When you raise a refund request, we will give you the details of the other party and the order contract so you can take it up with them.</li>
      </ul>
      <h2>Fees</h2>
      <p>Our fee is shown with every quote before you approve. It is a percentage of the site owner&apos;s price with a minimum, and is not charged for link-exchange or free editorial orders.</p>
      <h2>After release</h2>
      <p>Once released, funds belong to the site owner. If a link is later removed within [guarantee period], contact {SUPPORT_EMAIL} and we will help resolve it with the site owner; refunds after release are at our discretion unless the law says otherwise.</p>
    </LegalPage>
  );
}
