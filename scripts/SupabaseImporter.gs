/**
 * =====================================================================
 * IMPORTER: GOOGLE SHEETS -> SUPABASE
 * File: scripts/SupabaseImporter.gs
 * ---------------------------------------------------------------------Saya punya webapp (index_1.html) dengan backend Supabase (01_schema.sql, 02_rls.sql, 03_seed_config.sql, 04_functions_auth.sql, 05_functions_data.sql, 06_audit_log.sql, 07_migrations_user_cascade.sql, 07_functions_admin_user.sql, shim-supabase_1.js — semua saya lampirkan). Tambahkan fitur PENGAJUAN CUTI untuk karyawan dan PERSETUJUAN CUTI untuk admin.

DESAIN YANG SUDAH SAYA PUTUSKAN
- Jenis cuti: daftar tetap — "Cuti Tahunan", "Sakit", "Izin", "Lainnya".
- Kuota cuti tahunan OTOMATIS: jatah default 12 hari/tahun (dari Config, bisa diubah admin), berkurang otomatis HANYA untuk jenis "Cuti Tahunan" yang sudah Approved pada tahun berjalan (dihitung dari Tanggal_Mulai). Jenis Sakit/Izin/Lainnya TIDAK mengurangi kuota (anggap tidak terbatas kuotanya, cukup dicatat).
- Hanya role Admin yang boleh menyetujui/menolak (BUKAN Operator).
- Karyawan boleh membatalkan pengajuannya sendiri SELAMA masih berstatus Pending.

FILE YANG SAYA LAMPIRKAN
index_1.html, 01_schema.sql, 02_rls.sql, 03_seed_config.sql, 04_functions_auth.sql, 05_functions_data.sql, 06_audit_log.sql, 07_migrations_user_cascade.sql, 07_functions_admin_user.sql, shim-supabase_1.js. Baca 04_functions_auth.sql untuk pola _kpi_require_session(token, roles[]), dan 05_functions_data.sql untuk pola _kpi_all_data() (object dengan key lowercase: users/jobdesk/piket/kehadiran/seragam, masing-masing hasil jsonb_agg dengan filter v_full_access = role in ('Admin','Operator') atau User_ID = v_uid).

======================================
BAGIAN A — SKEMA SUPABASE (migrasi baru, file baru 08_functions_cuti.sql)
======================================
1. Tabel baru public."Cuti", mengikuti konvensi penamaan PascalCase/kolom yang sama seperti tabel lain di 01_schema.sql:
   "Cuti_ID" text primary key default ('CTI-' || gen_random_uuid()),
   "User_ID" text not null references public."Users"("User_ID") on delete cascade on update cascade,
   "Jenis" text not null check ("Jenis" in ('Cuti Tahunan','Sakit','Izin','Lainnya')),
   "Tanggal_Mulai" date not null,
   "Tanggal_Selesai" date not null check ("Tanggal_Selesai" >= "Tanggal_Mulai"),
   "Jumlah_Hari" integer not null check ("Jumlah_Hari" > 0),  -- dihitung di RPC saat insert: ("Tanggal_Selesai" - "Tanggal_Mulai") + 1
   "Keterangan" text not null check (char_length(btrim("Keterangan")) between 5 and 500),
   "Status" text not null default 'Pending' check ("Status" in ('Pending','Approved','Rejected')),
   "Catatan_Admin" text,
   created_at timestamptz not null default now(),
   updated_at timestamptz not null default now()
   Tambahkan index (User_ID, Tanggal_Mulai desc) dan index parsial (Status) where Status='Pending', serupa pola index tabel lain. Pasang trigger set_updated_at (fungsi sudah ada di 01_schema.sql, cukup CREATE TRIGGER mengikuti pola do $$ loop yang sudah ada, atau trigger manual khusus tabel ini).
2. RLS: alter table public."Cuti" enable row level security; revoke all on public."Cuti" from anon, authenticated; (menjaga pola "deny by default", sama seperti 02_rls.sql — karena tabel ini dibuat setelah 02_rls.sql, REVOKE harus ditulis eksplisit lagi di file migrasi baru ini).
3. Tambahkan Config baru di seed (atau INSERT ON CONFLICT terpisah di file baru ini, jangan edit 03_seed_config.sql): ('kuota_cuti_tahunan_default', '12').

RPC baru (semua SECURITY DEFINER, set search_path = public, pg_temp, validasi lewat _kpi_require_session seperti fungsi lain, grant execute ke anon, authenticated):

a. public.kpi_ajukan_cuti(p_token text, p_data jsonb) returns jsonb
   - _kpi_require_session(p_token) tanpa batasan role (semua role bisa ajukan, termasuk Admin/Operator untuk diri sendiri jika perlu — tetap dicatat User_ID dari token, bukan dari input).
   - Validasi: jenis in daftar yang diizinkan; tanggal_mulai <= tanggal_selesai; keterangan 5-500 karakter (trim dulu); tanggal_mulai tidak boleh di masa lalu (opsional, tambahkan validasi tanggal_mulai >= current_date, beri pesan jelas).
   - hitung jumlah_hari = (tanggal_selesai - tanggal_mulai) + 1.
   - KHUSUS jenis = 'Cuti Tahunan': hitung total_approved = SUM(Jumlah_Hari) dari Cuti milik user ini, Jenis='Cuti Tahunan', Status='Approved', extract(year from Tanggal_Mulai) = extract(year from tanggal_mulai_baru). Ambil jatah dari Config key 'kuota_cuti_tahunan_default' (cast ke integer). Jika (total_approved + jumlah_hari_baru) > jatah, raise exception dengan pesan jelas menyebutkan sisa kuota yang tersedia.
   - Insert baris baru Status='Pending'. Return public._kpi_all_data(p_token).

b. public.kpi_batalkan_cuti(p_token text, p_id text) returns jsonb
   - _kpi_require_session(p_token) tanpa batasan role.
   - Ambil baris berdasarkan Cuti_ID; jika tidak ditemukan, raise exception.
   - Validasi: User_ID baris tsb HARUS sama dengan user_id dari token (karyawan hanya boleh batalkan pengajuan sendiri, KECUALI role Admin boleh batalkan milik siapa saja — tambahkan pengecualian ini).
   - Validasi Status harus 'Pending' (sudah diproses tidak bisa dibatalkan lewat fungsi ini, beri pesan jelas).
   - Hapus baris (delete, bukan soft-delete, karena belum pernah diproses). Return public._kpi_all_data(p_token).

c. public.kpi_approve_cuti(p_token text, p_data jsonb) returns jsonb
   - _kpi_require_session(p_token, array['Admin']) -- HANYA Admin.
   - p_data berisi { id }. Ambil baris, pastikan Status masih 'Pending'.
   - KHUSUS jenis = 'Cuti Tahunan': validasi ULANG sisa kuota (sama seperti saat pengajuan, untuk mencegah kuota minus akibat beberapa pengajuan disetujui berurutan melebihi kuota) -- jika sudah tidak cukup, raise exception dengan pesan jelas, JANGAN memaksa approve.
   - Update Status='Approved'. Return public._kpi_all_data(p_token).

d. public.kpi_reject_cuti(p_token text, p_data jsonb) returns jsonb
   - _kpi_require_session(p_token, array['Admin']) -- HANYA Admin.
   - p_data berisi { id, catatan }. Validasi catatan alasan WAJIB diisi (trim, minimal 5 karakter).
   - Ambil baris, pastikan Status masih 'Pending'. Update Status='Rejected', Catatan_Admin=catatan. Return public._kpi_all_data(p_token).

e. public.kpi_get_kuota_cuti(p_token text, p_tahun int default null) returns jsonb
   - _kpi_require_session(p_token) tanpa batasan role.
   - p_tahun default tahun berjalan jika null.
   - Jika role Admin/Operator: kembalikan array objek { User_ID, Nama, Jatah, Terpakai, Sisa } untuk SEMUA karyawan aktif (Role='User'), Terpakai = SUM Jumlah_Hari Cuti Tahunan Approved tahun tsb per karyawan.
   - Jika role User: kembalikan HANYA objek untuk dirinya sendiri (1 objek atau array berisi 1 item, konsisten dengan bentuk admin supaya frontend mudah dipakai ulang).

======================================
BAGIAN B — UBAH 05_functions_data.sql (TAMBAHKAN DATA CUTI KE _kpi_all_data)
======================================
Tambahkan variabel v_cuti jsonb dan blok query baru (persis pola v_jobdesk dkk di atas) ke dalam public._kpi_all_data(p_token):
   select coalesce(jsonb_agg(
            jsonb_build_object(
              'Cuti_ID',          c."Cuti_ID",
              'User_ID',          c."User_ID",
              'Jenis',            c."Jenis",
              'Tanggal_Mulai',    to_char(c."Tanggal_Mulai", 'YYYY-MM-DD'),
              'Tanggal_Selesai',  to_char(c."Tanggal_Selesai", 'YYYY-MM-DD'),
              'Jumlah_Hari',      c."Jumlah_Hari",
              'Keterangan',       c."Keterangan",
              'Status',           c."Status",
              'Catatan_Admin',    c."Catatan_Admin"
            ) order by c."Tanggal_Mulai" desc, c."Cuti_ID"
          ), '[]'::jsonb)
     into v_cuti
   from public."Cuti" c
   where v_full_access or c."User_ID" = v_uid;
Tambahkan 'cuti', v_cuti ke jsonb_build_object hasil akhir fungsi ini. Berikan skrip "CREATE OR REPLACE FUNCTION" LENGKAP untuk _kpi_all_data dengan tambahan ini (jangan hanya potongan, karena ini fungsi yang sama dipakai banyak RPC lain lewat return public._kpi_all_data(p_token)).

======================================
BAGIAN C — UBAH 06_audit_log.sql
======================================
1. Tambahkan 'Cuti' ke dalam array tabel yang dipasangi trigger: foreach t in array array['Users','Jobdesk','Piket','Kehadiran','Seragam','Config','Cuti'] loop ...
2. Tambahkan 'Cuti_ID' ke daftar coalesce yang menentukan v_id di dalam fungsi log_activity(), sejajar dengan Task_ID/Schedule_ID/dst.
Berikan skrip migrasi tambahan terpisah (bukan menulis ulang seluruh 06_audit_log.sql) untuk DROP+CREATE ulang trigger Cuti dan CREATE OR REPLACE function log_activity() dengan tambahan ini.

======================================
BAGIAN D — shim-supabase_1.js
======================================
Tambahkan ke RPC_MAP:
   ajukanCuti:   { rpc: 'kpi_ajukan_cuti',   params: ['p_token', 'p_data'] },
   batalkanCuti: { rpc: 'kpi_batalkan_cuti', params: ['p_token', 'p_id'] },
   approveCuti:  { rpc: 'kpi_approve_cuti',  params: ['p_token', 'p_data'] },
   rejectCuti:   { rpc: 'kpi_reject_cuti',   params: ['p_token', 'p_data'] },
   getKuotaCuti: { rpc: 'kpi_get_kuota_cuti', params: ['p_token', 'p_tahun'] }

======================================
BAGIAN E — FRONTEND index_1.html
======================================
1. Sidebar: tambahkan <button id="navUserCuti" class="nav-btn ... user-only hidden" onclick="switchView('viewUserCuti', this)">Pengajuan Cuti</button> (ikon fa-solid fa-calendar-days atau fa-plane-departure), ditempatkan TEPAT SETELAH navUserHistory ("Riwayat Aktivitas"). Tambahkan <button id="navAdminCuti" class="nav-btn ... admin-only hidden" onclick="switchView('viewAdminCuti', this)">Persetujuan Cuti</button> (ikon sama), ditempatkan TEPAT SETELAH navDashboardPoin/navAdminDashboard ("Antrean Persetujuan") dan SEBELUM navAdminHistory ("Riwayat Kinerja"). Kelas admin-only SAJA (tanpa operator-only), sesuai keputusan hanya Admin yang menyetujui.

2. <section id="viewUserCuti" class="view-section hidden view-fade max-w-5xl mx-auto space-y-6">, berisi 3 card bergaya sama dengan card lain di proyek ini (rounded-2xl shadow-soft border border-wahdah-100):
   a. Card ringkas "Sisa Kuota Cuti Tahunan [tahun berjalan]": tampilkan Jatah/Terpakai/Sisa, diambil dari getKuotaCuti saat view dibuka.
   b. Card "Ajukan Cuti": form id="formAjukanCuti" dengan select Jenis Cuti (4 opsi), input date Tanggal Mulai & Tanggal Selesai, textarea Keterangan (placeholder contoh, batas 500 karakter, validasi 5 karakter minimal, tampilkan sisa karakter seperti pola textarea lain di proyek ini jika ada), tombol "Ajukan Cuti" (gaya tombol hijau wahdah). Tampilkan otomatis "Jumlah Hari" terhitung (read-only, update live saat tanggal berubah). Validasi client-side tanggal selesai >= mulai, dan untuk Cuti Tahunan beri peringatan jika melebihi sisa kuota (tapi validasi FINAL tetap di server).
   c. Card "Riwayat Pengajuan Cuti Saya": tabel kolom Jenis, Tanggal (Mulai - Selesai), Jumlah Hari, Keterangan, Status (badge: Pending=kuning/abu, Approved=hijau "Disetujui", Rejected=merah "Ditolak"), Catatan Admin (tampil hanya jika Rejected), Aksi (tombol "Batalkan", HANYA tampil jika Status='Pending', dengan konfirmasi Swal sebelum memanggil batalkanCuti). Filter sederhana: dropdown Status (Semua/Pending/Approved/Rejected) dan Tahun. Pagination mengikuti paginationState pola yang sudah ada (tambahkan entri baru, mis. paginationState.userCuti).

3. <section id="viewAdminCuti" class="view-section hidden view-fade max-w-6xl mx-auto space-y-6">, berisi 2-3 card:
   a. Card "Menunggu Persetujuan Cuti": tabel semua pengajuan Status='Pending' dari SEMUA karyawan, kolom Karyawan, Jenis, Tanggal (Mulai-Selesai), Jumlah Hari, Keterangan, Aksi berisi 2 tombol: "Setujui" (hijau, konfirmasi Swal sederhana lalu panggil approveCuti) dan "Tolak" (merah, Swal dengan textarea wajib diisi untuk Catatan_Admin, lalu panggil rejectCuti). Setelah aksi sukses, render ulang tabel ini dan render ulang card kuota (poin c) karena saldo kuota bisa berubah.
   b. Card "Riwayat Seluruh Cuti": semua pengajuan (semua status), filter Nama Karyawan/Jenis/Status/Tahun, kolom sama seperti tabel karyawan ditambah kolom Karyawan, TANPA kolom Aksi batal (hanya untuk melihat riwayat). Pagination mengikuti pola yang sudah ada.
   c. Card "Kuota Cuti Tahunan Karyawan [tahun berjalan]": tabel ringkas semua karyawan (Role='User') dengan kolom Karyawan, Jatah, Terpakai, Sisa, diambil dari getKuotaCuti. Boleh ditambahkan filter tahun sederhana (dropdown tahun, default tahun berjalan).

4. Routing: di switchView(), tambahkan pemuatan data saat viewId === 'viewUserCuti' (render riwayat + kuota) dan viewId === 'viewAdminCuti' (render antrean + riwayat + kuota). Di rerenderCurrentView(), tambahkan case untuk kedua view ini.

5. Semua teks dari data (Keterangan, Catatan_Admin, Nama) WAJIB lewat escapeHtml()/escJsAttr() mengikuti pola yang sudah dipakai di seluruh file ini. Gaya visual (warna wahdah, rounded-2xl, shadow-soft, badge) harus konsisten dengan halaman lain yang sudah ada -- jangan membuat gaya baru.

JANGAN UBAH
- Tabel, RPC, dan fungsi yang sudah ada (Jobdesk, Piket, Kehadiran, Seragam, Users, Kelola Karyawan) -- hanya _kpi_all_data dan 06_audit_log.sql yang disentuh, itu pun hanya DITAMBAHKAN, bukan diubah strukturnya.
- Pola keamanan "deny by default + RLS tanpa policy + akses hanya lewat RPC SECURITY DEFINER" yang sudah ada -- tabel Cuti baru HARUS mengikuti pola yang sama persis, bukan membuat policy RLS baru.

HASIL YANG SAYA MINTA
- File SQL baru 08_functions_cuti.sql (Bagian A) lengkap siap dijalankan, skrip migrasi terpisah untuk Bagian B (CREATE OR REPLACE _kpi_all_data lengkap) dan Bagian C (trigger + log_activity audit), potongan shim-supabase_1.js (Bagian D), dan kode frontend index_1.html (Bagian E) -- dengan penjelasan letak penempatan tiap bagian dan URUTAN menjalankan file SQL (mis. 08 dulu, baru migrasi _kpi_all_data, baru migrasi audit log).
- Checklist pengujian: (a) karyawan mengajukan Cuti Tahunan dalam batas kuota -> tersimpan Pending, muncul di riwayat sendiri dan di Antrean admin; (b) mengajukan melebihi sisa kuota Cuti Tahunan -> ditolak server dengan pesan jelas; (c) jenis Sakit/Izin/Lainnya tidak dibatasi kuota; (d) karyawan membatalkan pengajuan Pending miliknya -> hilang dari kedua tabel; (e) karyawan TIDAK bisa membatalkan pengajuan karyawan lain atau yang sudah diproses; (f) admin menyetujui -> status berubah Approved, kuota Terpakai bertambah, tombol Setujui/Tolak hilang dari Antrean; (g) admin menolak dengan catatan -> status Rejected, catatan tampil di riwayat karyawan; (h) Operator TIDAK bisa approve/reject (ditolak server meski mencoba panggil RPC langsung); (i) 2 pengajuan Cuti Tahunan disetujui berurutan yang totalnya melebihi kuota -> pengajuan kedua ditolak saat di-approve meskipun sempat lolos saat diajukan (karena validasi ulang di approve); (j) card Kuota Cuti Tahunan admin menampilkan angka yang benar untuk semua karyawan; (k) data Cuti ikut tercatat di Activity_Log (Admin bisa lihat lewat getActivityLog); (l) tidak ada error di console maupun di Supabase logs.
 * Skrip ini dijalankan DI DALAM project Google Apps Script yang sama
 * dengan code.gs (Extensions > Apps Script), supaya data lama dari
 * Spreadsheet bisa dipindahkan ke Supabase tanpa export/import CSV
 * manual dan tanpa kehilangan data.
 *
 * LANGKAH PEMAKAIAN:
 *   1. Isi SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY di bawah.
 *      >>> service_role key JANGAN ditaruh di frontend/index.html. <<<
 *   2. Jalankan verifyConnection() dulu -> pastikan tabel terbaca.
 *   3. Jalankan migrateAll() -> semua sheet dipindahkan (urutan otomatis:
 *      Users lebih dulu supaya foreign key tidak gagal).
 *   4. Jalankan verifyMigration() -> bandingkan jumlah baris Sheets vs
 *      Supabase. Harus sama.
 *   5. (Opsional) set REUPLOAD_PHOTOS = true lalu jalankan
 *      migratePiketPhotos() untuk memindahkan foto dari Google Drive ke
 *      Supabase Storage.
 *
 * SIFAT SKRIP: idempoten (memakai UPSERT berdasarkan primary key), jadi
 * aman dijalankan berulang kali. Tidak pernah menghapus data di Supabase.
 * =====================================================================
 */

