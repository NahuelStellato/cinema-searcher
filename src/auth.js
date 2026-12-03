// Ingreso a Showcase y Cinemark: automático con las credenciales guardadas,
// o manual en una ventana visible si no hay credenciales o el automático falla.
import { getCredentials } from './credentials.js';
import { withPage, withVisiblePage } from './browser.js';

const SC = 'https://entradas.todoshowcase.com/showcase';
const CM = 'https://www.cinemark.com.ar';

export const state = { showcase: 'sin verificar', cinemark: 'sin verificar' };

// Tras un ingreso automático rechazado no se reintenta solo durante un rato:
// insistir puede hacer que el sitio bloquee la cuenta. «Probar ingreso» y
// «Guardar y probar» desde la interfaz sí lo intentan (force).
const COOLDOWN_MS = 30 * 60_000;
const lastFail = { showcase: 0, cinemark: 0 };
function checkCooldown(site, force) {
  if (force || Date.now() - lastFail[site] > COOLDOWN_MS) return;
  const min = Math.ceil((COOLDOWN_MS - (Date.now() - lastFail[site])) / 60_000);
  throw new LoginRequiredError(site, `el ingreso automático falló hace poco; se reintenta solo en ${min} min o usá «Ingresar a mano» en Cuentas`);
}

export class LoginRequiredError extends Error {
  constructor(site, detail) {
    super(`${site === 'showcase' ? 'Showcase' : 'Cinemark'} pide iniciar sesión${detail ? `: ${detail}` : ''}`);
    this.code = 'LOGIN_REQUIRED';
    this.site = site;
  }
}

// ---------- Showcase ----------

async function showcaseFillAndSubmit(page, creds) {
  await page.goto(`${SC}/ingresar.aspx`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await page.fill('#ctl00_Contenido_txtIdOrMail', creds.user);
  await page.fill('#ctl00_Contenido_txtpass', creds.pass);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {}),
    page.click('#ctl00_Contenido_btnGet'),
  ]);
  if (!page.url().includes('ingresar.aspx')) return { ok: true };
  // Sigue en la página de ingreso: buscar el mensaje de error que muestre la web.
  const msg = await page.evaluate(() => {
    const t = (document.querySelector('main') || document.body).innerText.replace(/\s+/g, ' ');
    const m = t.match(/(usuario|contraseñ|incorrect|inválid|invalid|no existe|bloquead)[^.]{0,120}/i);
    return m ? m[0] : '';
  });
  return { ok: false, message: msg || 'Showcase rechazó el ingreso' };
}

/** Ingresa a Showcase dentro de una tarea que ya tiene la página. */
export async function showcaseLoginOnPage(page, { force = false } = {}) {
  const creds = await getCredentials('showcase');
  if (!creds) { state.showcase = 'requerido'; throw new LoginRequiredError('showcase', 'no hay credenciales guardadas'); }
  checkCooldown('showcase', force);
  const r = await showcaseFillAndSubmit(page, creds);
  state.showcase = r.ok ? 'ok' : 'error';
  if (r.ok) { lastFail.showcase = 0; return; }
  lastFail.showcase = Date.now();
  throw new LoginRequiredError('showcase', r.message);
}

// ---------- Cinemark ----------

export async function cinemarkHasSession(page) {
  if (!page.url().startsWith(CM)) await page.goto(CM, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return page.evaluate(async () => {
    const s = await (await fetch('/api/auth/session')).json().catch(() => ({}));
    return !!(s && s.user);
  });
}

async function openCinemarkDrawer(page) {
  await page.goto(CM, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.getByRole('button', { name: 'Acepto' }).click({ timeout: 4000 }).catch(() => {});
  await page.locator('[data-testid=header_user_profile]').first().click({ timeout: 20_000 });
  await page.locator('input[name=email]').waitFor({ timeout: 15_000 });
}

async function waitCinemarkSession(page, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await page.evaluate(async () => {
      const s = await (await fetch('/api/auth/session')).json().catch(() => ({}));
      return !!(s && s.user);
    }).catch(() => false);
    if (ok) return true;
    await page.waitForTimeout(1500);
  }
  return false;
}

export async function cinemarkLoginOnPage(page, { force = false } = {}) {
  const creds = await getCredentials('cinemark');
  if (!creds) { state.cinemark = 'requerido'; throw new LoginRequiredError('cinemark', 'no hay credenciales guardadas'); }
  checkCooldown('cinemark', force);
  await openCinemarkDrawer(page);
  await page.fill('input[name=email]', creds.user);
  await page.fill('input[name=password]', creds.pass);
  // La respuesta del ingreso dice si Cinemark lo rechazó (401) y, a veces, por qué.
  const callback = page.waitForResponse((r) => r.url().includes('/api/auth/callback/'), { timeout: 20_000 }).catch(() => null);
  await page.locator('button[type=submit]', { hasText: /iniciar sesi/i }).first().click();
  const resp = await callback;
  if (await waitCinemarkSession(page, resp && resp.status() >= 400 ? 3000 : 20_000)) { state.cinemark = 'ok'; lastFail.cinemark = 0; return; }
  let reason = '';
  if (resp && resp.status() >= 400) {
    const body = await resp.text().catch(() => '');
    const err = body.match(/error=([^&"]+)/)?.[1];
    reason = `Cinemark rechazó el ingreso automático (código ${resp.status()}${err ? `, ${decodeURIComponent(err)}` : ''}). Puede ser su protección contra robots: probá «Ingresar a mano»`;
  }
  state.cinemark = 'error';
  lastFail.cinemark = Date.now();
  throw new LoginRequiredError('cinemark', reason || 'Cinemark no confirmó el ingreso');
}

// ---------- Acciones desde la interfaz ----------

/** Prueba el ingreso automático con las credenciales guardadas. */
export function testLogin(site) {
  return withPage(async (page) => {
    try {
      if (site === 'showcase') await showcaseLoginOnPage(page, { force: true });
      else await cinemarkLoginOnPage(page, { force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });
}

/** Abre una ventana visible para ingresar a mano (respaldo). */
export function manualLogin(site) {
  return withVisiblePage(async (page, closed) => {
    if (site === 'showcase') {
      await page.goto(`${SC}/ingresar.aspx`, { waitUntil: 'domcontentloaded' });
      const done = page.waitForURL((u) => !u.href.includes('ingresar.aspx'), { timeout: 10 * 60_000 }).then(() => 'ok');
      const r = await Promise.race([done, closed]).catch(() => 'timeout');
      state.showcase = r === 'ok' ? 'ok' : state.showcase;
      return r;
    }
    await openCinemarkDrawer(page);
    const done = waitCinemarkSession(page, 10 * 60_000).then((ok) => (ok ? 'ok' : 'timeout'));
    const r = await Promise.race([done, closed]).catch(() => 'timeout');
    state.cinemark = r === 'ok' ? 'ok' : state.cinemark;
    return r;
  });
}
