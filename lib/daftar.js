// Katalog perintah TERPADU: satu tempat untuk semua yang bisa dipanggil.
//
// Sebelumnya daftar tersebar di empat tempat yang tidak saling tahu:
//   - `case 'x'` di sakti.js (subperintah CLI)
//   - KET di lib/tui.js (perintah slash workspace)
//   - lib/perintah.js (perintah kustom pengguna, /nama)
//   - lib/skill.js + lib/alat.js (keahlian dan alat)
// Akibatnya `sakti help` tidak menyebut perintah TUI, `/help` tidak menyebut
// subperintah CLI, dan perintah baru mudah terlupa didaftarkan.
//
// Modul ini menyatukannya dan MENJAGA kesegaran lewat uji silang
// (uji-daftar.mjs): setiap `case` di sakti.js dan setiap perintah slash di
// tui.js wajib muncul di sini. Kalau tidak, uji gagal - bukan basi diam-diam.
//
// Tanpa I/O jaringan, tanpa model. Semua data dibaca dari sumber aslinya.

import fs from 'node:fs';
import { ALAT } from './alat.js';
import { daftarPerintah } from './perintah.js';
import { daftarSkill } from './skill.js';
import { PERINTAH_TUI } from './tui.js';

/** Jenis sumber perintah, urut sesuai tampilan. */
export const JENIS = Object.freeze(['cli', 'tui', 'kustom', 'skill', 'alat']);

const JUDUL_JENIS = {
  cli: 'Subperintah CLI (sakti <nama>)',
  tui: 'Perintah workspace (/nama)',
  kustom: 'Perintah kustom (/nama, milikmu)',
  skill: 'Keahlian (aktif sendiri saat tugasnya cocok)',
  alat: 'Alat (dipanggil model, juga sakti <nama>)'
};

// Ringkasan subperintah CLI. Ditulis tangan karena `case` di sakti.js tidak
// menyimpan deskripsi; uji silang memastikan tidak ada yang terlewat.
const RINGKAS_CLI = {
  rawat: 'rawat diri: izin/folder/hook/sampah + tarik update kode',
  rawatan: 'alias rawat',
  help: 'bantuan lengkap',
  setup: 'wizard endpoint, API key, model, gateway chat',
  bersih: 'sampah spill/checkpoint/tmp (pratinjau bawaan)',
  bersihkan: 'alias bersih',
  pelajaran: 'pelajaran otomatis dari giliran yang memakai alat',
  bot: 'bot chatroom: daftar|baru|set|masuk|lepas|urut',
  bots: 'alias bot',
  subagen: 'jalankan subagen berperan (peneliti/koder/penguji/...)',
  subagents: 'alias subagen',
  serve: 'HTTP: POST /chat, GET /sehat, GET /sesi',
  wa: 'WhatsApp native: QR/pairing code -> serve /chat',
  kanal: 'gateway chat: telegram|generik -> serve /chat',
  update: 'perbarui kode sakti (git pull aman)',
  upgrade: 'alias update',
  perbarui: 'alias update',
  chat: 'percakapan interaktif; ada pesan = satu giliran',
  agen: 'alias chat',
  run: 'sekali jalan, jawaban ke stdout (skrip/pipa)',
  p: 'alias run',
  sesi: 'daftar|baca|cari|hapus|cabang|ekspor sesi',
  biaya: 'pemakaian token: total, sesi ini, per model',
  room: 'peserta room sesi ini',
  skill: 'daftar|baca|cocok|curator keahlian',
  model: 'model/endpoint + katalog + tes + reasoning',
  rute: 'smart route: on|off|auto|<tingkat>',
  init: 'buat kerangka AGENTS.md di folder kerja',
  perintah: 'perintah kustom: daftar|lihat|tulis|hapus',
  doctor: 'periksa node, endpoint, skill, ingatan, spill, cari web',
  env: 'folder kerja, ingatan, sesi, skill',
  alat: 'daftar alat + skema',
  reach: 'integrasi Agent Reach (X, Reddit, YouTube)',
  rea: 'integrasi REA (reverse engineering)',
  mcp: 'server MCP di stdio',
  daftar: 'katalog perintah terpadu (CLI + slash + kustom + skill + alat)',
  katalog: 'alias daftar',
  introspeksi: 'periksa diri dari bukti nyata, usulkan perbaikan',
  introspek: 'alias introspeksi',
  'muat-ulang': 'muat ulang kode tanpa keluar dari sesi',
  reload: 'alias muat-ulang'
};

