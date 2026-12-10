import { expect, request, test } from '@playwright/test';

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
async function mails(): Promise<Msg[]> {
  return (await get<{ messages: Msg[] }>('/messages?limit=200')).messages;
}
const text = (id: string) => get<{ Text: string }>(`/message/${id}`);
const headers = (id: string) => get<Record<string, string[]>>(`/message/${id}/headers`);

test.beforeAll(async () => {
  const ctx = await request.newContext();
  await ctx.delete(`${MAIL}/messages`);
  await ctx.dispose();
});

test('anonymous analysis → signup → select → compose → send → unsubscribe', async ({ page }) => {
  const email = `owner${Date.now()}@example.com`;

  // 1. Analyse (the Analysing screen has an 8 s minimum in the UI)
  await page.goto('/');
  await page.getByPlaceholder('yourwebsite.com').fill(`acme-${Date.now()}.com`);
  await page.getByRole('button', { name: 'Analyse my site' }).click();
  await expect(page).toHaveURL(/\/analyse\//);
  await expect(page.getByText(/sites in your niche/i)).toBeVisible({ timeout: 40_000 });

  // 2. Sign up → analysis is claimed
  await page.getByRole('button', { name: 'Sign up' }).first().click();
  await page.getByPlaceholder('you@company.com').fill(email);
  await page.getByPlaceholder('Password (min 8 characters)').fill('correct-horse-battery');
  await page.getByRole('dialog').locator('button[type=submit]').click();

  // 3. Screen 5: choose sites (contacts are enriched in the background)
  await page.getByRole('link', { name: /choose|select|reach out|continue/i }).first().click();
  await expect(page.getByRole('heading', { name: /choose sites/i })).toBeVisible();
  const all = page.getByLabel('Select all on this page');
  await expect(page.getByText(/finding contacts for/)).toHaveCount(0, { timeout: 30_000 });
  await all.check();
  const picked = await page.locator('article.target.picked').count();
  expect(picked).toBeGreaterThan(0);
  await page.locator('.price input').first().fill('1500');
  await page.getByRole('button', { name: 'Next', exact: true }).click();

  // 4. Compose: verify email via Mailpit, sender details, domain proof
  await expect(page.getByRole('heading', { name: 'Before you can send' })).toBeVisible();
  let link = '';
  await expect.poll(async () => {
    const m = (await mails()).find((x) => x.To.some((t) => t.Address === email) && /confirm/i.test(x.Subject));
    if (m) link = ((await text(m.ID)).Text.match(/https?:\/\/\S+/) ?? [''])[0];
    return link;
  }).not.toBe('');
  const verifyPage = await page.context().newPage();
  await verifyPage.goto(link);
  await verifyPage.close();
  await page.reload();

  await page.getByPlaceholder('Your name').fill('Asha Rao');
  await page.getByPlaceholder(/Postal address/).fill('12 MG Road, Bengaluru 560001');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Get verification code' }).click();
  await page.getByRole('button', { name: 'Check now' }).click();
  await page.getByLabel(/Default price for/).fill('1000');
  await expect(page.getByRole('button', { name: 'Review & send' })).toBeEnabled();

  // 5. Review & send
  await page.getByRole('button', { name: 'Review & send' }).click();
  await expect(page.getByRole('dialog')).toContainText('Ready to send?');
  await page.getByRole('button', { name: 'Send emails' }).click();

  // 6. Campaign status page: everything delivered
  await expect(page).toHaveURL(/\/campaigns\//);
  await expect(page.getByRole('heading', { name: /finished/i })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('campaign-summary')).toContainText(`${picked} of ${picked} sent`);
  await expect(page.locator('[data-status="failed"]')).toHaveCount(0);

  // 7. What actually reached the (Mailpit) inbox
  const outreach = (await mails()).filter((m) => /guest post|collab|contribut|post/i.test(m.Subject) && !m.To.some((t) => t.Address === email));
  expect(outreach.length).toBe(picked);
  const first = outreach[0]!;
  const h = await headers(first.ID);
  expect(h['List-Unsubscribe']?.[0]).toMatch(/\/api\/unsubscribe\//);
  expect(h['List-Unsubscribe-Post']?.[0]).toBe('List-Unsubscribe=One-Click');
  expect(h['Reply-To']?.[0]).toContain(email);
  const body = (await text(first.ID)).Text;
  expect(body).toContain('12 MG Road, Bengaluru 560001');
  const unsub = body.match(/https?:\/\/\S*\/u\/[\w-]+/)?.[0];
  expect(unsub).toBeTruthy();

  // 8. Recipient unsubscribes (human page)
  await page.goto(unsub as string);
  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByTestId('unsub-done')).toBeVisible();
});
