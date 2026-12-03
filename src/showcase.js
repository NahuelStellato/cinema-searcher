// Showcase (incluye el IMAX Theatre de Norcenter).
// Horarios: API pública JSON que usa la propia web (api.voyalcine.net).
// Butacas: hace falta sesión iniciada; se lee el paso «Selección de Asiento»
// eligiendo 1 entrada General y se abandona el flujo sin seguir.
import { withPage } from './browser.js';
import { showcaseLoginOnPage, state } from './auth.js';

const API = 'https://api.voyalcine.net';
const WEB = 'https://entradas.todoshowcase.com/showcase';
export const IMAX_CINEMA_ID = 18;

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Showcase respondió ${res.status} en ${url}`);
  return res.json();
}

let filmsCache = { at: 0, data: [] };
export async function listFilms() {
  if (Date.now() - filmsCache.at < 30 * 60_000) return filmsCache.data;
  const data = (await getJson(`${API}/films`)).filter((f) => f.dB_Active !== false);
  filmsCache = { at: Date.now(), data: data.map((f) => ({ id: f.id, name: f.name })) };
  return filmsCache.data;
}

/** Películas con al menos una función en el IMAX (consulta todas en paralelo, con caché). */
let imaxCache = { at: 0, data: [] };
export async function listImaxFilms(imaxHouse = 3250) {
  if (Date.now() - imaxCache.at < 10 * 60_000) return imaxCache.data;
  const films = await listFilms();
  const out = [];
  const queue = [...films];
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const tree = await getJson(`${API}/films/${f.id}/tree/${imaxHouse}`).catch(() => null);
      const has = Object.values(tree?.days || {}).some((cinemas) => cinemas.some((c) => c.id === IMAX_CINEMA_ID));
      if (has) out.push(f);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  imaxCache = { at: Date.now(), data: out.sort((a, b) => a.name.localeCompare(b.name, 'es')) };
  return imaxCache.data;
}

function addDays(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/** Devuelve las funciones de una película en los complejos (house ids) pedidos. */
export async function getShowtimes(filmId, houses, { imaxOnly = false, excludeImax = false } = {}) {
  const out = new Map();
  for (const house of houses) {
    const tree = await getJson(`${API}/films/${filmId}/tree/${house}`);
    for (const [day, cinemas] of Object.entries(tree.days || {})) {
      for (const cinema of cinemas) {
        const isImax = cinema.id === IMAX_CINEMA_ID;
        if (imaxOnly && !isImax) continue;
        if (excludeImax && isImax) continue;
        for (const format of cinema.formats) {
          for (const perf of format.performances) {
            // «N 00:30» = trasnoche: la función es en la madrugada del día siguiente.
            const lateNight = perf.showTime.startsWith('N ');
            const time = lateNight ? perf.showTime.slice(2) : perf.showTime;
            const realDate = lateNight ? addDays(day, 1) : day;
            out.set(`sc-${perf.performanceId}`, {
              id: `sc-${perf.performanceId}`,
              chain: 'Showcase',
              cinema: cinema.name,
              isImax,
              format: format.formatDescription,
              start: `${realDate}T${time}:00`,
              lateNight,
              movie: tree.name,
              buyUrl: `${WEB}/pelicula?filmid=${filmId}&house_id=${house}`,
              seatRef: { filmId, perfId: perf.performanceId, cinemaId: cinema.id, date: day, showId: format.showId },
            });
          }
        }
      }
    }
  }
  return [...out.values()];
}

const seatCache = new Map();

/** Lee el mapa de butacas de una función. Requiere sesión de Showcase. */
export function getSeatMap(ref, cacheMinutes = 3) {
  const key = ref.perfId;
  const hit = seatCache.get(key);
  if (hit && Date.now() - hit.at < cacheMinutes * 60_000) return Promise.resolve(hit.map);

  return withPage(async (page) => {
    const url = `${WEB}/pelicula.aspx?filmid=${ref.filmId}&perf=${ref.perfId}&cinema=${ref.cinemaId}&date=${ref.date}&show=${ref.showId}`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (page.url().includes('ingresar.aspx')) {
      // Sesión vencida: reingresar con las credenciales guardadas y reintentar una vez.
      await showcaseLoginOnPage(page);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (page.url().includes('ingresar.aspx')) throw new Error('Showcase volvió a pedir ingreso después de iniciar sesión');
    }
    state.showcase = 'ok';
    if (!page.url().includes('entradas.aspx')) throw new Error(`Showcase no abrió la selección de precio (${page.url()})`);

    // Elegir 1 entrada «General» (o la primera tarifa si no existe).
    const selectId = await page.evaluate(() => {
      let first = null;
      for (const row of document.querySelectorAll('[id*="gridPrices"] tr')) {
        const sel = row.querySelector('select');
        if (!sel) continue;
        first ??= sel.id;
        if (/general/i.test(row.textContent)) return sel.id;
      }
      return first;
    });
    if (!selectId) throw new Error('Showcase no mostró tarifas para esta función (¿agotada?)');
    await page.selectOption(`#${selectId}`, '1');
    await Promise.all([
      page.waitForURL(/butacas\.aspx/, { timeout: 30_000 }),
      page.getByRole('button', { name: /continuar/i }).first().click(),
    ]);

    const map = await page.evaluate(() => {
      const table = [...document.querySelectorAll('main table')]
        .sort((a, b) => b.querySelectorAll('input').length - a.querySelectorAll('input').length)[0];
      if (!table) return null;
      const state = (src) => (/AvSeat/i.test(src) && !/NotAv/i.test(src) ? 'free'
        : /Sold/i.test(src) ? 'sold'
        : /Hand/i.test(src) ? 'wheelchair'
        : /Sel/i.test(src) ? 'free'
        : 'blocked');
      const rows = [];
      for (const tr of table.rows) {
        const seats = [];
        [...tr.cells].forEach((td, x) => {
          const input = td.querySelector('input');
          if (input) seats.push({ x, label: input.title, state: state(input.getAttribute('src') || '') });
        });
        if (seats.length) rows.push({ letter: (seats[0].label.split('-')[0] || '').trim(), seats });
      }
      return { rows };
    });

    // Abandonar el flujo de compra sin avanzar.
    await page.goto(`${WEB}/boleteria.aspx`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    if (!map || !map.rows.length) throw new Error('No se pudo leer el mapa de butacas');
    seatCache.set(key, { at: Date.now(), map });
    return map;
  });
}
