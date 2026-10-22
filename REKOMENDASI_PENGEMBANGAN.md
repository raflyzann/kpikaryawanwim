# Rekomendasi Pengembangan — KPI Karyawan Wahdah Islamiyah Makassar

Dokumen ini berisi hasil review arsitektur `code.gs` (backend Google Apps Script) dan
`index.html` (frontend GitHub Pages), lalu rekomendasi pengembangan yang diurutkan
berdasarkan prioritas.

---

## Ringkasan Arsitektur Saat Ini

| Bagian | Teknologi | Peran |
|--------|-----------|-------|
| Frontend | `index.html` (Tailwind CDN, Chart.js, SweetAlert2, Font Awesome) | UI, routing view, seluruh kalkulasi poin/leaderboard |
| Backend | `code.gs` (doPost + `API_WHITELIST`) | API, autentikasi, CRUD Google Sheets |
| Database | Google Sheets (Users, Jobdesk, Piket, Kehadiran, Seragam, Config) | Penyimpanan |
| Storage | Google Drive (folder `Kinerja_Karyawan_Piket_Uploads`) | Bukti foto piket |

**Poin kuat yang sudah bagus:**
- PIN tidak pernah dikirim ke client; login 100% divalidasi di server.
- Token sesi (`CacheService`) + `API_WHITELIST` mencegah pemanggilan fungsi sembarangan.
- `LockService` (`_withLock`) mencegah race condition saat tulis bersamaan.
- Otorisasi per-role di server (`_requireSession(token, role)`), bukan hanya disembunyikan di UI.
- `escapeHtml()` dipakai untuk mencegah XSS pada input user.
- Cache `getAllData()` 30 detik + invalidasi otomatis sebelum aksi tulis.

---

## ✅ SUDAH DIIMPLEMENTASI (Putaran Revisi Ini)

Perubahan berikut sudah **diterapkan langsung** ke `code.gs` dan `index.html`.
Kedua file sudah lolos pemeriksaan sintaks (`node --check`).

### Backend (`code.gs`)
| # | Perubahan | Keterangan |
|---|-----------|------------|
| 1.2 | **Hash PIN (SHA-256 + salt)** | `_hashPin()`, `_isHashedPin()`, `_pinMatches()`. PIN kini disimpan sebagai `sha256$<hex>` (prefiks mencegah Sheets mengubahnya jadi angka). |
| 1.2 | **Migrasi transparan** | `_upgradePinToHash()` — PIN lama yang masih teks biasa otomatis diubah jadi hash saat user berhasil login. Tidak perlu migrasi manual. |
| 1.3 | **Rate limit login** | Maks `MAX_LOGIN_ATTEMPTS` (5) percobaan gagal per email, dikunci `LOGIN_LOCKOUT_SECONDS` (5 menit). |
| 1.1 | **`resetPin()` hanya untuk Admin** | Sekarang `resetPin(token, email, pinBaru)` + `_requireSession(token, 'Admin')`. |
| — | **Fungsi baru `changePin()`** | Ganti PIN sendiri (wajib verifikasi PIN lama), di-whitelist sebagai `changePin`. |
| 1.4 | **`getAllData()` disaring per-role** | Karyawan biasa hanya menerima data miliknya; Admin/Operator tetap menerima seluruh data. Data mentah di-cache server-side lewat `_getFullDataCached()` sehingga performa tetap terjaga & tidak bocor ke client. |
| 2.4 | **`uploadPiket()` tidak lagi menelan error** | Jika unggah foto ke Drive gagal, fungsi melempar error (sebelumnya laporan tetap tersimpan dengan `fileUrl = '#'`). |