// >>> WAJIB DIISI <<<
var SUPABASE_URL = "https://nwojyzeftbotqeqqldbs.supabase.co"; // tanpa garis miring di akhir
var SUPABASE_SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im53b2p5emVmdGJvdHFlcXFsZGJzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk1OTI1NDAsImV4cCI6MjEwNTE2ODU0MH0.5TPe3O8VPLCcnr-c1-av2pIp1ipoaSEnybzUTx50H1k"; // Settings > API > service_role

// Opsi
var REUPLOAD_PHOTOS = false; // true = foto Drive dipindah ke Supabase Storage
var STORAGE_BUCKET = "piket-bukti";
var BATCH_SIZE = 200; // jumlah baris per request

// =====================================================================
// Helper umum
// =====================================================================

function _sbHeaders(extra) {
  var headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (extra) {
    Object.keys(extra).forEach(function (k) {
      headers[k] = extra[k];
    });
  }
  return headers;
}

function _sbUrl(pathAndQuery) {
  return SUPABASE_URL.replace(/\/+$/, "") + pathAndQuery;
}

/** Panggil REST Supabase. Melempar error berisi pesan dari server. */
function sbFetch(pathAndQuery, method, payload, extraHeaders) {
  var options = {
    method: method || "GET",
    headers: _sbHeaders(extraHeaders),
    muteHttpExceptions: true,
  };
  if (payload !== undefined && payload !== null) {
    options.payload = JSON.stringify(payload);
  }

  var res = UrlFetchApp.fetch(_sbUrl(pathAndQuery), options);
  var code = res.getResponseCode();
  var text = res.getContentText();
  var parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    parsed = null;
  }

  if (code < 200 || code >= 300) {
    var msg =
      (parsed && (parsed.message || parsed.hint || parsed.details)) || text;
    throw new Error("Supabase " + code + " pada " + pathAndQuery + ": " + msg);
  }
  return parsed;
}

