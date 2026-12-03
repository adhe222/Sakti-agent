// Rencana kerja (todo) yang tahan lintas giliran: rencana panjang lebih dari satu
// balasan, jadi disimpan di state.json (~/.sakti-cli/state.json), bukan di riwayat
// percakapan yang bisa dipadatkan.
//
// RENCANA MILIK SESI MASING-MASING: dulu satu daftar global, jadi membuka sesi
// lama menampilkan tugas sesi lain dan menyelesaikan satu tugas di sesi mana pun
// menghapusnya dari semua sesi. Sekarang peta state.rencanaSesi[sesi].
//
// Status: pending | in_progress | completed | cancelled (+ padanan Indonesia).
// Satu item = {id, isi, status, induk}.

import { bacaState, ubahState } from './lokal.js';

const PADANAN = {
  pending: 'pending', belum: 'pending', rencana: 'pending', todo: 'pending', baru: 'pending',
  in_progress: 'in_progress', jalan: 'in_progress', dikerjakan: 'in_progress', proses: 'in_progress', mulai: 'in_progress',
  completed: 'completed', selesai: 'completed', beres: 'completed', done: 'completed', kelar: 'completed',
  cancelled: 'cancelled', batal: 'cancelled', dibatalkan: 'cancelled', gagal: 'cancelled', dropped: 'cancelled'
};

const TANDA = { pending: '[ ]', in_progress: '[~]', completed: '[x]', cancelled: '[-]' };

export function statusSah(nilai, bawaan = 'pending') {
  const kunci = String(nilai == null ? '' : nilai).trim().toLowerCase();
  return PADANAN[kunci] || bawaan;
}

const SESI_BAWAAN = 'global';
const MAKS_SESI = 200;

/** Kunci penyimpanan per sesi. Tanpa sesi (CLI, subagen) = 'global'. */
export function kunciSesi(sesi) {
  const teks = String(sesi == null ? '' : sesi).trim();
  return teks || SESI_BAWAAN;
}

function petaSesi(state) {
  const lama = state.rencanaSesi;
  if (lama && typeof lama === 'object' && !Array.isArray(lama)) return lama;
  state.rencanaSesi = {};
  return state.rencanaSesi;
}

/** Rencana global lama dipindahkan ke sesi PERTAMA yang membukanya, lalu
 *  state.rencana dihapus. Tanpa ini migrasi berulang: sesi A membuka, daftar
 *  lama nyangkut; sesi B membuka, daftar yang sama menggandakan tugas ke B. */
function migrasi(sesi) {
  ubahState((state) => {
    const peta = petaSesi(state);
    const lama = Array.isArray(state.rencana) ? state.rencana : null;
    if (lama && lama.length && !(Array.isArray(peta[sesi]) && peta[sesi].length)) {
      const rapi = [];
      lama.forEach((row, i) => { try { rapi.push(rapikanItem(row, i)); } catch { /* item rusak dibuang */ } });
      if (rapi.length) peta[sesi] = rapi.slice(0, 200);
    }
    delete state.rencana;
    // Buang sesi kosong supaya state tidak menumpuk sesi lama tanpa isi.
    for (const [kunci, rows] of Object.entries(peta)) if (!Array.isArray(rows) || !rows.length) delete peta[kunci];
    // Batas atas: sesi terlama (urutan kunci bukan waktu, tapi cukup untuk
    // mencegah state membengkak) dibuang paling awal.
    const kunciAda = Object.keys(peta);
    for (let i = 0; i < kunciAda.length - MAKS_SESI; i += 1) delete peta[kunciAda[i]];
  });
}

/** Rencana satu sesi. `sesi` kosong = daftar 'global' (CLI tanpa sesi). */
export function bacaRencana(sesi) {
  const kunci = kunciSesi(sesi);
  const state = bacaState();
  const peta = state.rencanaSesi;
  const petaSah = peta && typeof peta === 'object' && !Array.isArray(peta);
  if (petaSah && !Array.isArray(state.rencana)) {
    return Array.isArray(peta[kunci]) ? peta[kunci] : [];
  }
  try { migrasi(kunci); } catch { return []; }
  const setelah = bacaState().rencanaSesi;
  return setelah && Array.isArray(setelah[kunci]) ? setelah[kunci] : [];
}

/** Buang rencana milik satu sesi (dipanggil saat sesi dihapus) supaya
 *  state.json tidak menyimpan rencana sesi yang berkasnya sudah tidak ada. */
export function hapusRencanaSesi(sesi) {
  const kunci = kunciSesi(sesi);
  let jumlah = 0;
  ubahState((state) => {
    const peta = petaSesi(state);
    if (Array.isArray(peta[kunci])) { jumlah = peta[kunci].length; delete peta[kunci]; }
  });
  return jumlah;
}

/** Semua rencana per sesi: {sesi: rows}. Dipakai panel/CLI lintas sesi. */
export function bacaRencanaSemua() {
  bacaRencana();
  const peta = bacaState().rencanaSesi;
  if (!peta || typeof peta !== 'object' || Array.isArray(peta)) return {};
  const hasil = {};
  for (const [kunci, rows] of Object.entries(peta)) if (Array.isArray(rows) && rows.length) hasil[kunci] = rows;
  return hasil;
}