### Frontend (`index.html`)
| # | Perubahan | Keterangan |
|---|-----------|------------|
| 3.4 | **Penanganan "sesi habis" terpusat** | `handleSessionExpired()` dipanggil otomatis dari shim; user diarahkan ke halaman login + notifikasi, bukan pesan error generik. Plus helper `handleApiError()`. |
| 3.5 | **Konfigurasi terpusat `APP_CONFIG`** | Bobot persentase (50/30/20) & poin seragam (2/0) kini didefinisikan satu kali dan dipakai di `updateUserPoints()`, `submitSeragam()`, dan `renderLeaderboardPersentase()`. |
| 1.1 | **Halaman "Lupa PIN" jadi informatif** | Form self-service dihapus; user diarahkan menghubungi Admin (`showForgotPinInfo()`). |
| 1.1 | **Menu baru Admin: "Reset PIN Karyawan"** | View `viewAdminResetPin` + `populateAdminResetPinDropdown()` + `handleAdminResetPin()` memanggil `resetPin(token, ...)`. Termasuk panel "Ganti PIN Saya". |
| — | **Tombol "Ganti PIN" di sidebar** | `btnChangePin` + dialog `openChangePinDialog()` → `changePin(token, ...)`, tersedia untuk semua role yang login. |
| 5.2 | **Aksesibilitas** | `aria-label` ditambahkan pada tombol ikon (hamburger, refresh, logout, ganti PIN). |
| 3.3 | **Kode mati dibersihkan** | `setResetPinButtonProcessing()` yang tidak lagi terpakai dihapus. |
| **Baru** | **"Ingat login" (sesi persisten)** | Token + identitas user disimpan di `localStorage` (`saveStoredSession`) dan **SELALU divalidasi ulang ke server** saat halaman dibuka (`loadData()` → `getAllData`). Kalau masih valid → langsung masuk dashboard tanpa login ulang; kalau kedaluwarsa → kembali ke halaman login. Dihapus otomatis saat Logout (`clearStoredSession`) maupun saat sesi berakhir (`handleSessionExpired`). |
| **Baru** | **Masa berlaku sesi diperpanjang** | `SESSION_TTL_SECONDS` di `code.gs` diubah dari 6 jam → **30 hari** agar "ingat login" benar-benar terasa. Ubah kembali ke `(6 * 60 * 60)` bila ingin lebih ketat. |

### ⚠️ Catatan penting saat deploy
1. **Wajib deploy ulang** Apps Script (`Deploy > Manage deployments > Edit > Version: New version`) agar perubahan `code.gs` aktif.
2. **Tidak ada scope OAuth baru** yang diminta (hash PIN memakai `Utilities.computeDigest` bawaan), jadi deployment lama tidak perlu re-authorize.
3. **PIN default di `setupDatabase()`** (`123456`) sengaja tetap teks biasa; akan otomatis berubah menjadi hash begitu user tersebut login pertama kali.
4. **Setelah deploy, coba login** dengan akun lama untuk memastikan migrasi hash berjalan, lalu cek kolom `PIN` di sheet `Users` sudah berisi `sha256$...`.

### ⏭️ Belum dikerjakan (usulan lanjutan)
Item berikut masih terbuka karena berskala refactor besar / butuh keputusan bisnis:
- **3.1** Memecah `index.html` (±4.000 baris) menjadi modul `/js/*.js`.
- **3.3** Menghapus shim `google.script.run` dan menggantinya penuh dengan `api()` berbasis Promise.
- **2.1 / 2.3** Mengurangi payload tiap aksi tulis (delta response) & memindahkan agregasi leaderboard ke server.
- **Prioritas 4** Audit log, soft delete, export Excel/PDF, notifikasi email, PWA, lock periode bulanan.
- **1.5** Rate limit khusus `registerUser`.

---

## 🔴 PRIORITAS 1 — KEAMANAN (harus segera)

### 1.1 `resetPin()` tanpa verifikasi apa pun — lubang keamanan besar
Saat ini siapa pun yang tahu email karyawan bisa mengganti PIN-nya:

```js
// code.gs — SEKARANG: siapa pun bisa reset PIN hanya dengan tahu email
function resetPin(email, pinBaru) { ... }
```

Rekomendasi (pilih salah satu):
- **Opsi A (paling sederhana):** reset PIN hanya boleh oleh Admin. Tambahkan token & role:
  ```js
  function resetPin(token, email, pinBaru) {
    _requireSession(token, 'Admin'); // hanya admin
    // ... sisa kode sama
  }
  ```
  Lalu di `API_WHITELIST` tetap terdaftar, tapi frontend halaman "Lupa PIN" diganti menjadi
  instruksi "Hubungi Admin untuk reset PIN".
