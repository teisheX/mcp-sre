// Produces artifacts for visual inspection; success is not a visual approval.
import { test, expect } from '@playwright/test';
test('capture screens for manual visual review', async ({ page }, info) => {
  await page.goto('/login');
  await page.screenshot({ path: info.outputPath('login.png'), fullPage: true });
  await page.getByLabel('E-mail ou usuário').fill('fixture-admin');
  await page.getByLabel('Senha', { exact: true }).fill('synthetic-password-fixture');
  await page.getByRole('button', { name: 'Entrar no workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Visão geral', exact: true })).toBeVisible();
  const screens = [
    ['/', 'Visão geral', 'dashboard'],
    ['/services', 'Serviços', 'services'],
    ['/alerts', 'Alertas', 'alerts'],
    ['/incidents', 'Incidentes', 'incidents'],
    ['/prometheus', 'Prometheus', 'prometheus'],
    ['/assistant', 'Assistente IA', 'assistant'],
    ['/actions', 'Ações e auditoria', 'actions'],
  ];
  const selected = process.env.VISUAL_SCREENS?.split(',');
  if (selected) expect(selected.every((name) => screens.some((screen) => screen[2] === name))).toBe(true);
  for (const [path, heading, filename] of screens.filter(
    (screen) => !selected || selected.includes(screen[2]),
  )) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expect(page.getByRole('status', { name: 'Carregando dados', exact: true })).toHaveCount(0);
    for (const theme of ['light', 'dark']) {
      if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
        await page
          .getByRole('button', { name: theme === 'light' ? 'Ativar tema claro' : 'Ativar tema escuro' })
          .click();
      }
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`${filename}-${theme}.png`), fullPage: true });
    }
  }
});
