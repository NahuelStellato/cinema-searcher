import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// config.default.json viene con el proyecto; config.json guarda tus
// preferencias locales (no se sube al repositorio) y pisa a los valores por defecto.
const DEFAULT_PATH = path.join(ROOT, 'config.default.json');
const CONFIG_PATH = path.join(ROOT, 'config.json');

export function loadConfig() {
  const defaults = JSON.parse(fs.readFileSync(DEFAULT_PATH, 'utf8'));
  if (!fs.existsSync(CONFIG_PATH)) return defaults;
  return { ...defaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
}

// Solo se guardan las preferencias editables desde la interfaz.
const EDITABLE = ['preferredCinemas', 'partySize', 'preferredHours', 'horizonDays', 'sources', 'scanSeatsFor', 'cinemarkAnchor', 'autoScanSeats'];

export function saveConfig(patch) {
  const current = loadConfig();
  for (const key of EDITABLE) {
    if (patch[key] !== undefined) current[key] = patch[key];
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(current, null, 2) + '\n');
  return current;
}
