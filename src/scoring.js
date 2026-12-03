// Puntaje 1–100 y su explicación.
// Pesos máximos: butacas 45 · cercanía de fecha 20 · horario 15 · disponibilidad 10 · cine preferido 10.
const PREMIUM = /\b(XD|INFINITY|IV)\b/i;

const DAY = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

export function whenLabel(start, now = new Date()) {
  const d = new Date(start);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - today) / 86_400_000);
  if (diff === 0) return 'hoy';
  if (diff === 1) return 'mañana';
  return `${DAY[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}

export function scoreShowtime(st, cfg, now = new Date()) {
  const start = new Date(st.start);
  const hoursAhead = (start - now) / 3_600_000;
  const parts = [];

  // 1) Butacas
  let seats = 0;
  if (st.seats?.best) {
    seats = 45 * st.seats.seatScore;
    const tag = st.seats.best.quality >= 0.85 ? 'en zona ideal' : st.seats.best.quality >= 0.6 ? 'buenas' : 'alejadas del centro';
    parts.push({ pts: seats, text: `${st.seats.best.labels.join(', ')} ${tag}` });
  } else if (st.seats) {
    parts.push({ pts: 0, text: `no quedan ${cfg.partySize} butacas juntas` });
  } else if (st.occupancy?.total) {
    // Sin mapa: estimación por ocupación, con techo de la mitad del puntaje.
    seats = 45 * 0.5 * (st.occupancy.free / st.occupancy.total);
    parts.push({ pts: seats, text: 'sin mapa de butacas (estimado por ocupación)' });
  } else {
    parts.push({ pts: 0, text: st.seatError || 'butacas sin leer' });
  }

  // 2) Cercanía de fecha
  // Decae suave: hoy ≈ 20, a 10 días ≈ 7, a 3 semanas ≈ 2 (preventas incluidas).
  const scale = (cfg.dateScaleDays || 10) * 24;
  const soon = 20 * Math.exp(-Math.max(0, hoursAhead) / scale);
  parts.push({ pts: soon, text: whenLabel(st.start, now) });

  // 3) Horario preferido
  const [h0, h1] = cfg.preferredHours;
  const hour = start.getHours() + start.getMinutes() / 60 + (st.lateNight && start.getHours() < 6 ? 24 : 0);
  const off = hour < h0 ? h0 - hour : hour > h1 ? hour - h1 : 0;
  const hourFit = Math.max(0, 1 - off * 0.25);
  const hh = st.start.slice(11, 16);
  parts.push({ pts: 15 * hourFit, text: hourFit === 1 ? `${hh} en tu franja` : `${hh} fuera de franja` });

  // 4) Disponibilidad general
  const free = st.seats?.free ?? st.occupancy?.free;
  const total = st.seats?.total ?? st.occupancy?.total;
  const avail = total ? free / total : 0;
  if (total) parts.push({ pts: 10 * avail, text: `${Math.round(avail * 100)}% libre` });

  // 5) Preferencia de cine / formato
  const preferred = cfg.preferredCinemas.some((c) => c.toLowerCase() === st.cinema.toLowerCase());
  const pref = preferred ? 10 : st.isImax ? 7 : PREMIUM.test(st.format) ? 4 : 0;
  if (pref) parts.push({ pts: pref, text: preferred ? 'cine preferido' : st.isImax ? 'IMAX' : 'formato premium' });

  const raw = parts.reduce((a, p) => a + p.pts, 0);
  const score = Math.max(1, Math.min(100, Math.round(raw)));
  const reason = parts
    .filter((p) => p.text)
    .sort((a, b) => b.pts - a.pts)
    .map((p) => `${p.text}${p.pts >= 0.5 ? ` (+${Math.round(p.pts)})` : ''}`)
    .join(' · ');
  return { score, reason, breakdown: parts.map((p) => ({ ...p, pts: Math.round(p.pts * 10) / 10 })) };
}