/** UPSERT massal: POST + Prefer: resolution=merge-duplicates (on_conflict). */
function sbUpsert(table, rows, onConflict) {
  if (!rows || rows.length === 0) return 0;
  var total = 0;

  for (var i = 0; i < rows.length; i += BATCH_SIZE) {
    var chunk = rows.slice(i, i + BATCH_SIZE);
    var query =
      "/rest/v1/" +
      encodeURIComponent(table) +
      (onConflict ? "?on_conflict=" + encodeURIComponent(onConflict) : "");
    sbFetch(query, "POST", chunk, {
      Prefer: "resolution=merge-duplicates,return=minimal",
    });
    total += chunk.length;
    Logger.log(
      "  " + table + ": " + total + "/" + rows.length + " baris terkirim",
    );
  }
  return total;
}

/** Hitung jumlah baris di sebuah tabel Supabase (dari header Content-Range). */
function sbCount(table) {
  var res = UrlFetchApp.fetch(
    _sbUrl("/rest/v1/" + encodeURIComponent(table) + "?select=*&limit=1"),
    {
      method: "GET",
      headers: _sbHeaders({ Prefer: "count=exact", Range: "0-0" }),
      muteHttpExceptions: true,
    },
  );
  var allHeaders = res.getHeaders();
  var range = allHeaders["Content-Range"] || allHeaders["content-range"];
  if (!range) return -1;
  var parts = String(range).split("/");
  return parts.length === 2 ? Number(parts[1]) : -1;
}