- **Opsi B (self-service aman):** kirim OTP/kode verifikasi ke email karyawan memakai
  `MailApp.sendEmail()` / `GmailApp`, baru izinkan reset. Simpan kode OTP di `CacheService`
  dengan TTL 5–10 menit dan batasi percobaan.

### 1.2 PIN disimpan sebagai teks biasa di sheet `Users`
Siapa pun yang punya akses spreadsheet bisa membaca semua PIN.

Rekomendasi: simpan **hash** PIN, bukan PIN mentah. GAS punya `Utilities.computeDigest`:
```js
function _hashPin(pin) {
  const salt = 'WIM-KPI-V1'; // simpan salt di Config kalau ingin lebih aman
  const raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, pin + salt, Utilities.Charset.UTF_8
  );
  return raw.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}
```
- Saat `registerUser`: simpan `_hashPin(pin)`.
- Saat `login`: bandingkan `String(u.PIN) === _hashPin(pin)`.
- Sediakan fungsi migrasi sekali-jalan untuk meng-hash PIN lama yang masih polos.

### 1.3 Tidak ada pembatasan percobaan login (brute force)
PIN hanya 6 digit (10^6 kombinasi). Tanpa rate limit, bisa dicoba otomatis.

Rekomendasi: hitung percobaan gagal per email/IP di `CacheService`:
```js
function login(email, pin) {
  const cache = CacheService.getScriptCache();
  const key = 'login_fail_' + email;
  const fails = Number(cache.get(key) || 0);
  if (fails >= 5) {
    return { error: 'Terlalu banyak percobaan. Coba lagi dalam 5 menit.' };
  }
  // ... validasi
  if (!user) {
    cache.put(key, String(fails + 1), 300); // 5 menit
    return { error: 'Email atau PIN salah.' };
  }
  cache.remove(key); // reset saat sukses
  // ...
}
```

### 1.4 `getAllData()` mengirim SEMUA data ke SEMUA role
Karyawan biasa menerima seluruh `jobdesk` + `piket` milik karyawan lain, padahal
di UI hanya ditampilkan sebagian. Ini kebocoran data.

Rekomendasi: filter di server berdasarkan sesi:
```js
function getAllData(token) {
  const session = _requireSession(token);
  const isAdminLike = session.role === 'Admin' || session.role === 'Operator';
  const jobdesk = getSheetDataAsObjects('Jobdesk');
  const piket   = getSheetDataAsObjects('Piket');
  return {
    users: isAdminLike ? getUsersPublic() : getUsersPublic(), // biasanya tetap perlu daftar nama
    jobdesk: isAdminLike ? jobdesk : jobdesk.filter(d => d.User_ID === session.userId),
    piket:   isAdminLike ? piket   : piket.filter(p => p.User_ID === session.userId),
    kehadiran: isAdminLike ? getKehadiran() : getKehadiran().filter(k => k.User_ID === session.userId),
    seragam:   isAdminLike ? getSeragam()   : getSeragam().filter(s => s.User_ID === session.userId)
  };
}
```
Catatan: karena cache `getAllData()` bersifat global, cache per-user perlu memakai key
yang menyertakan `session.userId`, atau cache hanya untuk admin.

### 1.5 Endpoint publik bisa memicu spam data
`registerUser` terbuka tanpa batas — bisa dibuat ribuan akun palsu.
Rekomendasi: tambahkan rate limit per request (mis. berbasis `CacheService`) dan/atau
batasi domain email (`@wahdah...`) kalau memang karyawan internal.

---

## 🟠 PRIORITAS 2 — PERFORMA & SKALABILITAS

### 2.1 Seluruh sheet dibaca & dikirim ulang setiap aksi tulis
Setiap fungsi tulis diakhiri `return getAllData(token)`. Artinya 1 kali klik = baca
seluruh sheet + kirim seluruh JSON. Ketika data bertambah, ini melambat drastis.

Rekomendasi:
- Pisahkan respons: fungsi tulis cukup mengembalikan `{ ok: true }` lalu frontend
  memanggil `getAllData` sekali saja.
- **Lebih baik:** kembalikan hanya baris yang berubah (delta), frontend update `db` lokal.
- Untuk tabel besar, aktifkan pagination **di server** (`getJobdeskPage(page, size)`).

