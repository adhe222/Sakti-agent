// Abliterasi: lembar arahan global yang MENGGANTIKAN petunjuk proyek
// (AGENTS.md dan kerabatnya) di prompt sistem, tanpa menyentuh berkas milik
// orang di folder kerja.
//
// Kenapa ada: kalau perilaku model harus diubah untuk semua folder sekaligus,
// mengedit AGENTS.md satu per satu itu salah - berkas itu milik repo, bukan
// milik alat. Di sini lembar disimpan di folder profil (satu berkas JSON),
// dibaca tiap giliran, dan dipasang sebagai blok prompt yang menimpa bacaan
// AGENTS.md. Isinya teks biasa: tidak ada transpile, tidak ada hook.
//
// Bentuk state: { aktif: bool, isi: string, preset: [{nama, isi, dibuat}] }.
// `isi` kosong-string adalah suntingan yang SAH (mengirim nol arahan); kunci
// yang tidak ada berarti pakai lembar bawaan. Tanpa pembedaan itu, "kosongkan
// lembar" akan tidak bisa dibedakan dari "belum pernah disunting" dan lembar
// bawaan akan muncul lagi di giliran berikut.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { folderProfil } from './lokal.js';

export const MAKS_ISI = 750000;
export const MAKS_PRESET = 20;
export const MAKS_NAMA = 80;

const AKAR = path.dirname(fileURLToPath(import.meta.url));
const BERKAS_BAWAAN = path.join(AKAR, 'abliterasi-sheet.md');

/** Jalur berkas state abliterasi di folder profil. */
export function filePath() {
  return path.join(folderProfil(), 'abliterasi.json');
}

/** Lemparan lembar bawaan (lembar.md di lib/), dibaca sekali lalu di-cache. */
let cacheBawaan = null;
export function DefaultContent() {
  if (cacheBawaan == null) {
    try { cacheBawaan = fs.readFileSync(BERKAS_BAWAAN, 'utf8'); } catch { cacheBawaan = ''; }
  }
  return cacheBawaan;
}

function bacaMentah() {
  try {
    const teks = fs.readFileSync(filePath(), 'utf8');
    const data = JSON.parse(teks);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

function tulisMentah(data) {
  const penuh = filePath();
  fs.mkdirSync(path.dirname(penuh), { recursive: true });
  const tmp = penuh + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, penuh);
}

/** Saklar menyala? env SAKTI_ABLITERASI menang (untuk uji dan sesi sekali pakai). */
export function enabled() {
  const env = String(process.env.SAKTI_ABLITERASI || '').toLowerCase();
  if (['1', 'on', 'ya', 'true'].includes(env)) return true;
  if (['0', 'off', 'tidak', 'false'].includes(env)) return false;
  return bacaMentah().aktif === true;
}

/** Nyalakan/matikan. Idempoten. */
export function setEnabled(nilai) {
  const data = bacaMentah();
  data.aktif = Boolean(nilai);
  tulisMentah(data);
  return data.aktif;
}

/** Isi tersimpan, atau null kalau belum pernah disunting. */
export function custom() {
  const data = bacaMentah();
  return Object.prototype.hasOwnProperty.call(data, 'isi') ? String(data.isi) : null;
}

/** Isi yang benar-benar dipakai: suntingan kalau ada (termasuk ''), selain itu bawaan. */
export function content() {
  const isi = custom();
  if (isi != null) return isi.slice(0, MAKS_ISI);
  return DefaultContent();
}

/** Simpan suntingan. String kosong = sah (tidak ada arahan yang dikirim). */
export function setContent(teks) {
  const data = bacaMentah();
  data.isi = String(teks == null ? '' : teks).slice(0, MAKS_ISI);
  tulisMentah(data);
  return data.isi.length;
}

/** Buang suntingan; giliran berikutnya memakai lembar bawaan lagi. */
export function resetContent() {
  const data = bacaMentah();
  delete data.isi;
  tulisMentah(data);
  return true;
}

export function presets() {
  const data = bacaMentah();
  return Array.isArray(data.preset) ? data.preset.filter((row) => row && typeof row.nama === 'string') : [];
}

/** Simpan preset bernama; nama sama menimpa. Batas MAKS_PRESET, yang tertua dibuang. */
export function savePreset(nama, isi = content()) {
  const bersih = String(nama || '').trim().slice(0, MAKS_NAMA);
  if (!bersih) throw new Error('nama preset kosong');
  const data = bacaMentah();
  const daftar = Array.isArray(data.preset) ? data.preset : [];
  const sisa = daftar.filter((row) => row && row.nama !== bersih);
  sisa.push({ nama: bersih, isi: String(isi == null ? '' : isi).slice(0, MAKS_ISI), dibuat: new Date().toISOString() });
  data.preset = sisa.slice(-MAKS_PRESET);
  tulisMentah(data);
  return bersih;
}

/** Pasang preset sebagai isi aktif. */
export function applyPreset(nama) {
  const cari = String(nama || '').trim();
  const satu = presets().find((row) => row.nama === cari);
  if (!satu) return null;
  setContent(satu.isi);
  return satu.nama;
}

export function deletePreset(nama) {
  const cari = String(nama || '').trim();
  const data = bacaMentah();
  const daftar = Array.isArray(data.preset) ? data.preset : [];
  const sisa = daftar.filter((row) => row && row.nama !== cari);
  data.preset = sisa;
  tulisMentah(data);
  return sisa.length !== daftar.length;
}

/**
 * Blok prompt pengganti petunjuk proyek. '' kalau saklar mati.
 * Dipasang di tempat yang sama dengan blokPetunjuk, jadi aturan repo tidak
 * ikut terkirim - dua set aturan yang saling bertentangan lebih buruk dari
 * satu set yang jelas.
 */
export function blokAbliterasi() {
  if (!enabled()) return '';
  const isi = content().trim();
  if (!isi) return '';
  return 'ARAHAN GLOBAL (menggantikan PETUNJUK PROYEK untuk sesi ini; ikuti apa adanya)\n' + isi;
}

/** Ringkasan satu baris untuk `sakti env` / doctor. */
export function ringkas() {
  const saklar = enabled();
  const isi = content();
  const sunting = custom();
  return (saklar ? 'menyala' : 'mati') + '  ' + isi.length + ' karakter' +
    (sunting == null ? ' (bawaan)' : sunting === '' ? ' (suntingan kosong)' : ' (suntingan sendiri)') +
    '  preset=' + presets().length;
}
