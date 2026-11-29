// Keahlian (skill): folder berisi SKILL.md dengan frontmatter name/description,
// persis bentuk yang dipakai Hermes dan pi - jadi folder skill yang sudah ada di
// mesin ini langsung terpakai tanpa menjalankan biner mereka.
//
// Yang dibaca hanya teksnya: indeks (nama + deskripsi) masuk ke system prompt,
// isi lengkap dimuat saat benar-benar dibutuhkan.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { berkasState, bacaState, ubahState } from './lokal.js';

// ------------------------------------------------------------------ curator ---
// Terinspirasi curator Hermes: cara pakainya dicatat, yang lama tidak dipakai
// masuk status `stale` lalu diarsipkan. Di sini SENGAJA tanpa LLM dan tanpa
// interval latar: murni deterministik, dijalankan saat `sakti skill curator`
// dipanggil, dan tidak pernah menghapus - arsip selalu bisa dipulihkan.

function petaPakai(state) {
  const semua = (state && state.skillPakai) || {};
  const bersih = {};
  for (const [nama, row] of Object.entries(semua)) {
    if (row && typeof row === 'object') bersih[nama] = { dipakai: Number(row.dipakai) || 0, terakhir: Number(row.terakhir) || 0, pin: !!row.pin };
  }
  return bersih;
}

function folderArsip() {
  return process.env.SAKTI_CLI_SKILL_ARSIP || path.join(os.homedir(), '.sakti-cli', 'skills-arsip');
}

/** Catat satu pemakaian skill. Folder state dibuat bila belum ada. */
export function catatPakai(nama, { at = Date.now() } = {}) {
  const namaBersih = String(nama || '').trim();
  if (!namaBersih) return null;
  try {
    fs.mkdirSync(path.dirname(berkasState()), { recursive: true });
    return ubahState((state) => {
      const peta = petaPakai(state);
      const lama = peta[namaBersih] || { dipakai: 0, terakhir: 0, pin: false };
      peta[namaBersih] = { dipakai: lama.dipakai + 1, terakhir: at, pin: lama.pin };
      state.skillPakai = peta;
      return peta[namaBersih];
    });
  } catch { return null; /* pembukuan tidak boleh mematikan satu giliran */ }
}

/** Tandai `stale` atau `arsipkan`. Tanpa tulis berkas dan tanpa pindah folder. */
export function statusSkill({ hariStale = 14, hariArsip = 30, sekarang = Date.now() } = {}) {
  const peta = petaPakai(bacaState());
  const hari = (ms) => ms / 86400000;
  return daftarSkill().map((satu) => {
    const pakai = peta[satu.nama] || { dipakai: 0, terakhir: 0, pin: false };
    const umurHari = pakai.terakhir ? hari(sekarang - pakai.terakhir) : Infinity;
    // Grace floor seperti curator Hermes: belum pernah dipakai bukan bukti
    // keahlian itu layak dibuang, jadi statusnya tetap `active` sampai ada
    // catatan pemakaian yang benar-benar menua.
    let status = Number.isFinite(umurHari) && umurHari >= hariArsip ? 'archive' : (Number.isFinite(umurHari) && umurHari >= hariStale ? 'stale' : 'active');
    if (pakai.pin) status = 'pinned';
    return Object.assign({}, satu, { status, dipakai: pakai.dipakai, terakhir: pakai.terakhir, pin: pakai.pin, umurHari });
  });
}

/** Pindahkan SKILL.md + berkas pendukungnya ke folder arsip (bisa dipulihkan). */
export function arsipkanSkill(nama) {
  const hasil = cariSkill(nama);
  if (!hasil) return { pindah: false, alasan: 'keahlian tidak ditemukan: ' + nama };
  const asal = path.dirname(hasil.jalur);
  const tujuan = path.join(folderArsip(), path.basename(asal));
  if (fs.existsSync(tujuan)) return { pindah: false, alasan: 'sudah ada di arsip: ' + tujuan };
  fs.mkdirSync(path.dirname(tujuan), { recursive: true });
  try { fs.renameSync(asal, tujuan); }
  catch (galat) {
    // Arsip biasanya di home yang sama, tapi $SAKTI_CLI_SKILL_ARSIP bisa di
    // filesystem lain (EXDEV). Salin lalu hapus = arti "pindahkan".
    if (!galat || galat.code !== 'EXDEV') throw galat;
    fs.cpSync(asal, tujuan, { recursive: true });
    fs.rmSync(asal, { recursive: true, force: true });
  }
  kosongkanSkillCache();
  return { pindah: true, dari: asal, ke: tujuan };
}

