// Muat ulang kode TANPA keluar dari sesi.
//
// Masalahnya: ESM menyimpan modul di cache berdasarkan URL. `import()` kedua
// mengembalikan modul LAMA walau berkasnya sudah berubah - jadi mengedit
// lib/*.js saat sakti berjalan tidak berpengaruh sampai app dijalankan ulang.
//
// Jalan keluarnya: impor dengan query unik (`?v=<stempel>`), yang membuat
// Node memperlakukannya sebagai modul baru. Setelah dipakai, entri cache
// query itu dibuang supaya memori tidak menumpuk tiap reload.
//
// Yang TIDAK bisa diganti dengan cara ini: modul yang sudah dipegang erat oleh
// closure yang sedang berjalan (mis. `workspace()` yang sedang menunggu input).
// Karena itu reload dilakukan di BATAS GILIRAN, dan pemanggilnya yang
// memutuskan kapan aman - bukan modul ini.
//
// Tanpa jaringan, tanpa proses anak, tanpa menulis apa pun.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Ekstensi yang dianggap "kode" saat memindai folder. */
const EKSTENSI = new Set(['.js', '.mjs', '.cjs', '.json']);

/**
 * Sidik isi folder: { namaRelatif: { mtime, ukuran } }.
 * Rekursif satu tingkat ke dalam (lib/ saja, bukan node_modules).
 * Folder yang tidak ada -> {} (bukan galat).
 */
export function sidik(folder, { dalam = 2 } = {}) {
  const hasil = {};
  const telusuri = (kini, tingkat, awalan) => {
    let isi;
    try { isi = fs.readdirSync(kini, { withFileTypes: true }); }
    catch { return; }
    for (const satu of isi) {
      if (satu.name === 'node_modules' || satu.name.startsWith('.')) continue;
      const lengkap = path.join(kini, satu.name);
      const relatif = awalan ? awalan + '/' + satu.name : satu.name;
      if (satu.isDirectory()) {
        if (tingkat < dalam) telusuri(lengkap, tingkat + 1, relatif);
        continue;
      }
      if (!EKSTENSI.has(path.extname(satu.name))) continue;
      try {
        const st = fs.statSync(lengkap);
        hasil[relatif] = { mtime: st.mtimeMs, ukuran: st.size };
      } catch { /* berkas hilang di tengah pemindaian */ }
    }
  };
  telusuri(folder, 0, '');
  return hasil;
}

/**
 * Bandingkan dua sidik.
 * @returns {{ada: boolean, berubah: string[], tambah: string[], hilang: string[]}}
 */
export function beda(lama = {}, baru = {}) {
  const berubah = [];
  const tambah = [];
  const hilang = [];
  for (const [nama, info] of Object.entries(baru)) {
    const sebelum = lama[nama];
    if (!sebelum) { tambah.push(nama); continue; }
    if (sebelum.mtime !== info.mtime || sebelum.ukuran !== info.ukuran) berubah.push(nama);
  }
  for (const nama of Object.keys(lama)) {
    if (!baru[nama]) hilang.push(nama);
  }
  berubah.sort(); tambah.sort(); hilang.sort();
  return { ada: berubah.length + tambah.length + hilang.length > 0, berubah, tambah, hilang };
}

/** Ringkasan satu baris untuk ditampilkan; '' kalau tidak ada perubahan. */
export function ringkasBeda(d) {
  if (!d || !d.ada) return '';
  const bagian = [];
  if (d.berubah.length) bagian.push(d.berubah.length + ' berubah');
  if (d.tambah.length) bagian.push(d.tambah.length + ' baru');
  if (d.hilang.length) bagian.push(d.hilang.length + ' hilang');
  const nama = [...d.berubah, ...d.tambah, ...d.hilang].slice(0, 3).join(', ');
  return bagian.join(' · ') + (nama ? ' (' + nama + (d.berubah.length + d.tambah.length + d.hilang.length > 3 ? ', …' : '') + ')' : '');
}

