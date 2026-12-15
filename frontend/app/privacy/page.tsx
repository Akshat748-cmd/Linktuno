import { LegalPage } from '../../components/LegalPage';

export const metadata = { title: 'Privacy policy · Linktuno' };

export default function Privacy() {
  return (
    <LegalPage title="Privacy policy" updated="[date]">
      <h2>What we collect</h2>
      <ul>
        <li><strong>Account:</strong> email address and a password hash (we never store your password).</li>
        <li><strong>Your sites:</strong> the domains and pages you submit, and public information we read from them.</li>
        <li><strong>Orders and payments:</strong> orders, amounts, and a wallet ledger. Card or bank details are handled by our payment provider; we do not store them.</li>
        <li><strong>Publishers&apos; contact details:</strong> business contact emails we find on a site&apos;s own public pages, or receive from a data provider. Stored encrypted; matching is done on a one-way hash.</li>
        <li><strong>Technical:</strong> a hashed IP address for rate limiting and abuse prevention, and error logs.</li>
      </ul>
      <h2>Why we use it</h2>
      <p>To run the service: analysing sites, contacting publishers for you, holding and releasing payments, preventing abuse and fraud, and meeting legal duties. We do not sell personal data.</p>
      <h2>Who receives it</h2>
      <p>Service providers acting for us: hosting, database, email delivery, payment processing, search-data and AI providers (which receive site content and domains, not your account details), and error monitoring (which receives error details without request bodies).</p>
      <h2>Publishers contacted by us</h2>
      <p>People we email can opt out with one click. Their address is then suppressed for every customer. Bounced or complaining addresses are suppressed too.</p>
      <h2>Retention</h2>
      <p>Anonymous analyses that are never claimed are deleted after 7 days. Account and order records are kept while your account exists and as long as accounting law requires. You can ask us to delete your account.</p>
      <h2>Your rights</h2>
      <p>You may ask to access, correct, export or delete your data, or object to processing, by writing to [privacy contact email]. [Add region-specific wording: DPDP Act / GDPR as applicable.]</p>
    </LegalPage>
  );
}
