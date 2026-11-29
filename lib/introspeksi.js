// Introspeksi diri: memeriksa kondisi NYATA lalu mengusulkan perbaikan.
//
// Aturan yang dipegang modul ini:
//   1. Hanya menyimpulkan dari bukti yang bisa ditunjuk (state, berkas, PATH).
//      Tidak ada tebakan, tidak ada "sepertinya".
//   2. TIDAK PERNAH mengubah apa pun. Semua usulan berbentuk perintah yang
//      bisa diperiksa manusia lebih dulu. Perubahan tetap lewat jalur aman
//      yang sudah ada (rawat, pelajaran, ubah_diri).
//   3. Kalau tidak ada masalah, katakan tidak ada - jangan mengarang temuan
//      supaya laporan terlihat berisi.
//
// Dipakai oleh `sakti introspeksi` dan `/introspeksi` di workspace.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Aksi saran yang dikenal. Uji memastikan tidak ada aksi di luar daftar ini. */
export const SARAN = Object.freeze([
  'promosi-pelajaran',
  'rapikan-pelajaran',
  'periksa-alat',
  'periksa-rawat',
  'periksa-berkas',
  'periksa-izin'
]);

const AMBANG_ULANG = 3;      // pelajaran berulang >= ini layak jadi ingatan inti
const AMBANG_PELAJARAN = 50; // di atas ini daftar pelajaran mulai mengganggu
const AMBANG_GAGAL = 2;      // kegagalan alat yang layak diperiksa

function bacaStateAman(jalur) {
  if (!jalur) return { state: null, galat: null };
  if (!fs.existsSync(jalur)) return { state: null, galat: null };
  try {
    return { state: JSON.parse(fs.readFileSync(jalur, 'utf8')), galat: null };
  } catch (galat) {
    return { state: null, galat: String((galat && galat.message) || galat) };
  }
}

function jalurStateBawaan() {
  return process.env.SAKTI_CLI_STATE || path.join(os.homedir(), '.sakti-cli', 'state.json');
}

function jalurRumahBawaan() {
  return path.dirname(jalurStateBawaan());
}

/** Ambil nama alat dari teks pelajaran: "· alat: terminal×5, baca×2". */
function alatDariPelajaran(teks) {
  const hasil = [];
  const cocok = String(teks || '').match(/alat:\s*([^·]+)/i);
  if (!cocok) return hasil;
  for (const bagian of cocok[1].split(',')) {
    const nama = bagian.trim().match(/^([a-zA-Z0-9_-]+)/);
    if (nama) hasil.push(nama[1]);
  }
  return hasil;
}

/**
 * Alat yang TERBUKTI gagal, dari pesan galatnya sendiri.
 *
 * Ini pembeda yang penting. Teks pelajaran berbentuk:
 *   pelajaran: "iya lakukan" gagal 5/25 · 25 alat: terminal×25
 * Angka "25 alat" adalah alat yang DIPAKAI giliran itu, bukan alat yang
 * bersalah - satu giliran gagal karena hal lain bisa memakai 25 alat dengan
 * benar. Menuduh semuanya menghasilkan 19 saran palsu di data nyata.
 *
 * Bukti sah hanya baris galat yang menyebut alatnya:
 *   · GAGAL tulis: path harus di dalam folder kerja
 *
 * @returns {Map<string, number>} nama alat -> jumlah kegagalan yang terbukti
 */
function alatTerbuktiGagal(teks) {
  const hasil = new Map();
  const s = String(teks || '');
  // "gagal 3/5" = tiga kegagalan pada giliran itu; dipakai sebagai bobot.
  const rasio = s.match(/gagal\s+(\d+)\s*\/\s*(\d+)/i);
  const bobot = rasio ? Math.max(1, Number(rasio[1]) || 1) : 1;
  for (const cocok of s.matchAll(/GAGAL\s+([a-zA-Z0-9_-]+)\s*:/g)) {
    const nama = cocok[1];
    hasil.set(nama, (hasil.get(nama) || 0) + bobot);
  }
  return hasil;
}

/**
 * Periksa diri dari bukti nyata.
 * @param {{state?: object, statePath?: string, rumah?: string}} opsi
 * @returns {{ok: boolean, temuan: string[], saran: Array, dicek: string[], ringkas: object}}
 */
