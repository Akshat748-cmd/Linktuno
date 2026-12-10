import { UrlComposer } from '../components/UrlComposer';

export default function Home() {
  return (
    <section className="hero">
      <div className="eyebrow chip accent">Guest-post outreach, simplified</div>
      <h1>
        Find sites that will
        <br />
        <span className="grad-text">publish your post.</span>
      </h1>
      <p className="lead">
        Paste your website. We map your niche, surface relevant sites that take sponsored posts, and help you reach out with an offer.
      </p>
      <UrlComposer />
      <div className="trust">
        <span className="chip"><span className="dot" />Niche-matched targets</span>
        <span className="chip"><span className="dot" />Verified contact signals</span>
        <span className="chip"><span className="dot" />One-click unsubscribe built in</span>
      </div>
    </section>
  );
}