/** Pasang/copot penanda `pin`: keahlian berpin tidak pernah diarsipkan otomatis. */
export function pinSkill(nama, pin = true) {
  const namaBersih = String(nama || '').trim();
  if (!namaBersih) throw new Error('nama keahlian kosong');
  return ubahState((state) => {
    const peta = petaPakai(state);
    peta[namaBersih] = Object.assign({ dipakai: 0, terakhir: 0 }, peta[namaBersih], { pin: !!pin });
    state.skillPakai = peta;
    return peta[namaBersih];
  });
}

export function folderSkill() {
  const bawaan = [
    path.join(os.homedir(), '.sakti-cli', 'skills'),
    path.join(os.homedir(), '.hermes', 'skills'),
    path.join('/root', 'sakti', 'skills')
  ];
  const tambahan = String(process.env.SAKTI_SKILL_DIRS || '').split(':').map((satu) => satu.trim()).filter(Boolean);
  return [...new Set([...bawaan, ...tambahan])].filter((satu) => {
    try { return fs.statSync(satu).isDirectory(); } catch { return false; }
  });
}

function bacaFrontmatter(teks) {
  const cocok = /^---\n([\s\S]*?)\n---\n?/.exec(teks);
  if (!cocok) return { nama: '', deskripsi: '' };
  const isi = {};
  const baris = cocok[1].split('\n');
  for (let i = 0; i < baris.length; i++) {
    const pisah = /^([A-Za-z_-]+)\s*:\s*(.*)$/.exec(baris[i].trim());
    if (!pisah) continue;
    let nilai = pisah[2].trim();
    // block scalar: "description: >" lalu baris menjorok di bawahnya
    if (nilai === '>' || nilai === '|' || nilai === '>-' || nilai === '|-') {
      const kumpul = [];
      while (i + 1 < baris.length && /^\s+\S/.test(baris[i + 1])) kumpul.push(baris[++i].trim());
      nilai = kumpul.join(nilai.startsWith('|') ? '\n' : ' ');
    }
    isi[pisah[1].toLowerCase()] = nilai.replace(/^["']|["']$/g, '');
  }
  return { nama: isi.name || '', deskripsi: isi.description || '' };
}

/** Semua SKILL.md di semua folder skill, dicari rekursif. */
// Cache per berkas: kunci jalur, nilai mtime+size+isi frontmatter. Folder tetap
// dipindai ulang (murah) dan stat tiap SKILL.md menentukan segar/tidak, jadi
// hasilnya tidak pernah basi walau skill diedit dari luar - tapi tidak lagi
// membaca 126 berkas tiap frame TUI (~33-68ms -> ~beberapa ms).
const _berkasSkill = new Map();
// Memo hasil penuh 1 detik: stat 126 berkas masih ~13ms, terlalu mahal untuk
// tiap frame TUI. Perubahan skill dari luar tetap terlihat dalam <=1 detik,
// dan mutasi lewat CLI memanggil kosongkanSkillCache() untuk seketika.
let _daftarCache = { pada: 0, hasil: null };

export function daftarSkill({ dalam = 4 } = {}) {
  if (dalam === 4 && _daftarCache.hasil && Date.now() - _daftarCache.pada < 1000) return _daftarCache.hasil;
  const hasil = [];
  const terlihat = new Set();
  const telusuri = (folder, tingkat) => {
    let isi;
    try { isi = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const satu of isi) {
      if (satu.name.startsWith('.')) continue;
      const lengkap = path.join(folder, satu.name);
      // Ikuti symlink folder: instalasi seperti Agent Reach menautkan
      // ~/.hermes/skills/agent-reach -> ~/.agents/skills/agent-reach.
      let direktori = satu.isDirectory();
      if (!direktori && satu.isSymbolicLink()) {
        try { direktori = fs.statSync(lengkap).isDirectory(); } catch { direktori = false; }
      }
      if (direktori) {
        if (tingkat < dalam) telusuri(lengkap, tingkat + 1);
        continue;
      }
      if (satu.name !== 'SKILL.md') continue;
      let info;
      try { info = fs.statSync(lengkap); } catch { continue; }
      terlihat.add(lengkap);
      const lama = _berkasSkill.get(lengkap);
      let isiSkill;
      if (lama && lama.mtimeMs === info.mtimeMs && lama.size === info.size) {
        isiSkill = lama.isi;
      } else {
        let teks = '';
        try { teks = fs.readFileSync(lengkap, 'utf8'); } catch { continue; }
        isiSkill = bacaFrontmatter(teks);
        _berkasSkill.set(lengkap, { mtimeMs: info.mtimeMs, size: info.size, isi: isiSkill });
      }
      hasil.push({
        nama: isiSkill.nama || path.basename(path.dirname(lengkap)),
        deskripsi: isiSkill.deskripsi || '(tanpa deskripsi)',
        jalur: lengkap,
        akar: folder
      });
    }
  };
  for (const folder of folderSkill()) telusuri(folder, 1);
  // Buang entri yang berkasnya sudah tidak ada supaya Map tidak tumbuh selamanya.
  if (_berkasSkill.size > hasil.length) {
    for (const kunci of _berkasSkill.keys()) if (!terlihat.has(kunci)) _berkasSkill.delete(kunci);
  }
  const urut = hasil.sort((a, b) => a.nama.localeCompare(b.nama));
  if (dalam === 4) _daftarCache = { pada: Date.now(), hasil: urut };
  return urut;
}

export function cariSkill(nama) {
  const jarum = String(nama || '').trim().toLowerCase();
  // Nama kosong dulu cocok dengan skill PERTAMA (`includes('')` selalu true),
  // sehingga arsipkanSkill('') benar-benar memindahkan folder skill asli.
  if (!jarum) return null;
  const semua = daftarSkill();
  return semua.find((satu) => satu.nama.toLowerCase() === jarum)
    || semua.find((satu) => satu.nama.toLowerCase().includes(jarum))
    || null;
}

export function bacaSkill(nama) {
  const skill = cariSkill(nama);
  if (!skill) return null;
  return { skill, teks: fs.readFileSync(skill.jalur, 'utf8') };
}

// Kata Indonesia sehari-hari -> kata kunci Inggris yang dipakai deskripsi skill.
// ponytail: tabel kecil; tambah pasangan baru kalau ada tugas yang tidak terpicu.
const PADANAN = {
  laporan: 'report', laporkan: 'report', ringkas: 'summary summarize', ringkasan: 'summary',
  tulis: 'write create make', tuliskan: 'write create', buat: 'create make', bikin: 'create make',
  gambar: 'image design diagram', desain: 'design', diagram: 'diagram', animasi: 'animation',
  video: 'video', musik: 'music song', lagu: 'song music', audio: 'audio',
  foto: 'photo image', spreadsheet: 'excel xlsx spreadsheet', excel: 'excel xlsx',
  word: 'word docx', ppt: 'powerpoint pptx', presentasi: 'powerpoint deck presentation',
  // 'email' sengaja TIDAK diperluas jadi 'inbox': "pasang hook notifikasi email
  // di controller" adalah tugas coding, dan kata 'inbox' memicu skill triage.
  catatan: 'notes obsidian', email: 'email', surel: 'email',
  kalender: 'calendar', jadwal: 'calendar schedule', pengingat: 'reminder',
  pasang: 'install setup implement add', perbaiki: 'fix debug', betulkan: 'fix', benahi: 'fix',
  cari: 'search find', telusuri: 'search', uji: 'test testing', ujian: 'test',
  kode: 'code coding programming', koding: 'coding', skrip: 'script',
  harga: 'price pricing monitor', pantau: 'monitor watch', awasi: 'monitor watch',
  saham: 'stock trading', trading: 'trading exchange', bot: 'bot',
  server: 'server vps host', vps: 'vps host server', ram: 'ram memory host',
  deploy: 'deploy ship', rilis: 'release', rapat: 'meeting', pertemuan: 'meeting',
  klien: 'client', pelanggan: 'customer', iklan: 'ads paid-media', promosi: 'marketing',
  riset: 'research arxiv', jurnal: 'arxiv paper', makalah: 'paper arxiv',
  terjemah: 'translate', terjemahkan: 'translate', rangkum: 'summary summarize',
  peta: 'maps geocode route', lokasi: 'maps geocode location', rute: 'route maps',
  thread: 'twitter post posting', utas: 'thread twitter post', tweet: 'twitter post',
  twit: 'twitter post', posting: 'post twitter', persona: 'persona agent role',
  // kondisi kerja: keluhan/gejala -> nama keahlian yang menanganinya
  kesehatan: 'health triage', penuh: 'memory disk ram full triage', lemot: 'latency slow tuning',
  lambat: 'latency slow tuning', lambatnya: 'latency slow tuning', hang: 'debug triage',
  crash: 'debug debugging', galat: 'debug error', eror: 'debug error', rusak: 'fix debug audit',
  hemat: 'budget token', boros: 'budget token', kepanjangan: 'budget token',
  mati: 'kill triage down',
  // 'analisis' TIDAK diperluas ke 'debug'/'review': "analisis pasar crypto" adalah
  // analisis pasar, bukan debugging. Pemicu debug tetap ada di kata 'bug'/'error'.
  bug: 'debug fix', analisa: 'analysis inspect', analisis: 'analysis inspect',
  kesalahan: 'debug error', error: 'debug error', log: 'debug log inspect',
  keamanan: 'security pentest audit', celah: 'security pentest', rentan: 'security pentest audit',
  audit: 'audit inspect review', review: 'review code', commit: 'git commit review',
  artikel: 'write content blog', blog: 'write content blog', konten: 'content write',
  tulisan: 'write content', naskah: 'write document content',
  dashboard: 'chart visual dashboard html', visual: 'visual chart design',
  landing: 'popular-web-designs claude-design design', halaman: 'page html design web',
  web: 'web html page design', html: 'html design page', ui: 'ui design web',
  skripsi: 'document write docx', dokumen: 'document docx write', surat: 'document write',
  hitung: 'excel xlsx calculate', pajak: 'excel xlsx', keuangan: 'finance excel xlsx',
  gaji: 'excel xlsx', rekap: 'excel xlsx', rekapnya: 'excel xlsx', rekapkan: 'excel xlsx',
  grafik: 'infographic chart graph', chart: 'infographic graph',
  // 'triage' sengaja dilepas dari cek/periksa: "cek keamanan fastapi" dulu memuat
  // email-inbox-triage hanya karena kata 'triage'.
  tinjau: 'review inspect', periksa: 'check inspect', cek: 'check inspect'
};

// Kata KERJA tugas Indonesia -> kata kunci Inggris. Dipisah dari PADANAN di atas
// (yang isinya kata benda) supaya tidak ada kunci dobel di satu literal objek.
// Tanpa ini pesan "pasang hook notifikasi" tidak pernah menyentuh deskripsi skill
// berbahasa Inggris yang berbunyi "Use when implementing any feature".
const PADANAN_KERJA = {
  perbaiki: 'fix repair debug', benerin: 'fix repair',
  pasangkan: 'install implement',
  tambahkan: 'add implement', tambah: 'add', hapus: 'delete remove', buang: 'delete remove',
  pindah: 'move rename', salin: 'copy', ganti: 'replace change',
  jalankan: 'run execute', jalanin: 'run execute', eksekusi: 'run execute',
  pastikan: 'verify ensure', verifikasi: 'verify', periksa: 'check inspect',
  selesai: 'complete done finish', selesaikan: 'complete finish', lulus: 'pass',
  gabung: 'merge join', gabungkan: 'merge',
  rencana: 'plan', rencanakan: 'plan', rancang: 'design plan',
  pecah: 'split break', bagi: 'split divide',
  carikan: 'search find', temukan: 'find',
  baca: 'read', balas: 'reply', kirim: 'send', terima: 'receive',
  rekap: 'summarize recap', rekapkan: 'summarize', hitung: 'calculate count',
  jelaskan: 'explain', terangkan: 'explain',
  terjemahkan: 'translate',
  tes: 'test', ujikan: 'test',
  rilis: 'release', riliskan: 'release',
  migrasi: 'migration migrate', validasi: 'validation validate',
  tingkatkan: 'improve optimize', percepat: 'optimize speed',
  amankan: 'secure harden', dokumentasikan: 'document',
  lacak: 'trace debug', telusuri: 'trace inspect',
  pantau: 'monitor watch', awasi: 'monitor watch',
  jadwalkan: 'schedule cron', otomatiskan: 'automate',
  bersihkan: 'clean cleanup', rapikan: 'clean format'
};
Object.assign(PADANAN, PADANAN_KERJA);

// Akronim 3 huruf yang sering jadi inti tugas - jangan dibuang oleh saringan panjang.
const PENDEK = new Set(['vps', 'ram', 'cpu', 'gpu', 'ssd', 'git', 'pdf', 'ppt', 'sql', 'api', 'bot', 'kpi', 'svg', 'dom', 'mp4', 'ocr', 'url', 'ide', 'rek', 'lxc', 'ssh']);

// Kata yang menandai pekerjaan teknis: bobotnya dua kali kata biasa saat memilih
// jenis pekerjaan, supaya "mau merge" mengalahkan "sudah lulus".
const TEKNIS = new Set(['bug', 'error', 'galat', 'eror', 'gagal', 'crash', 'exception', 'traceback',
  'debug', 'merge', 'branch', 'commit', 'git', 'worktree', 'pr', 'pull', 'push', 'deploy', 'docker',
  'sql', 'api', 'endpoint', 'hook', 'middleware', 'controller', 'test', 'uji', 'tes', 'lint', 'build',
  'refactor', 'migrasi', 'migration', 'validasi', 'validation', 'fitur', 'feature', 'implementasi',
  'implement', 'skill', 'keahlian', 'subagen', 'subagent', 'paralel', 'parallel', 'delegasi', 'delegate',
  'review', 'tinjau', 'verifikasi', 'verify', 'pastikan', 'lulus', 'rusak', 'hang', 'leak', 'bocor',
  'inspector', 'debugpy', 'pdb', 'devtools', 'cdp', 'breakpoint']);

/**
 * Jenis pekerjaan yang dikenali, urut = prioritas saat skornya seri. Ini yang
 * membuat skill dipilih menurut JENIS PEKERJAAN, bukan karena satu kata kebetulan
 * sama: "pasang hook notifikasi email di controller" dulu memuat skill triage
 * inbox hanya karena kata "email".
 *
 * `kata` = pemicu (frasa dihitung lebih kuat daripada kata tunggal).
 * `skill` = keahlian yang dipakai untuk jenis pekerjaan itu, urut prioritas.
 * Skill yang tidak terpasang otomatis dilewati.
 */
const TUGAS = [
  // Alat debug spesifik didahulukan atas debugging umum: "debug node pakai
  // inspector" butuh node-inspect-debugger, bukan metodologi debugging.
  { id: 'debug-alat', kata: ['inspector', 'debugpy', 'pdb', 'devtools', 'cdp', 'breakpoint', 'chrome devtools', 'remote debug'], skill: ['node-inspect-debugger', 'python-debugpy'] },
  { id: 'debug', kata: ['bug', 'error', 'galat', 'eror', 'gagal', 'failure', 'crash', 'hang', 'rusak', 'exception', 'traceback', 'debug', 'kenapa', 'penyebab', 'tidak jalan', 'tidak bisa', 'bocor', 'leak', 'meledak'], skill: ['systematic-debugging', 'diagnosing-superpowers'] },
  { id: 'verifikasi', kata: ['verifikasi', 'pastikan', 'yakin', 'klaim', 'lulus', 'hijau', 'bukti', 'sudah benar', 'apakah sudah', 'sebelum bilang', 'jalankan uji', 'jalankan tes', 'tidak ada yang rusak'], skill: ['verification-before-completion'] },
  { id: 'review', kata: ['review', 'tinjau', 'periksa kode', 'audit kode', 'cek kode', 'code review', 'commit', 'diff', 'patch', 'kode', 'pull request', 'pr'], skill: ['requesting-code-review', 'receiving-code-review'] },
  // Frasa "mau merge"/"siap merge" berbobot 3 supaya mengalahkan "lulus" (2) di
  // "kode sudah selesai dan semua tes lulus, mau merge" - niatnya merge, bukan
  // verifikasi ulang.
  { id: 'merge', kata: ['merge', 'gabung branch', 'selesaikan branch', 'finishing', 'integrate', 'pull request', 'mau merge', 'siap merge', 'merge ke', 'gabung ke', 'sudah selesai dan'], skill: ['finishing-a-development-branch'] },
  { id: 'rencana', kata: ['rencana', 'plan', 'roadmap', 'pecah tugas', 'langkah-langkah', 'spec', 'rancang', 'rencana kerja', 'tulis rencana', 'buat rencana', 'susun rencana'], skill: ['writing-plans'] },
  { id: 'skill-baru', kata: ['skill baru', 'keahlian baru', 'buat skill', 'tulis skill', 'skill.md', 'authoring'], skill: ['writing-skills', 'skill-authoring'] },
  { id: 'worktree', kata: ['worktree', 'isolasi kerja', 'branch terpisah'], skill: ['using-git-worktrees'] },
  { id: 'paralel', kata: ['paralel', 'parallel', 'subagen', 'subagent', 'beberapa agen', 'delegasi', 'delegate'], skill: ['dispatching-parallel-agents', 'subagent-driven-development'] },
  { id: 'fitur', kata: ['fitur', 'feature', 'implementasi', 'implement', 'tambahkan', 'tambah', 'pasang', 'endpoint baru', 'fungsi baru', 'bikin fitur', 'buat fitur', 'tambah fitur', 'hook', 'middleware', 'controller', 'endpoint', 'route', 'modul', 'service', 'class', 'fungsi', 'form', 'database', 'tabel', 'kolom', 'query', 'refactor'], skill: ['test-driven-development', 'brainstorming'] },
  // Pemicu email sengaja TIDAK memakai kata "email" sendirian: "pasang hook
  // notifikasi email di controller" adalah tugas coding, bukan triage inbox.
  { id: 'email', kata: ['inbox', 'imap', 'smtp', 'triage', 'surel', 'balas', 'reply', 'baca email', 'kirim email', 'email masuk', 'kotak masuk', 'balas email'], skill: ['email-inbox-triage', 'himalaya'] },
  // Dokumen dipecah per alat: satu domain "dokumen" membuat "rekap gaji ke excel"
  // memilih powerpoint hanya karena powerpoint lebih dulu di daftar.
  { id: 'presentasi', kata: ['powerpoint', 'ppt', 'pptx', 'slide', 'presentasi', 'deck', 'pitch'], skill: ['powerpoint', 'microsoft-office'] },
  { id: 'spreadsheet', kata: ['excel', 'xlsx', 'spreadsheet', 'csv', 'rekap', 'tabel data', 'pivot'], skill: ['xlsx', 'microsoft-office'] },
  { id: 'word', kata: ['word', 'docx', 'surat', 'skripsi', 'naskah', 'laporan', 'report', 'dokumen'], skill: ['docx', 'microsoft-office'] },
  { id: 'pdf', kata: ['pdf', 'ocr', 'scan dokumen'], skill: ['pdf'] },
  // Tulisan: artikel/blog/konten. Tanpa domain ini "tulis artikel blog" memuat
  // writing-skills (skill menulis SKILL.md) hanya karena kata "tulis".
  { id: 'tulisan', kata: ['artikel', 'blog', 'konten', 'content', 'tulisan', 'posting blog', 'esai', 'essay', 'copywriting', 'caption', 'newsletter'], skill: ['humanizer', 'grounded-citations', 'youtube-content'] },
  // Media sosial: "posting thread twitter" adalah tugas platform (xurl), bukan
  // penulisan artikel. Didaftarkan sebelum 'platform' supaya menang saat seri.
  { id: 'sosmed', kata: ['tweet', 'twitter', 'thread', 'utas', 'posting thread', 'x.com', 'instagram', 'tiktok'], skill: ['xurl', 'agent-reach'] },
  { id: 'riset', kata: ['arxiv', 'paper', 'jurnal', 'makalah', 'riset', 'research', 'sitasi', 'citation', 'referensi'], skill: ['arxiv', 'grounded-citations'] },
  { id: 'media', kata: ['video', 'gambar', 'image', 'foto', 'photo', 'audio', 'musik', 'lagu', 'song', 'animasi', 'animation', 'gif', 'mp4', 'subtitle', 'ffmpeg', 'ascii', 'manim'], skill: ['short-form-video-monetization', 'manim-video', 'ascii-video', 'media-pipeline-engineering'] },
  { id: 'desain', kata: ['dashboard', 'landing', 'ui', 'ux', 'design', 'desain', 'diagram', 'chart', 'grafik', 'infographic', 'visual', 'halaman', 'page', 'web', 'website', 'svg'], skill: ['architecture-diagram', 'popular-web-designs', 'claude-design', 'baoyu-infographic'] },
  { id: 'catatan', kata: ['catatan', 'notes', 'obsidian', 'notion', 'memo'], skill: ['obsidian', 'notion', 'apple-notes'] },
  // Konten platform (link, postingan, transkrip). Tanpa domain ini "pasang hook"
  // memuat agent-reach hanya karena deskripsinya memuat kata "install".
  { id: 'platform', kata: ['link', 'tautan', 'postingan', 'thread', 'tweet', 'twitter', 'x.com', 'reddit', 'youtube', 'instagram', 'tiktok', 'bilibili', 'xiaohongshu', 'transkrip', 'subtitle', 'komentar', 'podcast', 'github issue'], skill: ['agent-reach', 'youtube-content', 'xurl'] },
  { id: 'harga-pasar', kata: ['harga', 'price', 'saham', 'crypto', 'trading', 'alert'], skill: ['product-price-monitor', 'crypto-market-analysis-desk'] },
  { id: 'keuangan', kata: ['budget', 'biaya', 'finance', 'keuangan', 'pajak', 'gaji', 'rekap', 'invoice', 'pembayaran', 'payment'], skill: ['xlsx', 'microsoft-office'] },
  { id: 'infra', kata: ['vps', 'server', 'docker', 'ssh', 'systemd', 'nginx', 'port', 'disk', 'ram', 'cpu'], skill: ['termux-android-shell', 'trading-bot-launch-and-verification'] }
];

/** Skor tiap jenis pekerjaan untuk sebuah teks. Frasa 3, kata teknis 2, kata biasa 1. */
function _skorTugas(teks, kata) {
  const rendah = ' ' + String(teks || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const hasil = [];
  for (const tugas of TUGAS) {
    let skor = 0;
    for (const pemicu of tugas.kata) {
      if (pemicu.includes(' ')) {
        if (rendah.includes(' ' + pemicu + ' ')) skor += 3;
      } else if (kata.has(pemicu)) {
        skor += TEKNIS.has(pemicu) ? 2 : 1;
      }
    }
    if (skor > 0) hasil.push({ tugas, skor });
  }
  // Urutan tabel = prioritas saat seri (sort stabil di V8, tapi dibuat eksplisit).
  return hasil.sort((a, b) => b.skor - a.skor || TUGAS.indexOf(a.tugas) - TUGAS.indexOf(b.tugas));
}

const KATA = (teks) => {
  const hasil = [];
  for (const k of String(teks || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []) {
    // Padanan diperiksa lebih dulu: kata 3 huruf seperti "bug" tetap berarti
    // walau tidak ada di daftar akronim.
    if (PADANAN[k]) { hasil.push(k, ...PADANAN[k].split(' ')); continue; }
    if (k.length === 3 && !PENDEK.has(k)) continue;
    hasil.push(k);
  }
  return hasil;
};

/**
 * Keahlian yang cocok dengan sebuah teks (pesan pengguna). Skor: kata dari nama
 * berbobot 2, kata dari deskripsi 1. Ambang 2, kata umum (>20% deskripsi) diabaikan.
 * semua: daftar skill pengganti (dipakai uji).
 */
// Indeks kata kandidat di-cache: tiap giliran memanggil skillCocok 2x (bahanSkill
// + keahlianAktif); tanpa cache = 2x pindai 100+ SKILL.md = ~140ms per giliran
// CPU sinkron, alias >1s per room 4 bot. Dibatalkan kosongkanSkillCache().
let _kokokCache = { pada: 0, semua: null, nama: [], isi: [], df: new Map(), batas: 0 };

function _kokokIndeks(semua) {
  const kini = Date.now();
  if (_kokokCache.pada && kini - _kokokCache.pada < 10000 && _kokokCache.semua === semua) return _kokokCache;
  const kandidat = Array.isArray(semua) ? semua : daftarSkill();
  const namaTiap = kandidat.map((satu) => KATA(satu.nama.replace(/[-_]/g, ' ')));
  const isiTiap = kandidat.map((satu) => KATA(satu.deskripsi));
  const df = new Map();
  for (const isi of isiTiap) for (const k of new Set(isi)) df.set(k, (df.get(k) || 0) + 1);
  const batas = Math.max(2, Math.ceil(kandidat.length * 0.2));
  _kokokCache = { pada: kini, semua, kandidat, nama: namaTiap, isi: isiTiap, df, batas };
  return _kokokCache;
}

export function skillCocok(teks, { maks = 3, ambang = 2, semua = null } = {}) {
  const paksa = /\b(mode|persona|agen|agent|role)\b/i.test(String(teks || '')) ? 'agency-agents' : null;
  const kata = new Set(KATA(teks));
  if (!kata.size) return [];
  const { kandidat, nama: namaTiap, isi: isiTiap, df, batas } = _kokokIndeks(semua);
  // Nama kembar (skill sama di dua folder, mis. superpowers + hermes) hanya boleh
  // memakan satu slot: dulu "systematic-debugging" muncul dua kali di daftar.
  const terpakai = new Set();
  const hasil = [];
  for (let i = 0; i < kandidat.length; i++) {
    const satu = kandidat[i];
    if (terpakai.has(satu.nama)) continue;
    const nama = namaTiap[i];
    let skor = 0;
    for (const k of new Set([...nama, ...isiTiap[i]])) {
      // cocok utuh, atau batang kata sama (test/testing, price/prices, design/designing)
      // Batang kata = salah satu AWALAN yang lain, bukan 4 huruf pertama yang sama:
      // 'dele' menyamakan delete dengan delegated, sehingga "hapus semua sesi"
      // memuat delegated-plan-execution. test/testing dan price/prices tetap cocok.
      const cocok = kata.has(k) || (k.length >= 4 && [...kata].some((t) => t.length >= 4 && (t.startsWith(k) || k.startsWith(t))));
      if (!cocok) continue;
      if (nama.includes(k)) skor += 2;
      else if ((df.get(k) || 0) <= batas) skor += 1;
    }
    if (satu.nama === paksa) skor = Math.max(skor, ambang);
    if (skor >= ambang) { terpakai.add(satu.nama); hasil.push(Object.assign({}, satu, { skor })); }
  }
  // Jenis pekerjaan menang atas kecocokan kata: "pasang hook notifikasi email di
  // controller" adalah tugas coding, bukan triage inbox, walau kata "email" ada.
  const jenis = _skorTugas(teks, kata);
  // Peta SEMUA kandidat, bukan cuma yang cocok kata: skill milik jenis pekerjaan
  // harus bisa dipilih walau deskripsinya tidak memuat satu kata pun dari pesan
  // (dulu "buat fitur export CSV" tidak pernah memuat test-driven-development
  // karena skill itu tidak lolos pencocokan kata).
  const peta = new Map();
  for (const satu of kandidat) if (!peta.has(satu.nama)) peta.set(satu.nama, Object.assign({}, satu, { skor: 0 }));
  for (const satu of hasil) peta.set(satu.nama, satu);
  const urut = [];
  const ambil = (nama, bonus, jenisId) => {
    const ada = peta.get(nama);
    if (!ada || urut.some((s) => s.nama === nama)) return;
    urut.push(Object.assign({}, ada, { skor: ada.skor + bonus, jenis: jenisId, urut: urut.length }));
  };
  // Skill yang dipin manusia didahulukan: pin = "pakai ini untuk pekerjaan ini".
  let pin = {};
  try { pin = petaPakai(bacaState()); } catch { pin = {}; }
  for (const [nama, row] of Object.entries(pin)) if (row.pin) ambil(nama, 100, 'pin');
  // Skill dari jenis pekerjaan diurutkan menurut PRIORITAS TABEL, bukan skor kata:
  // penulis tabel yang menentukan mana yang lebih dulu untuk jenis itu (TDD
  // sebelum brainstorming untuk "buat fitur"). Skor kata tetap dipakai untuk
  // memeringkat jenis pekerjaannya sendiri.
  for (const { tugas, skor } of jenis) {
    for (const nama of tugas.skill) {
      const ada = peta.get(nama);
      if (ada) peta.set(nama, Object.assign({}, ada, { skor: 0 }));
      ambil(nama, 10 + skor, tugas.id);
    }
  }
  // Kalau jenis pekerjaan sudah jelas (frasa atau beberapa kata teknis), kecocokan
  // kata yang cuma nyasar dibuang: "email" di "pasang hook notifikasi email di
  // controller" tidak boleh memuat skill triage inbox. Skill yang memang milik
  // jenis yang terpicu tetap boleh lewat.
  const jenisTerpicu = new Set(jenis.map((satu) => satu.tugas.id));
  const domain = new Map();
  for (const tugas of TUGAS) for (const nama of tugas.skill) {
    if (!domain.has(nama)) domain.set(nama, new Set());
    domain.get(nama).add(tugas.id);
  }
  const jelas = jenis.length > 0 && jenis[0].skor >= 3;
  for (const satu of hasil) {
    const milik = domain.get(satu.nama);
    if (jelas && milik && ![...milik].some((id) => jenisTerpicu.has(id))) continue;
    // Jenis pekerjaan jelas = kecocokan kata harus KUAT untuk ikut, kalau tidak
    // skill nyasar menang cuma karena satu kata ("review" di "review kode saya
    // sebelum commit" dulu memuat weekly-review-planning).
    if (jelas && satu.skor < 6) continue;
    ambil(satu.nama, 0, 'kata');
  }
  // Seri = urutan tabel TUGAS (prioritas penulis), bukan abjad: requesting-code-review
  // didahulukan atas receiving-code-review untuk tugas "review kode saya".
  return urut.sort((a, b) => b.skor - a.skor || a.urut - b.urut).slice(0, maks);
  /* ponytail: satu SKILL.md rusak tidak boleh mematikan satu giliran; batasnya
     sampai nama/deskripsi aneh saja. Kalau nanti butuh, naikkan ke validasi
     frontmatter saat pemindaian. */
}

/** Satu kalimat pertama deskripsi, dipotong: indeks harus tetap murah. */
function kalimatIndeks(teks, maks = 60) {
  const satu = String(teks || '').split(/(?<=\.)\s/)[0];
  return satu.length > maks ? satu.slice(0, maks - 1).trimEnd() + '…' : satu;
}

/** Indeks ringkas untuk system prompt: nama + satu kalimat deskripsi saja. */
// Cache modul: bagianPrompt() menyusun prompt TIAP permintaan model (4 bot
// paralel = 4x pindai 100+ SKILL.md). Sinkron dan gratis: TTL 10s cukup karena
// daftar skill tidak berubah saat agen bekerja; cache dibatalkan oleh
// simpanSkill/arsipkanSkill/hapusSkill lewat kosongkanSkillCache().
let _indeksCache = { pada: 0, isi: '' };

export function kosongkanSkillCache() {
  _indeksCache = { pada: 0, isi: '' };
  _kokokCache = { pada: 0, semua: null, nama: [], isi: [], df: new Map(), batas: 0 };
  _berkasSkill.clear();
  _daftarCache = { pada: 0, hasil: null };
}

export function indeksSkill({ maks = 120 } = {}) {
  const kini = Date.now();
  if (_indeksCache.pada && kini - _indeksCache.pada < 10000) return _indeksCache.isi;
  const semua = daftarSkill();
  const tampil = semua.slice(0, maks).map((satu) => '- ' + satu.nama + ': ' + kalimatIndeks(satu.deskripsi));
  const isi = semua.length ? tampil.join('\n') + (semua.length > maks ? '\n(' + (semua.length - maks) + ' keahlian lain tidak ditampilkan; pakai alat skill)' : '') : '';
  _indeksCache = { pada: kini, isi };
  return isi;
}