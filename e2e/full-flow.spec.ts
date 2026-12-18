import { expect, request, test, type Page } from '@playwright/test';

const MAIL = 'http://127.0.0.1:8025/api/v1';
type Msg = { ID: string; To: { Address: string }[]; Subject: string };

// Mailpit's HTTP API is the test inbox (Playwright's request client, not app code).
async function get<T>(path: string): Promise<T> {
  const ctx = await request.newContext();
  try {
    return (await (await ctx.get(`${MAIL}${path}`)).json()) as T;
  } finally {
    await ctx.dispose();
  }
}
const mails = async () => (await get<{ messages: Msg[] }>('/messages?limit=200')).messages;
const text = (id: string) => get<{ Text: string }>(`/message/${id}`);

test.beforeAll(async () => {
  const ctx = await request.newContext();
  await ctx.delete(`${MAIL}/messages`);
  await ctx.dispose();
});

async function signUp(page: Page, email: string) {
  await page.getByRole('button', { name: 'Sign up' }).first().click();
  await page.getByPlaceholder('you@company.com').fill(email);
  await page.getByPlaceholder('Password (min 8 characters)').fill('correct-horse-battery');
  await page.getByRole('dialog').locator('button[type=submit]').click();
}

async function verifyEmailViaMailpit(page: Page, email: string) {
  let link = '';
  await expect
    .poll(async () => {
      const m = (await mails()).find((x) => x.To.some((t) => t.Address === email) && /confirm/i.test(x.Subject));
      if (m) link = ((await text(m.ID)).Text.match(/https?:\/\/\S+/) ?? [''])[0];
      return link;
    })
    .not.toBe('');
  const p = await page.context().newPage();
  await p.goto(link);
  await p.close();
}