// =====================================================================
// Baca data dari Spreadsheet
// =====================================================================

function _sheetObjects(sheetName) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    Logger.log('Sheet "' + sheetName + '" tidak ditemukan - dilewati.');
    return [];
  }
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  var headers = data[0];
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      var value = data[i][j];
      if (value instanceof Date) {
        value = Utilities.formatDate(
          value,
          Session.getScriptTimeZone(),
          "yyyy-MM-dd",
        );
      }
      obj[String(headers[j])] = value;
    }
    rows.push(obj);
  }
  return rows;
}

/** 'YYYY-MM' dari Date / 'YYYY-MM-DD' / 'YYYY-MM'. */
function _normBulan(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM");
  }
  var m = String(value == null ? "" : value)
    .trim()
    .match(/^(\d{4}-\d{2})/);
  return m ? m[1] : "";
}

/** 'YYYY-MM-DD' dari Date / string apa pun. */
function _normTanggal(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(
      value,
      Session.getScriptTimeZone(),
      "yyyy-MM-dd",
    );
  }
  var s = String(value == null ? "" : value).trim();
  var m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

function _text(value, maxLen) {
  var s = String(value == null ? "" : value).trim();
  if (maxLen && s.length > maxLen) s = s.substring(0, maxLen);
  return s;
}