function tulis(rows, sesi) {
  // Rencana dibaca DULU lalu diganti utuh - dua agen paralel bisa saling
  // menimpa. Kunci + tulis di dalamnya; `rows` adalah hasil keputusan pemanggil.
  const kunci = kunciSesi(sesi);
  const akhir = rows.slice(0, 200);
  ubahState((state) => {
    const peta = petaSesi(state);
    if (akhir.length) peta[kunci] = akhir;
    else delete peta[kunci];
    delete state.rencana;
  });
  return akhir;
}

/** Normalisasi item mentah dari model: butuh id + isi, status dijaga sah. */
export function rapikanItem(item, indeks = 0) {
  const isi = String((item && (item.isi || item.content)) || '').replace(/\s+/g, ' ').trim();
  if (!isi) throw new Error('tiap item butuh "isi"');
  const id = String((item && item.id) || 'i' + (indeks + 1)).slice(0, 24);
  return { id, isi: isi.slice(0, 200), status: statusSah(item && item.status), induk: item && item.induk ? String(item.induk).slice(0, 24) : null };
}

/** tulis: ganti seluruh rencana. gabung: perbarui per id, tambah yang baru.
 *  `sesi` = pemilik rencana; kosong berarti daftar 'global'. */
export function simpanRencana(items, { gabung = false, sesi } = {}) {
  if (!Array.isArray(items) || !items.length) throw new Error('items kosong (pakai aksi hapus untuk mengosongkan)');
  const kunci = kunciSesi(sesi);
  if (!gabung) return tulis(items.map((raw, i) => rapikanItem(raw, i)), kunci);
  // Gabung: keputusan (baca lama + merge) DI DALAM kunci ubahState - dulu baca
  // di luar kunci lalu tulis utuh, dua agen paralel saling menimpa item hilang.
  let hasil = [];
  ubahState((state) => {
    const peta = petaSesi(state);
    // Rencana global lama ikut pindah ke sesi ini pada saat gabung pertama.
    const warisan = Array.isArray(state.rencana) ? state.rencana : [];
    const lama = Array.isArray(peta[kunci]) ? peta[kunci] : warisan;
    const indeks = new Map(lama.map((row) => [row.id, row]));
    items.forEach((raw, i) => {
      const row = raw && raw.id && indeks.has(String(raw.id))
        ? rapikanItem(Object.assign({}, indeks.get(String(raw.id)), raw), i)
        : rapikanItem(raw, i);
      indeks.set(row.id, Object.assign({}, indeks.get(row.id) || {}, row));
    });
    hasil = [...indeks.values()].slice(0, 200);
    peta[kunci] = hasil;
    delete state.rencana;
  });
  return hasil;
}

export function hapusRencana(id, sesi) {
  const kunci = kunciSesi(sesi);
  if (!id) return tulis([], kunci);
  let hasil = [];
  ubahState((state) => {
    const peta = petaSesi(state);
    const warisan = Array.isArray(state.rencana) ? state.rencana : [];
    const lama = Array.isArray(peta[kunci]) ? peta[kunci] : warisan;
    hasil = lama.filter((row) => row.id !== String(id)).slice(0, 200);
    if (hasil.length) peta[kunci] = hasil;
    else delete peta[kunci];
    delete state.rencana;
  });
  return hasil;
}

export function ringkasRencana(rows = bacaRencana()) {
  const jumlah = { total: rows.length, pending: 0, in_progress: 0, completed: 0, cancelled: 0 };
  for (const row of rows) jumlah[statusSah(row.status)] += 1;
  return jumlah;
}

/** Teks untuk manusia/model: urut sesuai daftar, anak menjorok di bawah induknya. */
export function tampilRencana(rows = bacaRencana()) {
  if (!rows.length) return 'rencana kosong';
  const anak = new Map();
  for (const row of rows) {
    if (!row.induk) continue;
    anak.set(row.induk, (anak.get(row.induk) || []).concat([row]));
  }
  const baris = [];
  const gambar = (row, tingkat) => {
    baris.push('  '.repeat(tingkat) + (TANDA[row.status] || '[ ]') + ' ' + row.id + '  ' + row.isi);
    for (const turun of anak.get(row.id) || []) gambar(turun, tingkat + 1);
  };
  for (const row of rows) if (!row.induk) gambar(row, 0);
  // Item yatim (induknya tidak ada) tetap ditampilkan, jangan sampai hilang.
  for (const row of rows) if (row.induk && !rows.some((lain) => lain.id === row.induk)) gambar(row, 0);
  const jumlah = ringkasRencana(rows);
  return baris.join('\n') + '\n(' + jumlah.total + ' item · ' + jumlah.in_progress + ' jalan · ' + jumlah.completed + ' selesai · ' + jumlah.pending + ' menunggu' + (jumlah.cancelled ? ' · ' + jumlah.cancelled + ' batal' : '') + ')';
}