test('managed marketplace: request quotes → quote → approve (hold) → publish → verify → release', async ({ page, browser }) => {
  const email = `owner${Date.now()}@example.com`;
  const site = `acme-${Date.now()}.com`;

  // 1. Analyse anonymously, then sign up (claims the analysis)
  await page.goto('/');
  await page.getByPlaceholder('yourwebsite.com').fill(site);
  await page.getByRole('button', { name: 'Analyse my site' }).click();
  await expect(page.getByText(/sites in your niche/i)).toBeVisible({ timeout: 40_000 });
  await signUp(page, email);

  // 2. Choose sites; set a budget on the first; turn the exchange offer on and off (popup guards it)
  await page.getByRole('link', { name: /choose|select|reach out|continue/i }).first().click();
  await expect(page.getByRole('heading', { name: /choose sites/i })).toBeVisible();
  await expect(page.getByText(/finding contacts for/)).toHaveCount(0, { timeout: 30_000 });
  await page.getByLabel('Select all on this page').check();
  const picked = await page.locator('article.target.picked').count();
  expect(picked).toBeGreaterThan(0);
  await page.locator('.price input').first().fill('2000');

  await page.getByLabel(/Open to link exchange/).click();
  await expect(page.getByRole('dialog')).toContainText('link exchange');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel(/Open to link exchange/)).not.toBeChecked();
  await page.getByRole('button', { name: 'Next', exact: true }).click();

  // 3. Review: readiness checks (verified email, sender details), industries shown, then request quotes
  await expect(page.getByRole('heading', { name: 'Review your requests' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Before you can send' })).toBeVisible();
  await verifyEmailViaMailpit(page, email);
  await page.reload();
  await page.getByPlaceholder('Your name').fill('Asha Rao');
  await page.getByPlaceholder(/Postal address/).fill('12 MG Road, Bengaluru 560001');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Before you can send' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Industries these sites work in/ })).toBeVisible();
  await page.getByRole('button', { name: 'Request quotes' }).click();

  // 4. Orders: one per site; plain-text human Email #1 sent with sender's real name and zero portal links
  await expect(page).toHaveURL(/\/orders$/);
  await expect(page.locator('a.o-row')).toHaveCount(picked);
  await expect.poll(async () => (await mails()).filter((m) => /contributing to/i.test(m.Subject)).length, { timeout: 30_000 }).toBe(picked);
  const enquiry = (await mails()).find((m) => /contributing to/i.test(m.Subject))!;
  const body = (await text(enquiry.ID)).Text;
  expect(body).toContain(site);
  expect(body).toContain('Asha Rao');
  expect(body).toMatch(/opt out/i);
  expect(body).not.toMatch(/\/p\//);

  // 5. Operator (separate browser) enters the publisher's quote for the first order
  const opsCtx = await browser.newContext();
  const ops = await opsCtx.newPage();
  await ops.goto('/');
  await signUp(ops, 'ops@e2e.test');
  await verifyEmailViaMailpit(ops, 'ops@e2e.test');
  await ops.goto('/operator');
  await expect(ops.getByRole('heading', { name: /Operator queue/ })).toBeVisible();
  await ops.getByRole('button', { name: 'contacted', exact: true }).click();
  await ops.locator('button.o-row').first().click();
  await ops.getByLabel(/Publisher price/).fill('1000');
  await ops.getByRole('button', { name: 'Send quote to customer' }).click();
  await expect(ops.getByRole('status')).toContainText('Quote ready');

  // 6. Customer sees the quote, adds demo funds, approves: money is held
  await page.reload();
  await page.getByRole('button', { name: 'Add demo funds' }).click();
  await page.locator('a.o-row', { hasText: /Quote ready/ }).first().click();
  await expect(page.getByText('Linktuno fee')).toBeVisible();
  await expect(page.getByText('You pay')).toBeVisible();
  await page.getByRole('button', { name: /Approve and hold/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Hold/ }).click();
  await expect(page.getByText('Money held, awaiting publication').first()).toBeVisible();
  const orderUrl = page.url();

  // 7. Operator publishes, then verifies: our own link check passes, payment is released
  const target = `https://${site}`;
  await ops.getByRole('button', { name: 'held', exact: true }).click();
  await ops.locator('button.o-row').first().click();
  await ops.getByLabel(/URL of the published page/).fill(`https://publisher.example/e2e-post?link=${encodeURIComponent(target)}`);
  await ops.getByRole('button', { name: 'Mark published' }).click();
  await ops.getByRole('button', { name: 'published', exact: true }).click();
  await ops.locator('button.o-row').first().click();
  await ops.getByRole('button', { name: 'Check link and release payment' }).click();
  await expect(ops.getByRole('status')).toContainText('Complete');

  // 8. Customer: order complete, wallet no longer holds anything
  await page.goto(orderUrl);
  await expect(page.getByText('Complete').first()).toBeVisible();
  await page.goto('/orders');
  await expect(page.getByText('Held for active orders').locator('xpath=following-sibling::dd[1]')).toContainText('0.00');

  // 9. Publisher payouts (manual): approved publisher adds bank details from their escrow-funded link; operator then records the payout
  await expect.poll(async () => (await mails()).filter((x) => /Escrow funded/i.test(x.Subject)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const links: string[] = [];
  for (const m of (await mails()).filter((x) => /Escrow funded/i.test(x.Subject))) {
    const l = (await text(m.ID)).Text.match(/https?:\/\/\S+\/p\/\S+/);
    if (l) links.push(l[0]);
  }
  expect(links.length).toBeGreaterThan(0);
  for (const l of links) {
    const pub = await browser.newPage();
    await pub.goto(l);
    await pub.getByRole('button', { name: /Bank transfer/i }).click();
    await pub.getByLabel('Account holder name').fill('E2E Publisher');
    await pub.getByLabel('Bank name').fill('Test Bank');
    await pub.getByLabel('Account number').fill('123456789012');
    await pub.getByLabel(/IFSC/).fill('TEST0001234');
    await pub.getByLabel('Country').fill('India');
    await pub.getByRole('button', { name: 'Save payout details' }).click();
    await expect(pub.getByText(/Payout details/).first()).toBeVisible();
    await pub.close();
  }
  await ops.goto('/operator');
  const payRow = ops.locator('.o-row', { hasText: /E2E Publisher|Test Bank/ }).first();
  await expect(payRow).toBeVisible();
  await payRow.getByPlaceholder(/transaction reference/i).fill('UTR-E2E-0001');
  await payRow.getByRole('button', { name: 'Mark paid' }).click();
  await expect(ops.getByRole('status').last()).toContainText('Recorded payout');
  await opsCtx.close();
});