### 2.2 `getAllData()` global cache 30 detik mengunci kesegaran multi-user
Sudah dibahas di 1.4 — perlu cache per-user atau cache khusus admin.

### 2.3 Kalkulasi leaderboard/filter/pagination seluruhnya di client
Semua logika ada di `index.html` (client). Di perangkat karyawan yang lambat, ini berat.
Rekomendasi jangka menengah: pindahkan agregasi poin ke server (satu fungsi
`getLeaderboard(periode)`), atau precompute ke sheet `Ringkasan` via trigger harian.

### 2.4 `uploadPiket` menelan error upload tanpa jejak
```js
} catch (e) { console.error("Upload Error: ", e); } // fileUrl tetap '#'
```
Laporan tetap masuk walau foto gagal diunggah. Rekomendasi: lempar error agar user tahu
foto gagal diunggah, atau tandai status `Foto_Gagal` yang terlihat admin.

---

## 🟡 PRIORITAS 3 — KUALITAS KODE & MAINTAINABILITY

### 3.1 `index.html` 4.010 baris dalam satu file
Sulit dirawat, di-diff, dan berisiko konflik.
Rekomendasi: pecah menjadi modul (bisa tanpa build step, pakai `<script type="module">`):
```
/js/api.js        -> shim google.script.run + APPS_SCRIPT_URL
/js/state.js      -> db, currentUser, sessionToken, paginationState
/js/utils.js      -> escapeHtml, formatTugasDeskripsi, format tanggal
/js/views/*.js    -> render per view (user, admin, leaderboard)
/js/main.js       -> init, event binding
```
Tambahkan `eslint` + `prettier` agar konsisten.

### 3.2 Bug potensial pada shim `google.script.run` (handler bersifat shared)
Di `createRunner()` hanya dipanggil **sekali**, sehingga `successHandler`/`failureHandler`
adalah variabel bersama. Jika dua request async berjalan berbarengan, handler bisa tertukar.
Rekomendasi: buat state handler **per-panggilan** dan hindari reliance pada urutan reset:
```js
return function (...args) {
  const onSuccess = successHandler;
  const onFailure = failureHandler;
  successHandler = null; failureHandler = null;
  callAppsScript(String(prop), args)
    .then(data => data && data.ok ? onSuccess && onSuccess(data.result)
                                  : onFailure && onFailure({ message: data && data.error }))
    .catch(err => onFailure && onFailure({ message: 'Tidak dapat menghubungi server: ' + err.message }));
  return runner;
};
```
(Pola ini sudah benar, pastikan tidak ada jalur di mana handler tidak di-reset, mis. saat
sukses tanpa `onSuccess`.) Lebih aman lagi: karena `api()` baru akan memanggil langsung
`fetch` dan mengembalikan Promise, hilangkan shim sepenuhnya.

### 3.3 Ganti shim `google.script.run` dengan API berbasis Promise
Shim menambah kompleksitas. Rekomendasi menormalkan semua panggilan jadi:
```js
async function api(fn, ...args) {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ fn, args })
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error);
  return data.result;
}
// pemakaian:
const res = await api('approveTask', sessionToken, {...});
```
Ini menghapus ratusan baris callback & risiko handler tumpang tindih.

### 3.4 Tangani "sesi habis" secara global
Saat ini setiap `.catch` menampilkan pesan error terpisah. Jika token kedaluwarsa
(>6 jam), semua aksi gagal. Rekomendasi: deteksi pesan `'Sesi habis'` di satu tempat lalu
arahkan otomatis ke halaman login + Swal "Sesi berakhir, silakan login ulang".
```js
function handleApiError(err) {
  if (/Sesi (habis|tidak)/i.test(err.message)) {
    sessionToken = null; currentUser = null;
    Swal.fire('Sesi Berakhir', 'Silakan login ulang.', 'warning')
        .then(() => switchView('viewLogin'));
    return;
  }
  Swal.fire('Error', err.message, 'error');
}
```

### 3.5 Konfigurasi tidak terpusat
`APPS_SCRIPT_URL`, bobot persentase (50/30/20), poin seragam (2), dan opsi area piket
di-hardcode di HTML. Pindahkan ke satu objek konfigurasi / endpoint `getConfig` dari sheet
`Config` agar perubahan tidak perlu edit file.

