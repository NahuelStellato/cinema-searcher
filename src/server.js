import express from 'express';
import path from 'node:path';
import { ROOT, loadConfig, saveConfig } from './config.js';
import * as showcase from './showcase.js';
import * as cinemark from './cinemark.js';
import { analyzeSeats } from './seats.js';
import { scoreShowtime } from './scoring.js';
import { shutdown } from './browser.js';
import { state as loginState, testLogin, manualLogin } from './auth.js';
import { saveCredentials, deleteCredentials, summary as credSummary, SITES } from './credentials.js';

const app = express();
app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Cada búsqueda nueva o ingreso manual invalida la lectura de butacas en curso.
let generation = 0;

app.get('/api/config', (_req, res) => res.json(loadConfig()));
app.post('/api/config', (req, res) => res.json(saveConfig(req.body || {})));

app.get('/api/status', async (_req, res) => {
  res.json({ login: loginState, credentials: await credSummary() });
});

// Guarda credenciales (cifradas) y prueba el ingreso en el momento.
app.post('/api/credentials/:site', async (req, res) => {
  const { site } = req.params;
  const { user, pass } = req.body || {};
  if (!SITES.includes(site) || !user || !pass) return res.status(400).json({ ok: false, message: 'Faltan usuario o contraseña' });
  try {
    await saveCredentials(site, user, pass);
    generation++;
    const result = await testLogin(site);
    res.json({ ...result, credentials: await credSummary(), login: loginState });
  } catch (e) {
    res.status(500).json({ ok: false, message: e.message });
  }
});

app.delete('/api/credentials/:site', async (req, res) => {
  await deleteCredentials(req.params.site).catch(() => {});
  res.json({ credentials: await credSummary() });
});

app.post('/api/login/:site/test', async (req, res) => {
  if (!SITES.includes(req.params.site)) return res.status(400).end();
  generation++;
  res.json({ ...(await testLogin(req.params.site)), login: loginState });
});

app.post('/api/login/:site/manual', async (req, res) => {
  if (!SITES.includes(req.params.site)) return res.status(400).end();
  generation++;
  const result = await manualLogin(req.params.site).catch((e) => `error: ${e.message}`);
  res.json({ result, login: loginState });
});

app.get('/api/movies', async (req, res) => {
  const src = String(req.query.src || 'imax');
  const names = new Map();
  if (src !== 'cinemark') {
    // En IMAX el buscador sugiere solo películas con funciones IMAX.
    const cfg = loadConfig();
    const list = cfg.sources?.showcaseOthers ? showcase.listFilms() : showcase.listImaxFilms(cfg.showcaseHouses.imax);
    try { for (const f of await list) names.set(norm(f.name), f.name); } catch {}
  }
  if (src !== 'imax') {
    try { for (const m of await cinemark.listMovies()) if (!names.has(norm(m.name))) names.set(norm(m.name), m.name); } catch {}
  }
  res.json([...names.values()].sort((a, b) => a.localeCompare(b, 'es')));
});

// Lee el mapa de butacas de una función puntual y devuelve la fila con el puntaje recalculado.
app.post('/api/seatmap', async (req, res) => {
  const { row, party } = req.body || {};
  if (!row || !(row.seatRef || row.cmRef)) return res.status(400).json({ message: 'Función inválida' });
  const cfg = loadConfig();
  if (party) cfg.partySize = Math.max(1, Math.min(10, Number(party) || cfg.partySize));
  const st = { ...row };
  try {
    const map = st.seatRef ? await showcase.getSeatMap(st.seatRef, cfg.seatCacheMinutes) : await cinemark.getSeatMap(st.cmRef, cfg.seatCacheMinutes);
    st.seats = analyzeSeats(map, cfg.partySize);
    if (map.notices?.length) st.notices = map.notices;
    delete st.seatError;
  } catch (e) {
    st.seatError = e.code === 'LOGIN_REQUIRED' ? e.message : `no se pudo leer: ${e.message.slice(0, 120)}`;
    if (e.code === 'LOGIN_REQUIRED') st.loginRequired = e.site;
  }
  Object.assign(st, scoreShowtime(st, cfg, new Date()));
  res.json(st);
});

function pickMatches(list, query) {
  const q = norm(query);
  const exact = list.filter((m) => norm(m.name) === q);
  if (exact.length) return exact;
  return list.filter((m) => norm(m.name).includes(q));
}

