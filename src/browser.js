// Un único navegador Chromium con perfil persistente (la sesión de Showcase
// queda guardada en .profile/, solo en esta PC). Todas las tareas pasan por
// una cola para que nunca haya dos páginas navegando a la vez.
import { chromium } from 'playwright';
import path from 'node:path';
import { ROOT } from './config.js';

const PROFILE_DIR = path.join(ROOT, '.profile');
const LAUNCH = { locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires', viewport: { width: 1280, height: 800 } };

let context = null;
let page = null;
let queue = Promise.resolve();

// Se usa el Chrome (o Edge) instalado en Windows: el Chromium que descarga
// Playwright no está firmado y Windows puede bloquear su ventana visible.
// Ambos modos (oculto y visible) usan el mismo navegador para compartir el perfil.
const CHANNELS = ['chrome', 'msedge'];
let channel = null;

async function launch(headless) {
  const tries = channel ? [channel] : CHANNELS;
  let lastError;
  for (const ch of tries) {
    try {
      const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { ...LAUNCH, channel: ch, headless });
      channel = ch;
      return ctx;
    } catch (e) { lastError = e; }
  }
  throw lastError;
}

async function getPage() {
  if (!context) {
    context = await launch(true);
    context.on('close', () => { context = null; page = null; });
  }
  if (!page || page.isClosed()) {
    page = context.pages()[0] || (await context.newPage());
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
  }
  return page;
}

/** Ejecuta fn(page) en exclusiva. */
export function withPage(fn) {
  const run = queue.then(async () => fn(await getPage()));
  queue = run.catch(() => {});
  return run;
}

async function closeContext() {
  if (context) await context.close().catch(() => {});
  context = null;
  page = null;
}

/**
 * Cierra el navegador oculto y abre uno visible con el mismo perfil, para que
 * la persona ingrese a mano. fn(page, closed) recibe una promesa que se
 * resuelve con 'closed' si cierra la ventana. Al terminar, la ventana se cierra.
 */
export function withVisiblePage(fn) {
  const run = queue.then(async () => {
    await closeContext();
    const headed = await launch(false);
    try {
      const p = headed.pages()[0] || (await headed.newPage());
      const closed = new Promise((r) => headed.on('close', () => r('closed')));
      const result = await fn(p, closed);
      if (result === 'ok') await p.waitForTimeout(1500).catch(() => {});
      return result;
    } finally {
      await headed.close().catch(() => {});
    }
  });
  queue = run.catch(() => {});
  return run;
}

export async function shutdown() {
  await closeContext();
}