---

## 🟢 PRIORITAS 4 — FITUR (nilai tambah)

1. **Audit log / riwayat perubahan** — siapa mengubah poin/status apa dan kapan. Simpan
   di sheet `Log`. Penting untuk akuntabilitas KPI.
2. **Soft delete + restore** — daripada `deleteRow` permanen, tandai `Is_Deleted` supaya
   bisa dipulihkan dan tetap ada jejak.
3. **Export Excel/CSV & cetak laporan PDF** — kebutuhan umum pelaporan KPI bulanan
   (bisa pakai `Utilities.newBlob` + `MailApp` untuk kirim otomatis).
4. **Notifikasi email/WhatsApp** — saat laporan disetujui/ditolak, atau rekap mingguan
   ke admin (`MailApp.sendEmail` + trigger `ScriptApp.newTrigger`).
5. **PWA (Progressive Web App)** — tambahkan `manifest.json` + service worker agar bisa
   dipasang di HP karyawan dan tahan sinyal lemah (offline read-only cache).
6. **Periode/penilaian bulanan** — banyak fitur KPI butuh "lock periode" (bulan yang sudah
   ditutup tidak bisa diubah) dan arsip per periode.
7. **Ganti PIN mandiri setelah login** — fitur standar yang saat ini belum ada.
8. **Multi-bahasa / istilah** dan **dark mode** (opsional).

---

## 🔵 PRIORITAS 5 — UX, AKSESIBILITAS & TOOLING

1. **Tailwind CDN bukan untuk produksi** — CDN `https://cdn.tailwindcss.com` menghasilkan
   bundle besar & memproses CSS di browser. Untuk produksi, build CSS Tailwind (.css statis)
   agar halaman jauh lebih cepat. Ikon (Font Awesome) juga bisa di-subset.
2. **Aksesibilitas** — tambah `aria-label` pada tombol ikon saja (refresh, hamburger, logout),
   pastikan kontras warna teks `text-wahdah-300` pada latar gelap memadai, dan label form
   terhubung `<label for>`.
3. **Loading state konsisten** — beberapa tombol sudah punya spinner, jadikan helper tunggal
   `withButtonLoading(btn, fn)`.
4. **Validasi form** — tampilkan pesan inline, bukan hanya `required` bawaan browser.
5. **Konfirmasi berbahaya** — pastikan semua aksi hapus massal pakai `Swal.fire` konfirmasi
   dengan jumlah item yang akan dihapus.
6. **Indikator versi aplikasi** di footer/sidebar, memudahkan pelacakan rilis.
7. **Error monitoring** — kirim error frontend ke Google Sheets/log (`window.onerror`) agar
   masalah user lapangan terdeteksi.

---

## 📋 Peta Jalan (Roadmap) yang Disarankan

| Tahap | Fokus | Item |
|-------|-------|------|
| **Sprint 1** | Keamanan kritis | 1.1 reset PIN, 1.2 hash PIN, 1.3 rate limit login, 1.4 filter data per-role |
| **Sprint 2** | Arsitektur FE | 3.3 ganti shim → `api()`, 3.4 handler sesi global, 3.1 pecah file, 3.5 konfigurasi |
| **Sprint 3** | Performa | 2.1 delta response / stop full reload, 2.3 agregasi di server, 2.2 cache per-user |
| **Sprint 4** | Fitur | Audit log, soft delete, export PDF/Excel, notifikasi email |
| **Sprint 5** | Polish | Build Tailwind produksi, PWA, aksesibilitas, monitoring |

---

## Contoh Perbaikan Cepat (Quick Wins, < 1 jam masing-masing)

1. Hash PIN + migrasi (1.2).
2. Rate limit login (1.3).
3. Batasi `resetPin` ke Admin (1.1 Opsi A).
4. Helper global `handleApiError` untuk sesi habis (3.4).
5. Lempar error saat upload foto gagal (2.4).

---

*Dokumen ini dihasilkan dari review langsung `code.gs` (1.141 baris) dan `index.html`
(4.010 baris). Semua referensi fungsi memakai nama asli pada kode Anda.*