// Búsqueda en tiempo real (Server-Sent Events): primero llegan los horarios,
// después cada función se actualiza a medida que se lee su mapa de butacas.
// src = imax | cinemark | both
app.get('/api/search', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const myGen = ++generation;
  let closed = false;
  req.on('close', () => { closed = true; });
  const stale = () => closed || myGen !== generation;
  const send = (event, data) => { if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };

  const cfg = loadConfig();
  if (req.query.party) cfg.partySize = Math.max(1, Math.min(10, Number(req.query.party) || cfg.partySize));
  const src = ['imax', 'cinemark', 'both'].includes(req.query.src) ? req.query.src : 'imax';
  const useShowcase = src !== 'cinemark';
  const useCinemark = src !== 'imax';
  const query = String(req.query.q || '').trim();
  const now = new Date();
  // horizonDays = 0: todas las fechas que publique el cine (preventas incluidas).
  const horizonEnd = cfg.horizonDays > 0 ? new Date(now.getTime() + cfg.horizonDays * 86_400_000) : new Date(8.64e15);
  const minStart = new Date(now.getTime() + cfg.minMinutesAhead * 60_000);
  const rows = new Map();

  const publish = (st) => {
    Object.assign(st, scoreShowtime(st, cfg, now));
    rows.set(st.id, st);
    send('row', st);
  };
  const inWindow = (st) => { const d = new Date(st.start); return d >= minStart && d <= horizonEnd; };

  try {
    // Sin película: en IMAX se muestra todo lo que hay en cartel; Cinemark necesita una película.
    if (!query && src === 'cinemark') throw new Error('Escribí el nombre de una película para buscar en Cinemark');

    // --- Showcase / IMAX ---
    if (useShowcase) {
      send('status', query ? 'Buscando funciones IMAX…' : 'Cargando toda la cartelera IMAX…');
      const pool = cfg.sources?.showcaseOthers ? await showcase.listFilms() : await showcase.listImaxFilms(cfg.showcaseHouses.imax);
      const films = query ? pickMatches(pool, query) : pool;
      for (const film of films.slice(0, 12)) {
        if (stale()) break;
        for (const st of await showcase.getShowtimes(film.id, [cfg.showcaseHouses.imax], { imaxOnly: true })) if (inWindow(st)) publish(st);
        if (cfg.sources?.showcaseOthers) {
          for (const st of await showcase.getShowtimes(film.id, cfg.showcaseHouses.others, { excludeImax: true })) if (inWindow(st)) publish(st);
        }
      }
      if (!films.length) send('warning', query ? `No hay funciones IMAX de «${query}»` : 'No hay funciones IMAX publicadas');
    }

    // --- Cinemark ---
    if (useCinemark && query && !stale()) {
      send('status', 'Abriendo Cinemark…');
      try {
        const movies = pickMatches(await cinemark.listMovies(), query);
        if (useShowcase === false && movies.length > 1 && !movies.every((m) => norm(m.name) === norm(movies[0].name))) {
          send('candidates', [...new Set(movies.map((m) => m.name))]);
        }
        for (const movie of movies.slice(0, 2)) {
          for (const st of await cinemark.getShowtimes(movie, cfg.cinemarkAnchor)) if (inWindow(st)) publish(st);
        }
        if (!movies.length) send('status', 'Cinemark no tiene esa película en cartelera');
      } catch (e) {
        send('warning', `Cinemark: ${e.message}`);
      }
    }

    if (!rows.size) {
      send('status', 'No hay funciones para esa búsqueda.');
      send('done', {});
      return res.end();
    }

    // --- Mapas de butacas, de la función más próxima a la más lejana ---
    // Cinemark no se lee en lote: cada lectura crea una orden con una butaca
    // retenida. Se lee a pedido al abrir la función (POST /api/seatmap).
    const wanted = (st) => cfg.scanSeatsFor === 'all' || st.isImax || cfg.preferredCinemas.includes(st.cinema);
    // Solo las más próximas se leen solas; el resto, con «Ver asientos».
    const toScan = [...rows.values()]
      .filter((st) => st.seatRef && wanted(st))
      .sort((a, b) => a.start.localeCompare(b.start))
      .slice(0, cfg.autoScanSeats ?? 15);
    send('queued', toScan.map((st) => st.id));
    const blocked = new Set(); // sitios sin sesión: no seguir intentando en esta búsqueda
    let i = 0;
    for (const st of toScan) {
      if (stale()) break;
      i++;
      const site = st.seatRef ? 'showcase' : 'cinemark';
      if (blocked.has(site)) { st.seatError = `falta iniciar sesión en ${site === 'showcase' ? 'Showcase' : 'Cinemark'}`; publish(st); continue; }
      send('status', `Leyendo butacas ${i}/${toScan.length}: ${st.cinema} ${st.start.slice(5, 10).split('-').reverse().join('/')} ${st.start.slice(11, 16)}`);
      try {
        const map = site === 'showcase'
          ? await showcase.getSeatMap(st.seatRef, cfg.seatCacheMinutes)
          : await cinemark.getSeatMap(st.cmRef, cfg.seatCacheMinutes);
        st.seats = analyzeSeats(map, cfg.partySize);
        delete st.seatError;
      } catch (e) {
        if (e.code === 'LOGIN_REQUIRED') {
          blocked.add(site);
          send('login-required', { site, message: e.message });
          st.seatError = e.message;
        } else {
          st.seatError = `no se pudo leer: ${e.message.slice(0, 90)}`;
        }
      }
      publish(st);
      await new Promise((r) => setTimeout(r, cfg.delayBetweenSeatScansMs));
    }
    if (!stale()) send('status', `Listo · ${rows.size} funciones · actualizado ${new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`);
  } catch (e) {
    send('error', e.message);
  }
  send('done', {});
  res.end();
});

const { port } = loadConfig();
// Solo accesible desde esta PC: la API maneja credenciales.
const server = app.listen(port, '127.0.0.1', () => console.log(`Cinema Searcher en http://localhost:${port}`));
const stop = async () => { server.close(); await shutdown(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
