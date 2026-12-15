import { LegalPage } from '../../components/LegalPage';

export const metadata = { title: 'Terms of service · Linktuno' };

export default function Terms() {
  return (
    <LegalPage title="Terms of service" updated="[date]">
      <h2>1. Who we are</h2>
      <p>Linktuno is operated by [company legal name], [registered address] (&quot;Linktuno&quot;, &quot;we&quot;). By creating an account or placing an order you agree to these terms.</p>
      <h2>2. What the service does</h2>
      <p>We analyse your website, suggest sites in your niche, and contact the owners of the sites you choose on your behalf. Their replies and quotes are shown to you. We do not own those sites and cannot guarantee that an owner replies, agrees, or publishes.</p>
      <h2>3. Orders, payment and escrow</h2>
      <p>When you approve a quote, the total (the site owner&apos;s price plus our fee) is held from your wallet. It is released to the site owner, and our fee to us, only after our own check confirms that your link is live on the agreed page. If the link is not live, the held amount returns to your wallet. Link-exchange and free editorial orders involve no payment. See the Refunds &amp; escrow page.</p>
      <h2>4. Your responsibilities</h2>
      <ul>
        <li>You own, or are allowed to promote, every website and page you submit.</li>
        <li>Content you supply is lawful, accurate, and not misleading, and does not infringe anyone&apos;s rights.</li>
        <li>You will not use the service for spam, illegal, or deceptive purposes, or to promote prohibited content.</li>
        <li>Paid placements may need to be disclosed as sponsored under the rules that apply to you and to the publisher.</li>
      </ul>
      <h2>5. Outreach on your behalf</h2>
      <p>Emails we send for you say that they are sent on your behalf. We honour opt-outs and bounces and may stop contacting any address. We may refuse or cancel an order that looks abusive.</p>
      <h2>6. No guarantee of rankings</h2>
      <p>Links can help visibility but we do not promise any ranking, traffic, or revenue. Metrics shown come from third-party data and are estimates.</p>
      <h2>7. Our liability</h2>
      <p>To the extent the law allows, our total liability for any claim is limited to the fees you paid us for the order concerned. We are not liable for indirect or consequential loss.</p>
      <h2>8. Suspension and changes</h2>
      <p>We may suspend accounts that break these terms. We may update these terms; continued use after a change means you accept it. Governing law and courts: [jurisdiction].</p>
      <h2>9. Contact</h2>
      <p>[support email]</p>
    </LegalPage>
  );
}