// Ringkasan perintah slash TUI. KET di tui.js sudah memuat ini, tapi tidak
// diekspor; menyalinnya di sini akan cepat basi. Jadi kita baca berkasnya
// sekali (murah, ~100 KB) dan ambil pasangan '/nama': 'keterangan'.
let _ketTui = null;
function ketTui() {
  if (_ketTui) return _ketTui;
  _ketTui = {};
  try {
    const teks = bacaBerkasTui();
    const blok = teks.match(/const KET = \{([\s\S]*?)\n\};/);
    if (blok) {
      for (const baris of blok[1].split('\n')) {
        const cocok = baris.match(/^\s*'(\/[^']+)':\s*'((?:[^'\\]|\\.)*)'/);
        if (cocok) _ketTui[cocok[1]] = cocok[2].replace(/\\'/g, "'");
      }
    }
  } catch { /* tanpa keterangan tetap berguna: nama saja */ }
  return _ketTui;
}

function bacaBerkasTui() {
  // import.meta.url -> lib/tui.js, jadi cukup tetangga.
  return fs.readFileSync(new URL('./tui.js', import.meta.url), 'utf8');
}

/** Satu baris ringkas, dipotong di batas kata. */
function potong(teks, maks = 96) {
  const s = String(teks == null ? '' : teks).replace(/\s+/g, ' ').trim();
  if (s.length <= maks) return s;
  const potongDi = s.lastIndexOf(' ', maks);
  return s.slice(0, potongDi > maks * 0.6 ? potongDi : maks).trimEnd() + '…';
}

/**
 * Katalog lengkap.
 * @param {{cwd?: string, jenis?: string|string[]}} opsi
 * @returns {Array<{jenis: string, nama: string, ringkas: string, detail?: string}>}
 */
export function katalog({ cwd, jenis } = {}) {
  const mau = jenis == null ? null : new Set(Array.isArray(jenis) ? jenis : [jenis]);
  const ambil = (j) => !mau || mau.has(j);
  const rows = [];

  if (ambil('cli')) {
    for (const [nama, ringkas] of Object.entries(RINGKAS_CLI)) {
      rows.push({ jenis: 'cli', nama, ringkas });
    }
  }

  if (ambil('tui')) {
    const ket = ketTui();
    for (const nama of PERINTAH_TUI) {
      const polos = nama.replace(/^\//, '');
      rows.push({ jenis: 'tui', nama: polos, ringkas: ket[nama] || '' });
    }
  }

  if (ambil('kustom')) {
    let semua = [];
    try { semua = daftarPerintah({ cwd }); } catch { semua = []; }
    for (const satu of semua) {
      rows.push({ jenis: 'kustom', nama: satu.nama, ringkas: satu.keterangan || potong(satu.isi, 80) });
    }
  }

  if (ambil('skill')) {
    let semua = [];
    try { semua = daftarSkill(); } catch { semua = []; }
    // Nama skill bisa kembar (paket superpowers vs skill lama di ~/.sakti-cli).
    // cariSkill() memilih yang PERTAMA, jadi katalog menampilkan yang pertama
    // saja - bukan dua baris identik yang membingungkan. Jumlah kembar dicatat
    // di detail supaya tidak hilang diam-diam.
    const terlihat = new Map();
    for (const satu of semua) {
      const ada = terlihat.get(satu.nama);
      if (ada) { ada.kembar = (ada.kembar || 1) + 1; continue; }
      const row = { jenis: 'skill', nama: satu.nama, ringkas: potong(satu.deskripsi, 96) };
      terlihat.set(satu.nama, row);
      rows.push(row);
    }
    for (const row of terlihat.values()) {
      if (row.kembar > 1) row.ringkas += ' (nama kembar ×' + row.kembar + ', dipakai yang pertama)';
    }
  }

  if (ambil('alat')) {
    for (const satu of ALAT) {
      rows.push({ jenis: 'alat', nama: satu.name, ringkas: potong(satu.description, 96) });
    }
  }

  return rows;
}

/** Normalisasi untuk pencocokan: huruf kecil, tanda hubung jadi spasi. */
function normal(teks) {
  return String(teks == null ? '' : teks).toLowerCase().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Cari perintah dari kata bebas. Peringkat: nama persis > awalan nama >
 * nama mengandung > ringkas mengandung. Semua kata harus cocok (AND).
 * @returns {Array} baris katalog terurut, maks `batas`.
 */
export function cariKatalog(query, { cwd, jenis, batas = 20 } = {}) {
  const kata = normal(query).split(' ').filter(Boolean);
  if (!kata.length) return [];
  const rows = katalog({ cwd, jenis });
  const skor = [];

  for (const r of rows) {
    const nama = normal(r.nama);
    const ringkas = normal(r.ringkas);
    const gabung = nama + ' ' + ringkas;
    // Semua kata wajib ada di nama atau ringkas (AND).
    if (!kata.every((k) => gabung.includes(k))) continue;

    let nilai = 0;
    if (nama === normal(query)) nilai = 1000;
    else if (nama.startsWith(kata[0])) nilai = 600;
    else if (nama.includes(kata[0])) nilai = 400;
    else nilai = 200;
    // Kata yang cocok di NAMA lebih berharga daripada di ringkas.
    for (const k of kata) if (nama.includes(k)) nilai += 60;
    // Nama pendek lebih mungkin yang dimaksud ("git" bukan "digit").
    nilai += Math.max(0, 40 - nama.length);
    skor.push({ r, nilai });
  }

  skor.sort((a, b) => b.nilai - a.nilai || a.r.nama.localeCompare(b.r.nama));
  return skor.slice(0, Math.max(0, Number(batas) || 20)).map((s) => s.r);
}

/**
 * Teks siap cetak: dikelompokkan per jenis, nama rata kiri, ringkas dipotong.
 * @param {Array} rows hasil katalog()
 * @param {{lebar?: number, jenis?: string[]}} opsi
 */
export function teksKatalog(rows, { lebar = 100, jenis } = {}) {
  const urut = jenis || JENIS;
  const baris = [];
  for (const j of urut) {
    const isi = rows.filter((r) => r.jenis === j);
    if (!isi.length) continue;
    if (baris.length) baris.push('');
    baris.push(JUDUL_JENIS[j] + ' (' + isi.length + ')');
    const lebarNama = Math.min(24, Math.max(...isi.map((r) => r.nama.length)));
    for (const r of isi) {
      const sisa = Math.max(20, lebar - lebarNama - 4);
      baris.push('  ' + r.nama.padEnd(lebarNama) + '  ' + potong(r.ringkas, sisa));
    }
  }
  return baris.join('\n');
}

/** Jumlah per jenis, untuk ringkasan satu baris. */
export function hitungPerJenis(rows) {
  const hasil = {};
  for (const j of JENIS) hasil[j] = 0;
  for (const r of rows) hasil[r.jenis] = (hasil[r.jenis] || 0) + 1;
  return hasil;
}
