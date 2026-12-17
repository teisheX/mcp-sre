import { test, expect } from '@playwright/test';
async function login(page: import('@playwright/test').Page, username = 'fixture-admin') {
  await page.goto('/login');
  await page.getByLabel('E-mail ou usuário').fill(username);
  await page.getByLabel('Senha', { exact: true }).fill('synthetic-password-fixture');
  await page.getByRole('button', { name: 'Entrar no workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Visão geral', exact: true })).toBeVisible();
}
test('login, real isolated Rust responses and responsive layout', async ({ page }, info) => {
  await login(page);
  await expect(page.getByText('MODO DE TESTE · DADOS SINTÉTICOS')).toBeVisible();
  await expect(page.locator('.metric-card').first()).toContainText('0.0%');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true });
  const theme = await page.locator('html').getAttribute('data-theme');
  await page
    .getByRole('button', { name: theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro' })
    .click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'dark' ? 'light' : 'dark');
  await page.goto('/services');
  await expect(page.getByRole('heading', { name: 'Nenhum serviço para este filtro' })).toBeVisible();
  const navigation = await page.goto('/prometheus');
  expect(navigation?.status()).toBe(200);
  expect(navigation?.headers()['content-type']).toContain('text/html');
  await expect(page.getByRole('heading', { name: 'Nenhum target configurado' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Nenhum target configurado' })).toBeVisible();
  const exporter = await page.request.get('/prometheus/metrics');
  expect(exporter.status()).toBe(200);
  expect(exporter.headers()['content-type']).toContain('text/plain');
  await page.getByLabel('Expressão').fill('up');
  await page.getByRole('button', { name: 'Executar consulta' }).click();
  await expect(page.locator('.json-output').first()).toContainText('vector');
  await page.goto('/assistant');
  await page.getByLabel('Mensagem para o assistente').fill('Contexto sintético');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(page.getByText('Resposta sintética de teste isolado.')).toBeVisible();
});
test('approval confirmation and no duplicate simulated effect', async ({ page }) => {
  await login(page);
  await page.goto('/incidents');
  await page.getByRole('button', { name: /Incidente sintético de teste/ }).click();
  if (await page.getByRole('button', { name: 'Revisar e aprovar' }).count()) {
    await page.getByRole('button', { name: 'Revisar e aprovar' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirmar simulação' })).toBeDisabled();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Confirmar simulação' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
  }
  await expect(page.locator('.incident-list')).toContainText('Simulação');
  await page.goto('/actions');
  await expect(
    page.getByText('Nenhuma ação desta interface iniciará comandos reais.', { exact: false }),
  ).toBeVisible();
  await expect(page.locator('.execution-list details')).toHaveCount(1);
});
test('viewer read-only and session expiry', async ({ page }) => {
  await login(page, 'fixture-viewer');
  await page.goto('/assistant');
  await expect(page.getByText('Seu perfil é somente leitura.', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Mensagem para o assistente')).toHaveCount(0);
  await page.goto('/actions');
  await expect(page.getByRole('button', { name: 'Revisar ação' })).toHaveCount(0);
  await page.route('**/api/snapshot', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Token expirado.' }),
    }),
  );
  await page.getByRole('button', { name: 'Atualizar dados', exact: true }).click();
  await expect(page).toHaveURL(/login/);
  await expect(page.getByText('Sua sessão expirou. Entre novamente.')).toBeVisible();
});
test('API failure is visible without fabricated data', async ({ page }) => {
  await login(page);
  await page.route('**/api/snapshot', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'API sintética indisponível' }),
    }),
  );
  await page.getByRole('button', { name: 'Atualizar dados', exact: true }).click();
  const globalError = page.getByRole('alert', { name: 'Estado da API principal' });
  await expect(globalError).toContainText('API sintética indisponível');
  await expect(page.getByRole('status').filter({ hasText: 'Snapshot desatualizado.' })).toBeVisible();
  let intercepted = 0;
  await page.route('**/api/prometheus/snapshot', async (route) => {
    intercepted++;
    await route.abort('connectionrefused');
  });
  const [failedRequest] = await Promise.all([
    page.waitForEvent('requestfailed', {
      predicate: (request) => new URL(request.url()).pathname === '/api/prometheus/snapshot',
    }),
    page.goto('/prometheus'),
  ]);
  expect(intercepted).toBeGreaterThan(0);
  expect(failedRequest.failure()?.errorText).toBe('net::ERR_CONNECTION_REFUSED');
  await expect(page).toHaveURL(/\/prometheus$/);
  const prometheus = page.getByRole('region', { name: 'Prometheus', exact: true });
  await expect(prometheus.getByRole('heading', { name: 'Prometheus', exact: true })).toBeVisible();
  await expect(prometheus.getByRole('alert')).toContainText('Não foi possível conectar à API.');
  // The global endpoint is still mocked as unavailable, independently of Prometheus.
  await expect(globalError).toContainText('API sintética indisponível');
  await expect(prometheus.getByRole('heading', { name: 'Nenhum target configurado' })).toHaveCount(0);
  await expect(prometheus.getByRole('table')).toHaveCount(0);
});