// Cache internal: URL yang pernah diimpor segar, supaya bisa dibuang lagi.
// Disimpan di globalThis agar uji bisa memeriksa kebersihannya.
const KUNCI_CACHE = '__saktiMuatUlangCache';
function cache() {
  if (!globalThis[KUNCI_CACHE]) globalThis[KUNCI_CACHE] = Object.create(null);
  return globalThis[KUNCI_CACHE];
}

/**
 * Impor modul dari jalur berkas, MEMAKSA baca ulang dari disk.
 * @param {string} berkas jalur absolut atau relatif terhadap cwd
 * @returns {Promise<object>} modul
 */
export async function imporSegar(berkas) {
  const absolut = path.resolve(berkas);
  const url = pathToFileURL(absolut).href;
  const stempel = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const urlSegar = url + '?v=' + stempel;
  const peta = cache();
  try {
    const modul = await import(urlSegar);
    peta[urlSegar] = true;
    return modul;
  } catch (galat) {
    // Galat sintaks/berkas hilang: teruskan dengan nama berkas yang jelas.
    const pesan = String((galat && galat.message) || galat);
    const baru = new Error('gagal memuat ulang ' + path.basename(absolut) + ': ' + pesan);
    baru.penyebab = galat;
    baru.berkas = absolut;
    throw baru;
  } finally {
    // Buang SEMUA entri query, termasuk yang baru saja dipakai. Modul yang
    // sudah dievaluasi tetap hidup selama pemanggil masih memegang objeknya -
    // yang dibuang hanya catatan URL-nya, supaya memori tidak menumpuk tiap
    // reload. (Dulu entri terakhir sengaja disisakan; itu membuat cache tumbuh
    // satu baris per reload tanpa manfaat.)
    for (const kunci of Object.keys(peta)) {
      if (kunci.includes('?v=')) delete peta[kunci];
    }
  }
}

/**
 * Pengawas perubahan folder.
 * @param {string} folder folder yang dipantau
 * @param {(d: object) => void} [saatBerubah] dipanggil saat periksa() melihat perubahan
 * @returns {{periksa: () => object|null, sidik: () => object, setelUlang: () => void}}
 */
export function pengawas(folder, saatBerubah = null) {
  let terakhir = sidik(folder);
  return {
    /** Periksa sekarang; kembalikan beda bila ada, null bila tidak. */
    periksa() {
      const kini = sidik(folder);
      const d = beda(terakhir, kini);
      if (!d.ada) return null;
      terakhir = kini;
      if (typeof saatBerubah === 'function') {
        try { saatBerubah(d); } catch { /* callback tidak boleh menjatuhkan pemantau */ }
      }
      return d;
    },
    /** Sidik terakhir yang diketahui (untuk ditampilkan). */
    sidik() { return terakhir; },
    /** Anggap keadaan sekarang sebagai titik acuan baru. */
    setelUlang() { terakhir = sidik(folder); }
  };
}

/**
 * Muat ulang sekumpulan modul lib/ secara berurutan.
 * Modul yang gagal TIDAK menghentikan sisanya: hasilnya mencatat mana yang
 * berhasil dan mana yang gagal, supaya pemanggil bisa melaporkan apa adanya.
 *
 * @param {string[]} daftar nama modul relatif terhadap folder (mis. 'alat.js')
 * @param {{folder: string}} opsi
 * @returns {Promise<{ok: boolean, berhasil: string[], gagal: Array<{nama: string, pesan: string}>}>}
 */
export async function muatUlangModul(daftar, { folder }) {
  const berhasil = [];
  const gagal = [];
  for (const nama of daftar) {
    try {
      await imporSegar(path.join(folder, nama));
      berhasil.push(nama);
    } catch (galat) {
      gagal.push({ nama, pesan: String((galat && galat.message) || galat) });
    }
  }
  return { ok: gagal.length === 0, berhasil, gagal };
}
