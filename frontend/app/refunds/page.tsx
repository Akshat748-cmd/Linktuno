import { LegalPage } from '../../components/LegalPage';

export const metadata = { title: 'Refunds and escrow · Linktuno' };

export default function Refunds() {
  return (
    <LegalPage title="Refunds & escrow" updated="[date]">
      <h2>How your money is protected</h2>
      <ol>
        <li>You add funds to your Linktuno wallet. Unused wallet funds are yours and can be refunded on request [refund method and timeline].</li>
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
      <h2>Fees</h2>
      <p>Our fee is shown with every quote before you approve. It is a percentage of the site owner&apos;s price with a minimum, and is not charged for link-exchange or free editorial orders.</p>
      <h2>After release</h2>
      <p>Once released, funds belong to the site owner. If a link is later removed within [guarantee period], contact [support email] and we will help resolve it with the site owner; refunds after release are at our discretion unless the law says otherwise.</p>
    </LegalPage>
  );
}
