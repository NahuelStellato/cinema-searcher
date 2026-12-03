// Análisis del mapa de butacas.
// Zona ideal: centro horizontal de la sala, entre 1 y 3 filas detrás de la
// fila del medio. La fila A es la más cercana a la pantalla.

const FRONT_WEIGHT = 1.3; // estar demasiado adelante castiga más que estar atrás

export function analyzeSeats(map, partySize = 2) {
  const rows = map.rows;
  const n = rows.length;
  const all = rows.flatMap((r) => r.seats);
  const xs = all.map((s) => s.x);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const cx = (xMin + xMax) / 2;
  const halfW = Math.max(1, (xMax - xMin) / 2);
  const mid = (n - 1) / 2;
  const idealLo = Math.min(n - 1, Math.round(mid) + 1);
  const idealHi = Math.min(n - 1, Math.round(mid) + 3);
  const rowSpan = Math.max(3, n * 0.45);

  const quality = (ri, x) => {
    const rowDev = ri < idealLo ? (idealLo - ri) * FRONT_WEIGHT : ri > idealHi ? ri - idealHi : 0;
    const rowPen = Math.min(1, rowDev / rowSpan);
    const colPen = Math.min(1, Math.abs(x - cx) / halfW) ** 1.4;
    return Math.max(0, 1 - (0.55 * rowPen + 0.45 * colPen));
  };

  let free = 0;
  let idealFree = 0;
  let best = null;
  const seatsOut = [];

  rows.forEach((row, ri) => {
    const runs = [];
    let run = [];
    for (const seat of row.seats) {
      const q = quality(ri, seat.x);
      seatsOut.push({ ri, x: seat.x, label: seat.label, state: seat.state, q: +q.toFixed(3) });
      if (seat.state === 'free') {
        free++;
        if (q >= 0.8) idealFree++;
        const prev = run[run.length - 1];
        if (prev && seat.x !== prev.x + 1) { runs.push(run); run = []; }
        run.push({ ...seat, q });
      } else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);

    for (const r of runs) {
      for (let i = 0; i + partySize <= r.length; i++) {
        const block = r.slice(i, i + partySize);
        const q = block.reduce((a, s) => a + s.q, 0) / partySize;
        if (!best || q > best.q) {
          const labels = block.map((s) => s.label)
            .sort((a, b) => (parseInt(a.split('-')[1], 10) || 0) - (parseInt(b.split('-')[1], 10) || 0));
          best = { q, labels, row: row.letter };
        }
      }
    }
  });

  // Las butacas de otra zona de la sala (p. ej. DBOX en una función común) no cuentan.
  const total = all.filter((s) => s.state !== 'excluded').length;
  const seatScore = best ? 0.75 * best.q + 0.25 * Math.min(1, idealFree / (partySize * 3)) : 0;

  return {
    total,
    free,
    idealFree,
    best: best ? { labels: best.labels, row: best.row, quality: +best.q.toFixed(3) } : null,
    seatScore,
    ideal: { rows: [rows[idealLo]?.letter, rows[idealHi]?.letter] },
    grid: { rows: rows.map((r) => r.letter), seats: seatsOut },
  };
}