function _num(value) {
  var n = Number(value);
  return isNaN(n) ? 0 : n;
}

function _nullable(value) {
  var s = _text(value);
  return s === "" ? null : s;
}

// =====================================================================
// Konversi + impor per tabel
// =====================================================================

function importUsers() {
  var rows = _sheetObjects("Users")
    .map(function (r) {
      return {
        User_ID: _text(r.User_ID, 200).toLowerCase(),
        Nama: _text(r.Nama, 100),
        Role: _text(r.Role, 20) || "User",
        // PIN sengaja dikirim APA ADANYA. Hash lama (sha256v2$ / sha256$)
        // tetap valid karena algoritmanya identik dengan _kpi_hash_pin().
        PIN: _nullable(r.PIN),
        is_active: true,
      };
    })
    .filter(function (r) {
      return r["User_ID"] !== "" && r["Nama"] !== "";
    });

  return sbUpsert("Users", rows, "User_ID");
}

function importJobdesk() {
  var rows = _sheetObjects("Jobdesk")
    .map(function (r) {
      return {
        Task_ID: _text(r.Task_ID, 100),
        User_ID: _text(r.User_ID, 200).toLowerCase(),
        Tanggal: _normTanggal(r.Tanggal) || null,
        Deskripsi_Tugas: _text(r.Deskripsi_Tugas, 500),
        Status: _text(r.Status, 20) === "Approved" ? "Approved" : "Pending",
        Poin: _num(r.Poin),
        Status_Kerja:
          _text(r.Status_Kerja, 20) === "Selesai" ? "Selesai" : "Belum Selesai",
      };
    })
    .filter(function (r) {
      return (
        r["Task_ID"] !== "" &&
        r["User_ID"] !== "" &&
        r["Deskripsi_Tugas"].length >= 10
      );
    });

  return sbUpsert("Jobdesk", rows, "Task_ID");
}