export function periksaDiri({ state = null, statePath, rumah } = {}) {
  const jalurState = statePath || jalurStateBawaan();
  const folderRumah = rumah || jalurRumahBawaan();
  const temuan = [];
  const saran = [];
  const dicek = [];

  // --- state -------------------------------------------------------------
  dicek.push('state ingatan');
  let isi = state;
  if (!isi) {
    const baca = bacaStateAman(jalurState);
    if (baca.galat) temuan.push('state tidak bisa dibaca (' + jalurState + '): ' + baca.galat);
    isi = baca.state || {};
  }
  const ingatan = Array.isArray(isi.ingatan) ? isi.ingatan : [];
  const mind = Array.isArray(isi.mind) ? isi.mind : [];
  const pelajaran = ingatan.filter((row) => row && row.jenis === 'pelajaran');

  // --- pelajaran berulang -> layak jadi ingatan inti ---------------------
  dicek.push('pelajaran berulang');
  const sudahInti = new Set(mind.map((row) => String((row && row.teks) || '').trim().toLowerCase()));
  const berulang = pelajaran.filter((row) => Number(row.ulang) >= AMBANG_ULANG
    && !sudahInti.has(String(row.teks || '').trim().toLowerCase()));
  if (berulang.length) {
    saran.push({
      aksi: 'promosi-pelajaran',
      jumlah: berulang.length,
      alasan: berulang.length + ' pelajaran berulang >=' + AMBANG_ULANG + 'x belum jadi ingatan inti',
      perintah: 'sakti rawat perbaiki',
      contoh: String(berulang[0].teks || '').slice(0, 100)
    });
  }

  // --- pelajaran menumpuk ------------------------------------------------
  dicek.push('ukuran daftar pelajaran');
  if (pelajaran.length > AMBANG_PELAJARAN) {
    saran.push({
      aksi: 'rapikan-pelajaran',
      jumlah: pelajaran.length,
      alasan: pelajaran.length + ' pelajaran menumpuk (ambang ' + AMBANG_PELAJARAN + '); yang berulang sudah dipromosikan, sisanya bisa dilupakan',
      perintah: 'sakti pelajaran hapus <kata>'
    });
  }

  // --- alat yang sering gagal -------------------------------------------
  dicek.push('kegagalan alat');
  const gagalPerAlat = new Map();
  for (const row of pelajaran) {
    for (const [nama, jumlah] of alatTerbuktiGagal(row.teks)) {
      gagalPerAlat.set(nama, (gagalPerAlat.get(nama) || 0) + jumlah);
    }
  }
  // Maksimal 3 alat teratas: laporan yang menyebut 19 alat tidak menolong
  // siapa pun. Urut dari yang paling sering gagal.
  const terburuk = [...gagalPerAlat.entries()]
    .filter(([, jumlah]) => jumlah >= AMBANG_GAGAL)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  for (const [nama, jumlah] of terburuk) {
    saran.push({
      aksi: 'periksa-alat',
      jumlah,
      alasan: 'alat ' + nama + ' gagal ' + jumlah + 'x dengan pesan galat yang menyebutnya',
      perintah: 'sakti doctor'
    });
  }

  // --- jejak pemulihan: berkas .rusak-* ---------------------------------
  dicek.push('jejak pemulihan');
  try {
    for (const nama of fs.readdirSync(folderRumah)) {
      if (nama.includes('.rusak-')) {
        temuan.push('berkas rusak pernah dicadangkan: ' + nama + ' (mesin memakai data bawaan)');
      }
    }
  } catch { /* folder belum ada: bukan masalah */ }

  // --- hasil rawat terakhir ---------------------------------------------
  dicek.push('hasil rawat terakhir');
  const rawat = isi.rawat;
  if (rawat && rawat.lokal && Array.isArray(rawat.lokal.temuan) && rawat.lokal.temuan.length) {
    saran.push({
      aksi: 'periksa-rawat',
      jumlah: rawat.lokal.temuan.length,
      alasan: 'rawat terakhir masih menyisakan ' + rawat.lokal.temuan.length + ' temuan',
      perintah: 'sakti rawat periksa',
      contoh: String(rawat.lokal.temuan[0] || '').slice(0, 100)
    });
  }

  // --- izin folder rumah -------------------------------------------------
  dicek.push('izin folder rumah');
  try {
    const mode = fs.statSync(folderRumah).mode & 0o777;
    if (mode & 0o077) {
      saran.push({
        aksi: 'periksa-izin',
        jumlah: 1,
        alasan: 'folder ' + folderRumah + ' terbuka untuk grup/orang lain (' + mode.toString(8) + ')',
        perintah: 'sakti rawat perbaiki'
      });
    }
  } catch { /* belum ada */ }

  // --- tugas tersimpan ---------------------------------------------------
  dicek.push('tugas tersimpan');
  const tugas = isi.tugas && typeof isi.tugas === 'object' ? Object.keys(isi.tugas) : [];

  return {
    ok: temuan.length === 0,
    temuan,
    saran,
    dicek,
    ringkas: {
      ingatan: ingatan.length,
      pelajaran: pelajaran.length,
      inti: mind.length,
      tugas: tugas.length,
      berulang: berulang.length,
      gagalAlat: [...gagalPerAlat.entries()].map(([nama, n]) => nama + '×' + n)
    }
  };
}

/** Laporan siap cetak. */
export function teksIntrospeksi(hasil) {
  const r = hasil.ringkas || {};
  const baris = [];
  baris.push('introspeksi diri · ' + (hasil.ok ? 'tidak ada masalah' : hasil.temuan.length + ' temuan'));
  baris.push('  ingatan ' + (r.ingatan || 0) + ' · pelajaran ' + (r.pelajaran || 0)
    + ' · inti ' + (r.inti || 0) + ' · tugas ' + (r.tugas || 0)
    + (r.berulang ? ' · berulang ' + r.berulang : '')
    + (r.gagalAlat && r.gagalAlat.length ? ' · gagal: ' + r.gagalAlat.join(', ') : ''));
  baris.push('  dicek: ' + (hasil.dicek || []).join(', '));

  if (hasil.temuan.length) {
    baris.push('');
    baris.push('temuan:');
    for (const t of hasil.temuan) baris.push('  ! ' + t);
  }

  if (hasil.saran.length) {
    baris.push('');
    baris.push('saran (tidak ada yang diubah otomatis):');
    for (const s of hasil.saran) {
      baris.push('  - ' + s.alasan);
      if (s.contoh) baris.push('      contoh: ' + s.contoh);
      baris.push('      jalankan: ' + s.perintah);
    }
  } else {
    baris.push('');
    baris.push('saran: tidak ada - semua yang diperiksa sehat.');
  }
  return baris.join('\n');
}
