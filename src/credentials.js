// Credenciales de Showcase y Cinemark, cifradas con DPAPI de Windows
// (solo tu usuario de Windows en esta PC puede descifrarlas).
// Nunca se devuelven a la interfaz ni se registran en logs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

const DIR = path.join(ROOT, '.secrets');
const FILE = path.join(DIR, 'credentials.dat');
export const SITES = ['showcase', 'cinemark'];

// El texto viaja por stdin, nunca como argumento visible del proceso.
function dpapi(mode, input) {
  const script = mode === 'protect'
    ? "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($t); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))"
    : "Add-Type -AssemblyName System.Security; $t=[Console]::In.ReadToEnd().Trim(); $b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($t),$null,'CurrentUser'); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))";
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    let out = '';
    let err = '';
    ps.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('error', reject);
    ps.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`DPAPI falló: ${err.slice(0, 200)}`))));
    ps.stdin.end(input, 'utf8');
  });
}

let cache = null;

async function readAll() {
  if (cache) return cache;
  if (!fs.existsSync(FILE)) return (cache = {});
  cache = JSON.parse(await dpapi('unprotect', fs.readFileSync(FILE, 'utf8')));
  return cache;
}

async function writeAll(all) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, await dpapi('protect', JSON.stringify(all)));
  cache = all;
}

export async function getCredentials(site) {
  return (await readAll())[site] || null;
}

export async function saveCredentials(site, user, pass) {
  if (!SITES.includes(site)) throw new Error('Sitio desconocido');
  const all = { ...(await readAll()) };
  all[site] = { user: String(user).trim(), pass: String(pass) };
  await writeAll(all);
}

export async function deleteCredentials(site) {
  const all = { ...(await readAll()) };
  delete all[site];
  await writeAll(all);
}

const mask = (u) => (u.includes('@') ? u.replace(/^(.{2}).*(@.*)$/, '$1…$2') : u.replace(/^(.{2}).*(.{2})$/, '$1…$2'));

/** Resumen seguro para la interfaz: usuario enmascarado, nunca la contraseña. */
export async function summary() {
  const all = await readAll().catch(() => ({}));
  return Object.fromEntries(SITES.map((s) => [s, all[s] ? { saved: true, user: mask(all[s].user) } : { saved: false }]));
}