function importPiket() {
  var rows = _sheetObjects("Piket")
    .map(function (r) {
      return {
        Schedule_ID: _text(r.Schedule_ID, 100),
        User_ID: _text(r.User_ID, 200).toLowerCase(),
        Tanggal: _normTanggal(r.Tanggal) || null,
        Jenis_Piket: _text(r.Jenis_Piket, 100),
        Status: _text(r.Status, 20) === "Approved" ? "Approved" : "Pending",
        Poin: _num(r.Poin),
        Status_Kerja:
          _text(r.Status_Kerja, 20) === "Selesai" ? "Selesai" : "Belum Selesai",
        Catatan_Admin: _nullable(r.Catatan_Admin),
      };
    })
    .filter(function (r) {
      return (
        r["Schedule_ID"] !== "" &&
        r["User_ID"] !== "" &&
        r["Jenis_Piket"] !== ""
      );
    });

  return sbUpsert("Piket", rows, "Schedule_ID");
}

function importKehadiran() {
  var rows = _sheetObjects("Kehadiran")
    .map(function (r) {
      return {
        Kehadiran_ID:
          _text(r.Kehadiran_ID, 100) || "KHD-" + Utilities.getUuid(),
        User_ID: _text(r.User_ID, 200).toLowerCase(),
        Bulan: _normBulan(r.Bulan),
        Nilai: _num(r.Nilai),
      };
    })
    .filter(function (r) {
      return r["User_ID"] !== "" && /^\d{4}-\d{2}$/.test(r["Bulan"]);
    });

  return sbUpsert("Kehadiran", rows, "User_ID,Bulan");
}

