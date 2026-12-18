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
        <span className="chip"><span className="dot" />1. Pick niche blogs</span>
        <span className="chip"><span className="dot" />2. Approve publisher quote</span>
        <span className="chip"><span className="dot" />3. Pay via PayPal escrow</span>
      </div>
    </section>
  );
}
