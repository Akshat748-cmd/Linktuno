import { LegalPage } from '../../components/LegalPage';
import { SITE_DOMAIN, SUPPORT_EMAIL } from '../../lib/site';

export const metadata = { title: 'Privacy policy · Linktuno' };

export default function Privacy() {
  return (
    <LegalPage title="Privacy policy" updated="17 December 2026" draft={false}>
      <p>
        This policy explains how Appic Softwares, Jaipur, Rajasthan, India (&quot;Linktuno&quot;, &quot;we&quot;) handles personal data when you use {SITE_DOMAIN}, and when we email a site
        owner on a customer&apos;s behalf. For the personal data of customers and site owners that we decide how to use, we are the controller (&quot;data fiduciary&quot; under
        India&apos;s Digital Personal Data Protection Act, 2023).
      </p>

      <h2>1. What we collect</h2>
      <h3>Customers</h3>
      <ul>
        <li><strong>Account:</strong> email address and a password hash. We never store your password itself. If you sign in with Google, we receive your email and basic profile from Google.</li>
        <li><strong>Sender details:</strong> your name and postal address, which anti-spam law requires us to show in emails sent for you.</li>
        <li><strong>Your sites and orders:</strong> the domains and pages you submit, public information we read from them, your chosen targets, budgets, anchor texts, briefs, drafts and replies.</li>
        <li><strong>Payments:</strong> wallet balance, a ledger of top-ups, holds, releases and refunds, and payment references. Card, UPI and bank details are entered with our payment provider; we do not receive or store them.</li>
      </ul>
      <h3>Site owners (publishers)</h3>
      <ul>
        <li><strong>Business contact details:</strong> an email address found on the site&apos;s own public contact pages, or supplied by a data provider, plus the site&apos;s public information. It is stored encrypted, and matched using a one-way hash.</li>
        <li><strong>Your replies and quotes:</strong> what you send us by email or through the reply page, including your rate and conditions.</li>
        <li><strong>Payout details:</strong> if you ask to be paid, your bank account or PayPal details and name. These are stored encrypted and read only by authorised staff to make the transfer.</li>
      </ul>
      <h3>Everyone</h3>
      <ul>
        <li><strong>Technical data:</strong> a hashed IP address (for rate limiting and abuse prevention), request and error logs, browser type.</li>
        <li><strong>Browser storage:</strong> see section 6.</li>
        <li><strong>Communications:</strong> messages you send to support.</li>
      </ul>

      <h2>2. Why we use it, and our basis</h2>
      <ul>
        <li><strong>To provide the service you asked for</strong> (contract, or your consent): run analyses, contact site owners for you, show replies, hold and release payments, pay site owners.</li>
        <li><strong>To keep the service safe</strong> (legitimate interests, legal duty): prevent fraud, spam and abuse, enforce limits, secure accounts, keep records.</li>
        <li><strong>To contact site owners</strong> (legitimate business interests): we email business contacts about a specific, relevant request from a customer, always with an opt-out.</li>
        <li><strong>To meet legal duties:</strong> tax, accounting and lawful requests.</li>
        <li><strong>To communicate</strong> about your account, orders, security and changes to our terms.</li>
      </ul>
      <p>We do not sell personal data, and we do not use it for advertising profiles.</p>

      <h2>3. Who receives it</h2>
      <p>We share data only as needed, with providers that process it for us under contract:</p>
      <ul>
        <li>hosting, database and infrastructure providers;</li>
        <li>an email delivery provider, which handles the messages we send and the bounces and complaints that come back;</li>
        <li>a payment provider, which processes wallet top-ups;</li>
        <li>search-data, website-metric and contact-lookup providers, which receive domains and public site addresses (not your account details);</li>
        <li>an AI provider used to classify sites and suggest topics, which receives public site content and domains, not your account details;</li>
        <li>error monitoring, which receives technical error details and not request bodies, cookies or headers.</li>
      </ul>
      <p>
        When you place an order, the site owner you choose sees your domain, the page you want linked, your sender name, and the anchor text and brief you set. Customers never see a site
        owner&apos;s full email address in our interface. We may also disclose data if the law requires it or to protect rights, safety and the service, or in a business transfer, with the
        same protections. A list of providers is available on request.
      </p>

      <h2>4. International transfers</h2>
      <p>
        Our providers may process data in countries other than yours, including India, the United States and the European Union. Where required, we use contracts and safeguards that give
        comparable protection.
      </p>

      <h2>5. How long we keep it</h2>
      <ul>
        <li>Anonymous analyses that nobody claims are deleted after 7 days.</li>
        <li>Account, order, wallet and payment records are kept while your account exists, and afterwards for as long as tax, accounting and dispute-handling law requires.</li>
        <li>A site owner&apos;s opt-out is kept indefinitely, as a suppression entry, so we never contact them again.</li>
        <li>Payout details are kept while you may be owed money and as accounting law requires, then deleted.</li>
        <li>Technical logs are kept for a limited period for security and debugging.</li>
      </ul>

      <h2>6. Cookies and browser storage</h2>
      <p>
        We use only what the service needs: a secure session cookie that keeps you signed in; a token in your browser&apos;s local storage that lets you claim an analysis you started before
        signing up; and short-lived session storage for unsent drafts. We do not use advertising or cross-site tracking cookies. If we add analytics, we will update this page and ask for
        consent where the law requires it.
      </p>

      <h2>7. Security</h2>
      <p>
        We protect data with encryption in transit, encryption of contact emails and payout details at rest, hashed passwords, access limited to people who need it, rate limiting and
        monitoring. No system is perfectly secure. If a breach affects you, we will notify you and the authorities as the law requires.
      </p>

      <h2>8. Your rights</h2>
      <p>
        Depending on where you live, you may ask to access your data, correct it, delete it, receive a copy, withdraw consent, object to or restrict processing, and complain to a
        regulator. You can also nominate someone to exercise these rights for you. Write to {SUPPORT_EMAIL}. We may need to verify your identity, and we respond within 30 days.
        To stop all our emails as a site owner, use the opt-out link in any of them.
      </p>
      <p>
        For India: Grievance Officer: Legal &amp; Compliance Desk, Appic Softwares, Jaipur, Rajasthan, India ({SUPPORT_EMAIL}). If you are not satisfied, you may approach the Data Protection Board of India. For the EU or UK: you may complain to your
        local data protection authority.
      </p>

      <h2>9. Children</h2>
      <p>The service is for businesses and is not directed to people under 18. We do not knowingly collect their data. If you believe we have, contact us and we will delete it.</p>

      <h2>10. Changes</h2>
      <p>We may update this policy. We will change the date above and, for material changes, tell you by email or in the product.</p>

      <h2>11. Contact</h2>
      <p>Appic Softwares, Jaipur, Rajasthan, India. Privacy: {SUPPORT_EMAIL}. General support: {SUPPORT_EMAIL}.</p>
    </LegalPage>
  );
}