function importSeragam() {
  var rows = _sheetObjects("Seragam")
    .map(function (r) {
      return {
        Seragam_ID: _text(r.Seragam_ID, 100) || "SRG-" + Utilities.getUuid(),
        User_ID: _text(r.User_ID, 200).toLowerCase(),
        Tanggal: _normTanggal(r.Tanggal) || null,
        Nilai: _num(r.Nilai),
      };
    })
    .filter(function (r) {
      return r["User_ID"] !== "" && r["Tanggal"];
    });

  return sbUpsert("Seragam", rows, "User_ID,Tanggal");
}

function importConfig() {
  var rows = _sheetObjects("Config")
    .map(function (r) {
      return { Key: _text(r.Key, 100), Value: _text(r.Value, 500) };
    })
    .filter(function (r) {
      return r["Key"] !== "";
    });

  return sbUpsert("Config", rows, "Key");
}

// =====================================================================
// Orkestrasi & verifikasi
// =====================================================================

/** Cek koneksi & keberadaan seluruh tabel. Jalankan ini lebih dulu. */
function verifyConnection() {
  var tables = ["Users", "Jobdesk", "Piket", "Kehadiran", "Seragam", "Config"];
  var lines = ["Cek koneksi ke " + SUPABASE_URL];
  tables.forEach(function (t) {
    try {
      lines.push("  OK    " + t + " -> " + sbCount(t) + " baris");
    } catch (e) {
      lines.push("  GAGAL " + t + " -> " + e.message);
    }
  });
  var report = lines.join("\n");
  Logger.log(report);
  return report;
}

/**
 * Pindahkan SEMUA data dari Spreadsheet ke Supabase.
 * Urutan penting: Users lebih dulu (foreign key), lalu Jobdesk/Piket,
 * terakhir Kehadiran/Seragam/Config.
 */
function migrateAll() {
  var results = {};
  var steps = [
    ["Users", importUsers],
    ["Jobdesk", importJobdesk],
    ["Piket", importPiket],
    ["Kehadiran", importKehadiran],
    ["Seragam", importSeragam],
    ["Config", importConfig],
  ];

  Logger.log("=== MIGRASI SHEETS -> SUPABASE DIMULAI ===");
  steps.forEach(function (step) {
    var name = step[0];
    var fn = step[1];
    try {
      var count = fn();
      results[name] = count + " baris";
      Logger.log("[OK] " + name + ": " + count + " baris");
    } catch (e) {
      results[name] = "GAGAL: " + e.message;
      Logger.log("[GAGAL] " + name + ": " + e.message);
    }
  });
  Logger.log("=== SELESAI ===");
  Logger.log(JSON.stringify(results, null, 2));
  return results;
}

/**
 * Bandingkan jumlah baris Spreadsheet vs Supabase untuk tiap tabel.
 * Jalankan setelah migrateAll(); semua angka harus sama.
 */
function verifyMigration() {
  var tables = ["Users", "Jobdesk", "Piket", "Kehadiran", "Seragam", "Config"];
  var lines = ["Perbandingan jumlah baris (Sheets vs Supabase):"];
  var allMatch = true;

  tables.forEach(function (t) {
    var local = _sheetObjects(t).length;
    var remote = -1;
    try {
      remote = sbCount(t);
    } catch (e) {
      remote = -1;
    }
    var match = local === remote;
    if (!match) allMatch = false;
    lines.push(
      "  " + (match ? "OK   " : "BEDA ") + t + ": " + local + " vs " + remote,
    );
  });

  lines.push(
    allMatch
      ? "Semua tabel COCOK. Migrasi data selesai."
      : "Ada tabel yang jumlahnya BEDA - periksa Logger di migrateAll().",
  );
  var report = lines.join("\n");
  Logger.log(report);
  return report;
}

