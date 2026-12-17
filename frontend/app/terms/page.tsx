import Link from 'next/link';
import { LegalPage } from '../../components/LegalPage';
import { SITE_DOMAIN, SUPPORT_EMAIL } from '../../lib/site';

export const metadata = { title: 'Terms of service · Linktuno' };

export default function Terms() {
  return (
    <LegalPage title="Terms of service" updated="17 December 2026" draft={false}>
      <p>
        These terms are a contract between you and Appic Softwares, Jaipur, Rajasthan, India (&quot;Linktuno&quot;, &quot;we&quot;, &quot;us&quot;). They apply to every visitor, customer
        and site owner who uses {SITE_DOMAIN} or our emails. If you do not agree, do not use the service.
      </p>

      <h2>1. The service in short</h2>
      <p>
        Linktuno is a managed marketplace for editorial guest posts, sponsored placements, and publisher collaborations. We analyse your website, suggest sites in your niche that rank above you, and contact the owners of the sites you choose, on your
        behalf. A site owner can answer with a price (a paid placement), a condition (a link exchange) or an agreement to publish for free (an editorial placement). You approve what you
        want. We then verify the published link ourselves and settle the money.
      </p>
      <p>
        We are an intermediary. We do not own or control the sites we suggest, we are not their agent, and the placement agreement is between you and the site owner. We cannot guarantee
        that a site owner replies, agrees, publishes, or keeps a link live.
      </p>

      <h2>2. Who can use it</h2>
      <ul>
        <li>You must be at least 18 and able to enter a binding contract. If you sign up for a business, you confirm you may bind it.</li>
        <li>The service is for business use. Consumer-protection rights that apply only to consumers do not apply to business use, except where the law says otherwise.</li>
        <li>You must give accurate details, keep your password secret, and tell us about unauthorised use. You are responsible for activity under your account.</li>
      </ul>

      <h2>3. Verification and sender details</h2>
      <p>
        Before we send outreach for you we require a verified email address, your sender name and postal address (shown in email footers, as anti-spam law requires), and proof that you
        control the domain you promote, using a DNS record, a meta tag or a file that we give you.
      </p>

      <h2>4. Orders</h2>
      <ol>
        <li><strong>Request.</strong> You choose sites and an order type, and may set a budget, an anchor text and a brief. We contact each site owner for you.</li>
        <li><strong>Quote.</strong> For paid orders you see the full price (the site owner&apos;s price plus our fee) before anything is held.</li>
        <li><strong>Approval and payment hold.</strong> When you approve a quote, you pay the exact order total via our checkout provider (or from any existing wallet balance). The funds stay protected in order escrow until the live link is verified.</li>
        <li><strong>Publication.</strong> The site owner publishes your link on the agreed page.</li>
        <li><strong>Verification and release.</strong> Our own check confirms that the page is live, links to your page, can be indexed by search engines, and uses your anchor text when you set one. For paid placements, rel=&quot;sponsored&quot; is accepted in line with search-engine disclosure guidelines; for editorial and link-exchange placements, the link must not be marked nofollow, sponsored, or UGC. Only then is the order verified and released after the cooling window.</li>
      </ol>
      <p>
        If the link is not found live when we check, the order is refunded automatically back to your original payment method (or wallet balance when paid from a wallet). We decide whether a link meets the criteria above, acting reasonably and using the result of
        our check. Link-exchange and free editorial orders involve no payment and no fee.
      </p>

      <h2>5. Fees, checkout and payments</h2>
      <ul>
        <li>Paid placements are billed per order upon quote approval (for example via PayPal in USD) so you do not need to keep a prepaid balance with us. Where wallet top-ups are enabled, funds are non-interest-bearing and not a bank deposit. We do not store card or bank details.</li>
        <li>Our fee is 20% of the site owner&apos;s price, with a minimum of ₹200 (INR) or $5 (USD), capped at ₹5,000 (INR) or $100 (USD) per order. It is shown with every quote before you approve it. We may change the fee for future orders on notice.</li>
        <li>Prices are exclusive of applicable taxes. Where GST or other statutory taxes apply, they are calculated and shown on checkout or invoices.</li>
        <li>If a quoted order is cancelled before publication or fails automated verification, any per-order checkout payment is refunded automatically to the original payment method. Unused wallet balances (where applicable) can also be refunded on request. Refunds are explained on the <Link href="/refunds">Refunds &amp; escrow</Link> page.</li>
      </ul>

      <h2>6. Terms for site owners</h2>
      <p>If you own a site we contact, or reply to one of our requests, you also agree that:</p>
      <ul>
        <li>You own or control the site and may agree to the placement. Your quote is a genuine offer that you will honour if the customer approves it.</li>
        <li>You will publish the link as agreed, keep it live for at least 90 days, disclosing paid placements with rel=&quot;sponsored&quot; where required, and not mark editorial or exchange links as nofollow, sponsored or UGC unless the order said so.</li>
        <li>You will disclose paid or sponsored content as the law and search-engine rules require.</li>
        <li>You give us your bank or PayPal details so we can pay you, and you confirm they are yours and correct. We pay released amounts to those details by manual transfer within 7 working days after the 7-day post-verification cooling window. Bank charges and your own taxes are your responsibility.</li>
        <li>If a link is removed or altered within 90 days, we may reverse the payment or set it against your future balance.</li>
        <li>You can opt out of all our emails at any time with the link in each email, and we will then stop contacting you.</li>
      </ul>

      <h2>7. Acceptable use</h2>
      <p>You must not use Linktuno to:</p>
      <ul>
        <li>promote anything illegal, deceptive, hateful, abusive, sexually explicit, or that infringes someone&apos;s rights, or any site that distributes malware or phishing;</li>
        <li>send spam, or give us addresses, claims or content that you know to be false or misleading;</li>
        <li>manipulate search rankings by means that search engines prohibit, beyond ordinary paid placements and exchanges that are properly disclosed;</li>
        <li>probe, scrape, overload, reverse engineer or bypass the limits and security of the service, or use it to harm others.</li>
      </ul>
      <p>We may refuse, pause or cancel an order, and remove content, that we reasonably believe breaks these rules or could harm site owners or our sender reputation.</p>

      <h2>8. Outreach on your behalf</h2>
      <p>
        You authorise us to email site owners in your name and to describe your site and offer as you provided it. Our emails state that they are sent on your behalf, identify your
        sender details, and include a one-click opt-out. We honour opt-outs, complaints and bounces for all customers, and may stop contacting any address. You must not ask us to
        contact someone who has opted out.
      </p>

      <h2>9. Content you give us</h2>
      <p>
        You keep ownership of your content (your pages, anchor text, briefs and drafts). You give us a licence to use, copy and send it to the site owners you choose and to process it
        to run the service. You promise it is yours to give, lawful, accurate and not infringing. Third-party metrics and rankings we show come from outside data and are estimates.
      </p>

      <h2>10. No guarantee of results</h2>
      <p>Links can help visibility, but we do not promise any ranking, traffic, sales or other outcome, or that a site stays indexed. The service is provided &quot;as is&quot; and &quot;as available&quot;.</p>

      <h2>11. Liability</h2>
      <p>
        Nothing in these terms limits liability that cannot be limited by law (such as for fraud or death or personal injury caused by negligence). Otherwise, to the extent the law allows:
        we are not liable for indirect or consequential loss, lost profit, lost data or loss of ranking; and our total liability for any claim is limited to the fees you paid us for the
        order concerned. We are not responsible for what a site owner does or fails to do.
      </p>

      <h2>12. Indemnity</h2>
      <p>You will compensate us for claims, losses and costs arising from your content, your sites, your breach of these terms, or your breach of law or third-party rights.</p>

      <h2>13. Suspension and ending</h2>
      <p>
        You may stop using the service and ask us to delete your account at any time (orders in progress are settled first). We may suspend or end your account, with notice where
        reasonable, if you break these terms, create risk or harm for others, or the law requires it. Sections that by their nature should survive (payments owed, liability, indemnity,
        governing law) continue after the account ends.
      </p>

      <h2>14. Changes</h2>
      <p>
        We may update these terms. For material changes we will notify you by email or in the product at least 14 days before they apply to new orders. Orders already placed stay under the
        terms in force when you placed them. Continued use after a change means you accept it.
      </p>

      <h2>15. Governing law and disputes</h2>
      <p>
        These terms are governed by the laws of India. The courts at Jaipur, Rajasthan, India have exclusive jurisdiction. Please
        contact us first so we can try to resolve a dispute informally.
      </p>

      <h2>16. Contact</h2>
      <p>
        Support and notices: {SUPPORT_EMAIL}. Grievance Officer: Legal &amp; Compliance Desk, Appic Softwares, Jaipur, Rajasthan, India ({SUPPORT_EMAIL}). We acknowledge complaints within 48 hours and aim to resolve them within 30 days.
      </p>
    </LegalPage>
  );
}
