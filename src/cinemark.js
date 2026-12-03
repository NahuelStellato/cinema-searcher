// Cinemark Argentina (no tiene IMAX; sí XD, Infinity Vision, D-BOX, etc.).
// Se abre la página pública de la película como lo haría una persona y se
// leen las respuestas que la propia página recibe: horarios con butacas
// libres y capacidad de cada función (sin mapa de butacas: ese paso pide login).
import { withPage } from './browser.js';
import { cinemarkLoginOnPage, state as loginState } from './auth.js';

const WEB = 'https://www.cinemark.com.ar';
const isApi = (res, path) => res.url().includes(`bff.cinemark.com.ar/api/cinema/${path}`) && res.status() === 200;

let moviesCache = { at: 0, data: [] };
let theaters = new Map();

async function dismissCookies(page) {
  await page.getByRole('button', { name: 'Acepto' }).click({ timeout: 4000 }).catch(() => {});
}

export function listMovies() {
  if (Date.now() - moviesCache.at < 60 * 60_000) return Promise.resolve(moviesCache.data);
  return withPage(async (page) => {
    const moviesP = page.waitForResponse((r) => isApi(r, 'movies') && !r.url().includes('?'), { timeout: 45_000 });
    const theatersP = page.waitForResponse((r) => isApi(r, 'theaters'), { timeout: 45_000 }).catch(() => null);
    await page.goto(WEB, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const movies = (await (await moviesP).json()).data || [];
    const th = await theatersP;
    if (th) for (const t of (await th.json()).data || []) theaters.set(String(t.id), t.name);
    moviesCache = {
      at: Date.now(),
      data: movies.map((m) => ({ slug: m.slug, corporateId: m.corporateId, name: m.title })),
    };
    return moviesCache.data;
  });
}

export function getShowtimes(movie, anchor = 'Palermo') {
  return withPage(async (page) => {
    const showtimesP = page.waitForResponse((r) => isApi(r, 'showtimes'), { timeout: 60_000 });
    const theatersP = page.waitForResponse((r) => isApi(r, 'theaters'), { timeout: 30_000 }).catch(() => null);
    await page.goto(`${WEB}/pelicula/${movie.slug}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await dismissCookies(page);

    // Si todavía no hay cine principal elegido, la web abre el selector.
    const picker = page.getByText('Elegí tu cine principal');
    const first = await Promise.race([
      showtimesP.then(() => 'showtimes'),
      picker.waitFor({ timeout: 20_000 }).then(() => 'picker'),
    ]).catch(() => 'none');
    if (first === 'picker') {
      await page.getByText(anchor, { exact: true }).last().click();
      await page.getByRole('button', { name: /seleccionar/i }).click();
    }

    const th = await theatersP;
    if (th) for (const t of (await th.json()).data || []) theaters.set(String(t.id), t.name);
    const data = (await (await showtimesP).json()).data || [];

    const out = new Map();
    for (const s of data) {
      // Hay sesiones repetidas (misma función listada en dos formatos, p. ej. «DBOX 2D» y «2D»).
      const id = `cm-${s.theaterId}-${s.sessionId}-${s.sessionFormat}`;
      const occ = s.occupation || {};
      out.set(id, {
        id,
        chain: 'Cinemark',
        cinema: `Cinemark ${theaters.get(String(s.theaterId)) || s.theaterId}`,
        isImax: false,
        format: `${s.sessionFormat} · ${s.language?.name?.toLowerCase() || ''}`.trim(),
        // La API marca la hora local con «Z»; se interpreta como hora de Argentina.
        start: s.sessionDateTime.replace(/\.\d+Z$|Z$/, ''),
        lateNight: !!s.isLateNightSession,
        movie: s.movieName,
        room: s.theaterRoom,
        buyUrl: `${WEB}/pelicula/${movie.slug}`,
        // A veces la API informa más libres que la capacidad: se limita a la capacidad.
        occupancy: { free: Math.min(occ.availableSeats ?? 0, occ.capacity ?? Infinity), total: occ.capacity, level: occ.status },
        // Datos para ubicar esta función en la página y leer su mapa a pedido.
        cmRef: {
          slug: movie.slug,
          theater: theaters.get(String(s.theaterId)) || String(s.theaterId),
          sessionId: String(s.sessionId),
          displayDate: s.sessionDisplayDate,
          time: s.sessionDateTime.slice(11, 16),
          formatTokens: String(s.sessionFormat).toUpperCase().split(/\s+/).filter(Boolean),
          language: s.language?.name || '',
        },
      });
    }
    return [...out.values()];
  });
}

// ---------- Mapa de butacas (a pedido) ----------
// Para ver el mapa, la web de Cinemark crea una orden con 1 entrada y le asigna
// una butaca por 5 minutos. Por eso solo se lee cuando lo pedís para una función,
// y la orden se cancela enseguida con el botón «No, vuelvo más tarde» de la web.

const MONTHS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const seatCache = new Map();

// Zonas especiales que pueden compartir sala con las butacas comunes.
const SPECIAL = /DBOX|D-BOX|COMFORT|PREMIER|4D|XD|INFINITY/i;

/**
 * Convierte el mapa de Cinemark. Una sala puede tener varias zonas (p. ej. la
 * común y la DBOX en el centro): se muestra la sala entera, pero solo cuentan
 * las butacas de la zona que vende esta función; el resto queda «excluded».
 */
function toSeatMap(data, ref = {}) {
  const STATE = { 0: 'free', 1: 'sold', 2: 'sold', 3: 'blocked', 4: 'wheelchair', 5: 'free' };
  const areas = data?.areas || [];
  const extra = (ref.formatTokens || []).filter((t) => SPECIAL.test(t)).map((t) => t.replace('-', ''));
  const isTarget = (a) => {
    if (areas.length < 2) return true;
    const desc = String(a.areaDescription || '').toUpperCase().replace('-', '');
    return extra.length ? extra.some((t) => desc.includes(t)) : !SPECIAL.test(desc);
  };
  const anyTarget = areas.some(isTarget);
  const byRow = new Map();
  for (const area of areas) {
    const target = !anyTarget || isTarget(area);
    for (const r of area.rows || []) {
      if (!r.seats?.length) continue;
      const key = Number(r.seatGridRowId);
      if (!byRow.has(key)) byRow.set(key, { gridRow: key, letter: String(r.rowPhysicalId), seats: [] });
      for (const s of r.seats) {
        byRow.get(key).seats.push({
          x: Number(s.gridSeatNumber),
          label: `${r.rowPhysicalId}-${s.seatNumber}`,
          state: target ? (STATE[s.seatStatus] ?? 'blocked') : 'excluded',
        });
      }
    }
  }
  // La fila física más cercana a la pantalla tiene el seatGridRowId más alto.
  const rows = [...byRow.values()].sort((a, b) => b.gridRow - a.gridRow);
  for (const r of rows) r.seats.sort((a, b) => a.x - b.x);
  return { rows: rows.map(({ letter, seats }) => ({ letter, seats })) };
}

/**
 * Cierra los avisos emergentes de Cinemark (p. ej. «Complejo sin aire
 * acondicionado») que tapan los botones, y devuelve su texto alternativo.
 */
async function closePopouts(page) {
  const notices = [];
  const backdrop = page.locator('[data-testid^=popout-modal][data-testid$=-backdrop]').first();
  // El aviso aparece con demora: se espera un momento antes de seguir.
  await backdrop.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
  for (let i = 0; i < 3 && (await backdrop.isVisible().catch(() => false)); i++) {
    const alt = await page.locator('[data-testid^=popout-modal] img[alt]').first().getAttribute('alt').catch(() => null);
    if (alt && !notices.includes(alt)) notices.push(alt);
    const close = page.locator('[data-testid^=popout-modal] button').first();
    if (await close.isVisible().catch(() => false)) await close.click({ timeout: 3000 }).catch(() => {});
    else await backdrop.click({ position: { x: 5, y: 5 }, timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(700);
  }
  return notices.map((n) => n.replace(/[-_]+/g, ' '));
}

async function cancelOrder(page) {
  if (!page.url().includes('/compra-entradas/')) return;
  const cancelled = page.waitForResponse((r) => r.url().includes('/api/order-cancel'), { timeout: 15_000 }).catch(() => null);
  await page.click('[data-testid="button__main-header__right-button__SnackBarHeader"]', { timeout: 10_000 }).catch(() => {});
  await page.locator('button:visible', { hasText: /no, vuelvo más tarde/i }).first().click({ timeout: 10_000 }).catch(() => {});
  if (!(await cancelled)) throw new Error('no se pudo confirmar la cancelación de la orden de prueba');
}

/**
 * Marca en la página el botón de horario que corresponde a la función.
 * La sección se lee como una secuencia: «Horarios en» → nombre del cine →
 * formatos (DBOX aparece como ícono) → «· IDIOMA» → horas «HH:MMhs».
 */
async function markShowtime(page, ref) {
  return page.evaluate((ref) => {
    const sessions = document.querySelector('[data-testid=sessions]');
    if (!sessions) return 'no se encontró la lista de horarios';
    let root = sessions;
    while (root.parentElement && !/cines más cercanos/i.test(root.innerText)) root = root.parentElement;
    const N = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const theater = N(ref.theater);
    const lang = N(ref.language);
    const want = [...ref.formatTokens].map(N).sort().join(' ');
    let cinema = '';
    let afterHorarios = false;
    let tokens = [];
    let group = { tokens: '', lang: '' };
    const found = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      let text;
      if (n.nodeType === 1) {
        const label = n.tagName === 'IMG' ? n.alt : n.tagName === 'svg' ? n.getAttribute('aria-label') : null;
        if (!label) continue;
        text = N(label);
      } else {
        if (/^(SCRIPT|STYLE)$/.test(n.parentElement.tagName)) continue;
        text = N(n.textContent);
      }
      if (!text) continue;
      if (text === 'HORARIOS EN') { afterHorarios = true; continue; }
      if (afterHorarios) { cinema = text; afterHorarios = false; tokens = []; continue; }
      const lm = text.match(/^·\s*(.+)$/);
      if (lm) { group = { tokens: tokens.filter((t) => t !== '+').sort().join(' '), lang: lm[1] }; tokens = []; continue; }
      if (/^\d{1,2}:\d{2}HS$/.test(text)) {
        if (text === `${ref.time}HS` || text === `${ref.time.replace(/^0/, '')}HS`) found.push({ el: n.parentElement, cinema, ...group });
        continue;
      }
      if (text.length <= 15 && !text.startsWith('DIRECCION')) tokens.push(text);
    }
    const c = found.filter((f) => f.cinema === theater && f.lang === lang);
    if (!c.length) return `no se encontró la función de las ${ref.time} en ${ref.theater}`;
    const exact = c.filter((f) => f.tokens === want);
    (exact[0] || c[0]).el.setAttribute('data-imax-target', '1');
    return 'ok';
  }, ref);
}

export function getSeatMap(ref, cacheMinutes = 3) {
  const hit = seatCache.get(ref.sessionId);
  if (hit && Date.now() - hit.at < cacheMinutes * 60_000) return Promise.resolve(hit.map);

  return withPage(async (page) => {
    await page.goto(`${WEB}/pelicula/${ref.slug}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await dismissCookies(page);
    if (!(await page.evaluate(async () => !!(await (await fetch('/api/auth/session')).json().catch(() => ({})))?.user))) {
      await cinemarkLoginOnPage(page);
      await page.goto(`${WEB}/pelicula/${ref.slug}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    }
    await page.locator('[data-testid=sessions]').waitFor({ timeout: 30_000 });

    // Fecha
    const [, mm, dd] = ref.displayDate.split('-');
    const chip = `${Number(dd)}/${MONTHS[Number(mm) - 1]}`;
    const chip2 = `${dd}/${MONTHS[Number(mm) - 1]}`;
    await page.locator('[data-testid=session-filters]').getByText(new RegExp(`^(${chip}|${chip2})$`)).first().click({ timeout: 15_000 });
    await page.waitForTimeout(1500);

    // Cine cercano: desplegar «Cines más cercanos» si la función no es del cine principal.
    let marked = await markShowtime(page, ref);
    if (marked !== 'ok') {
      await page.getByText(/^cines más cercanos$/i).first().click().catch(() => {});
      await page.waitForTimeout(1500);
      marked = await markShowtime(page, ref);
      if (marked !== 'ok') {
        await page.locator('[data-testid=sessions]').getByText(ref.theater, { exact: true }).first().click().catch(() => {});
        await page.waitForTimeout(1500);
        marked = await markShowtime(page, ref);
      }
    }
    if (marked !== 'ok') throw new Error(marked);

    await page.click('[data-imax-target]');
    // Registrar si la web llega a crear la orden, para cancelarla siempre.
    let orderCreated = false;
    const onRequest = (r) => { if (r.url().includes('/api/order-tickets') && r.method() === 'POST') orderCreated = true; };
    page.on('request', onRequest);
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: /comprar entradas/i }).click();
    // A veces pasa por «Mejorá tu experiencia» (ofrece otra sala/formato): se sigue sin cambiar nada.
    const reached = await page.waitForURL(/compra-entradas\/entradas/, { timeout: 12_000, waitUntil: 'commit' }).then(() => true).catch(() => false);
    if (!reached) {
      if (page.url().includes('mejoratuexperiencia')) {
        await page.locator('button:visible', { hasText: /continuar|no,? gracias|seguir|omitir/i }).last().click({ timeout: 8000 }).catch(() => {});
      }
      await page.waitForURL(/compra-entradas\/entradas/, { timeout: 20_000, waitUntil: 'commit' }).catch(() => {
        throw new Error(`la web no abrió la elección de entradas (quedó en ${new URL(page.url()).pathname})`);
      });
    }

    let map = null;
    let error = null;
    let notices = [];
    try {
      // 1 entrada: la tarifa General si existe, si no la primera de la lista.
      // La lista de tarifas carga unos segundos después de la página.
      await page.getByText(/^entrada general$/i).first().waitFor({ timeout: 20_000 }).catch(() => {});
      notices = await closePopouts(page);
      const ok = await page.evaluate(() => {
        const leafs = [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0);
        const label = leafs.find((e) => /^Entrada General$/i.test(e.textContent.trim()))
          || leafs.find((e) => /^(entrada )?general\b/i.test(e.textContent.trim()) && e.textContent.trim().length < 40);
        let row = label;
        for (let i = 0; i < 8 && row; i++) { if (row.querySelector('button')) break; row = row.parentElement; }
        const btn = row?.querySelector('button');
        if (!btn) return false;
        btn.setAttribute('data-imax-plus', '1');
        return true;
      });
      if (!ok) throw new Error('no se encontró la tarifa General');
      await page.click('[data-imax-plus]');
      await page.waitForTimeout(1200);
      const cont = page.locator('button:visible', { hasText: /continuar/i }).last();
      if (/\$\s*0(?!\d)/.test(await cont.innerText().catch(() => ''))) throw new Error('no se pudo sumar 1 entrada General');
      const orderReq = page.waitForRequest((r) => r.url().includes('/api/order-tickets') && r.method() === 'POST', { timeout: 30_000 });
      const mapResp = page.waitForResponse((r) => r.url().includes('/api/order-get-map'), { timeout: 40_000 });
      orderReq.catch(() => {}); mapResp.catch(() => {});
      await page.locator('button:visible', { hasText: /continuar/i }).last().click();

      const req = await orderReq;
      const sent = JSON.parse(req.postData() || '{}');
      if (String(sent.sessionId) !== ref.sessionId) throw new Error(`se abrió otra función (${sent.sessionId}) en lugar de ${ref.sessionId}`);
      const body = await (await mapResp).json();
      map = toSeatMap(body?.Data || body?.data, ref);
      if (notices.length) map.notices = notices;
      if (!map.rows.length) throw new Error('el mapa de butacas llegó vacío');
    } catch (e) {
      error = e;
    }
    page.off('request', onRequest);
    // Liberar la butaca: cancelar la orden si llegó a crearse; si no, solo salir del flujo.
    if (orderCreated) {
      try { await cancelOrder(page); } catch (e) { error = new Error(`${error ? error.message + '; ' : ''}${e.message} (la web la libera sola a los 5 minutos)`); }
    } else {
      await page.goto(`${WEB}/pelicula/${ref.slug}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    }
    if (error) throw error;
    seatCache.set(ref.sessionId, { at: Date.now(), map });
    loginState.cinemark = 'ok';
    return map;
  });
}