// =====================================================================
// Opsional: pindahkan foto bukti dari Google Drive ke Supabase Storage
// =====================================================================

/** Unggah satu Blob ke Storage (memakai service_role). */
function sbUploadObject(objectPath, blob, contentType) {
  var res = UrlFetchApp.fetch(
    _sbUrl("/storage/v1/object/" + STORAGE_BUCKET + "/" + objectPath),
    {
      method: "POST",
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type":
          contentType || blob.getContentType() || "application/octet-stream",
        "x-upsert": "true",
      },
      payload: blob,
      muteHttpExceptions: true,
    },
  );
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error(
      "Upload Storage gagal (" + code + "): " + res.getContentText(),
    );
  }
  return true;
}

/**
 * Untuk setiap baris Piket yang masih menunjuk foto Google Drive:
 *   1. baca file dari Drive,
 *   2. unggah ke Storage (path 'piket/<user>/<nama file>'),
 *   3. update Bukti_Foto_URL + Bukti_Foto_Path di Supabase.
 * Foto Drive TIDAK dihapus, jadi masih bisa dipakai sebagai cadangan.
 * Aktifkan lebih dulu: REUPLOAD_PHOTOS = true
 */
function migratePiketPhotos() {
  if (!REUPLOAD_PHOTOS) {
    return "REUPLOAD_PHOTOS masih false. Set true dulu bila ingin memindahkan foto ke Storage.";
  }

  var rows = sbFetch(
    "/rest/v1/Piket?select=Schedule_ID,User_ID,Bukti_Foto_URL&limit=10000",
    "GET",
  );
  var moved = 0,
    skipped = 0,
    failed = 0;

  rows.forEach(function (row) {
    var url = String(row["Bukti_Foto_URL"] || "");
    if (
      url.indexOf("drive.google.com") === -1 &&
      url.indexOf("docs.google.com") === -1
    ) {
      skipped++;
      return;
    }

    var match = url.match(/[-\w]{25,}/); // Google Drive file ID
    if (!match) {
      skipped++;
      return;
    }

    try {
      var blob = DriveApp.getFileById(match[0]).getBlob();
      var ext = (blob.getName().split(".").pop() || "jpg").toLowerCase();
      var safeUser =
        String(row["User_ID"])
          .split("@")[0]
          .replace(/[^a-zA-Z0-9]/g, "") || "user";
      var objectPath =
        "piket/" +
        safeUser +
        "/" +
        Date.now() +
        "_" +
        match[0].slice(0, 8) +
        "." +
        ext;

      sbUploadObject(objectPath, blob);
      var publicUrl =
        SUPABASE_URL.replace(/\/+$/, "") +
        "/storage/v1/object/public/" +
        STORAGE_BUCKET +
        "/" +
        objectPath;

      sbFetch(
        "/rest/v1/Piket?Schedule_ID=eq." +
          encodeURIComponent(row["Schedule_ID"]),
        "PATCH",
        { Bukti_Foto_URL: publicUrl, Bukti_Foto_Path: objectPath },
      );

      moved++;
      Logger.log("Foto " + row["Schedule_ID"] + " -> " + objectPath);
    } catch (e) {
      failed++;
      Logger.log("GAGAL foto " + row["Schedule_ID"] + ": " + e.message);
    }
  });

  var report =
    "Foto dipindahkan: " +
    moved +
    ", dilewati: " +
    skipped +
    ", gagal: " +
    failed +
    ".";
  Logger.log(report);
  return report;
}

// =====================================================================
// Setelah migrasi: samakan URL Supabase di tabel Config
// =====================================================================
/**
 * Menulis Config 'supabase_url' supaya kpi_save_piket() bisa menyusun
 * Bukti_Foto_URL sendiri saat hanya fotoPath yang dikirim.
 * Jalankan sekali setelah migrateAll().
 */
function setSupabaseUrlConfig() {
  var url = SUPABASE_URL.replace(/\/+$/, "");
  sbFetch(
    "/rest/v1/Config?on_conflict=Key",
    "POST",
    [
      { Key: "supabase_url", Value: url },
      { Key: "storage_bucket_piket", Value: STORAGE_BUCKET },
    ],
    { Prefer: "resolution=merge-duplicates,return=minimal" },
  );

  var report =
    "Config supabase_url = " +
    url +
    " dan storage_bucket_piket = " +
    STORAGE_BUCKET;
  Logger.log(report);
  return report;
}
