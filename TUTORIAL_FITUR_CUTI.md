# Panduan & Tutorial Lengkap Penerapan Fitur Cuti (KPI Karyawan Wahdah Islamiyah Makassar)

Dokumen ini memandu langkah demi langkah penerapan, aktivasi, dan pengujian fitur **Pengajuan Cuti** (Karyawan) serta **Persetujuan Cuti** (Admin).

---

## Daftar Isi
1. [Ringkasan & Desain Aturan Cuti](#1-ringkasan--desain-aturan-cuti)
2. [Langkah 1: Eksekusi SQL di Supabase (Urutan Wajib)](#2-langkah-1-eksekusi-sql-di-supabase-urutan-wajib)
3. [Langkah 2: Konfigurasi Frontend & Shim](#3-langkah-2-konfigurasi-frontend--shim)
4. [Langkah 3: Panduan Penggunaan Aplikasi](#4-langkah-3-panduan-penggunaan-aplikasi)
5. [Langkah 4: Checklist Pengujian (Verifikasi Fitur)](#5-langkah-4-checklist-pengujian-verifikasi-fitur)
6. [Troubleshooting & Solusi Kendala](#6-troubleshooting--solusi-kendala)

---

## 1. Ringkasan & Desain Aturan Cuti

Fitur cuti ini dibangun di atas arsitektur keamanan *Deny by Default + Row Level Security (RLS)* dengan otorisasi berbasis sesi (*SECURITY DEFINER RPC*).

```
                      [ Browser Client: index.html ]
                                    |
                          (shim-supabase.js)
                                    |
                       [ PostgREST RPC Endpoint ]
                                    |
          +-------------------------+-------------------------+
          |                                                   |
 [ kpi_ajukan_cuti / kpi_batalkan_cuti ]          [ kpi_approve_cuti / kpi_reject_cuti ]
   Role: Semua Karyawan (User, Admin, Ops)          Role: Khusus Admin
   Otorisasi: _kpi_require_session()                Otorisasi: _kpi_require_session(..., ['Admin'])
          |                                                   |
          +-------------------------+-------------------------+
                                    |
                       [ Tabel public."Cuti" ]
                                    |
                     [ Trigger Audit Log & Update ]
                                    |
                     [ public."Activity_Log" ]
```

### Aturan Bisnis yang Berlaku:
1. **Daftar Jenis Cuti**:
   - `Cuti Tahunan` (memotong kuota default 12 hari/tahun).
   - `Sakit`, `Izin`, `Lainnya` (tidak memotong kuota, dicatat untuk transparansi).
2. **Kuota Cuti Tahunan Otomatis**:
   - Jatah kuota default diambil dari tabel `public."Config"` dengan key `'kuota_cuti_tahunan_default'` (default: **12 hari**).
   - Kuota terpakai dihitung dari jumlah hari cuti tahunan berstatus **Approved** pada tahun berjalan (berdasarkan `Tanggal_Mulai`).
   - Rumus: Sisa Kuota = Jatah Kuota - Total Hari Approved.
3. **Pembatalan Pengajuan**:
   - Karyawan hanya dapat membatalkan pengajuannya sendiri selama statusnya masih **Pending**.
   - Admin berhak membatalkan pengajuan Pending milik siapa saja.
   - Pengajuan yang sudah diproses (*Approved* / *Rejected*) tidak dapat dibatalkan melalui menu ini.
4. **Hak Akses Role**:
   - **Admin**: Berhak menyetujui, menolak, memantau rekap seluruh cuti, dan melihat kuota seluruh karyawan.
   - **Operator**: **Tidak berhak** menyetujui maupun menolak cuti (menu tidak tampil dan server menolak RPC jika dipanggil paksa).
   - **User**: Mengajukan cuti, melihat kuota pribadi, dan memantau riwayat cuti mandiri.

---

## 2. Langkah 1: Eksekusi SQL di Supabase (Urutan Wajib)

Buka dashboard Supabase Anda di browser:
1. Pilih proyek Anda -> klik menu **SQL Editor** di sidebar kiri.
2. Klik tombol **New Query**.
3. Jalankan 3 file migrasi berikut **secara berurutan**:

### Langkah 1A: Jalankan `08_functions_cuti.sql`
> File lokal: [supabase/08_functions_cuti.sql](supabase/08_functions_cuti.sql)

- **Tujuan**: Membuat tabel `public."Cuti"`, index performa, trigger update waktu, RLS *deny by default*, seed config `kuota_cuti_tahunan_default = '12'`, serta 5 fungsi RPC utama:
  1. `kpi_ajukan_cuti(p_token, p_data)`
  2. `kpi_batalkan_cuti(p_token, p_id)`
  3. `kpi_approve_cuti(p_token, p_data)`
  4. `kpi_reject_cuti(p_token, p_data)`
  5. `kpi_get_kuota_cuti(p_token, p_tahun)`
- **Aksi**: Salin seluruh isi file `08_functions_cuti.sql`, tempel di SQL Editor, lalu klik **Run** (Ctrl + Enter). Pastikan muncul pesan `Success. No rows returned`.

---

### Langkah 1B: Jalankan `08_migration_all_data_cuti.sql`
> File lokal: [supabase/08_migration_all_data_cuti.sql](supabase/08_migration_all_data_cuti.sql)

- **Tujuan**: Memperbarui fungsi inti `public._kpi_all_data(p_token)` agar menyertakan data tabel `public."Cuti"` di dalam respon JSON (key `'cuti'`).
- **Aksi**: Salin isi file `08_migration_all_data_cuti.sql`, tempel di SQL Editor, lalu klik **Run**.
- **Penting**: Skrip ini wajib dijalankan *setelah* Langkah 1A karena fungsi ini melakukan query `FROM public."Cuti"`.

---

### Langkah 1C: Jalankan `09_migration_audit_cuti.sql`
> File lokal: [supabase/09_migration_audit_cuti.sql](supabase/09_migration_audit_cuti.sql)

- **Tujuan**: Memperbarui fungsi trigger `log_activity()` untuk mengenali kolom `Cuti_ID` dan memasang trigger `trg_Cuti_audit` pada tabel `public."Cuti"`.
- **Aksi**: Salin isi file `09_migration_audit_cuti.sql`, tempel di SQL Editor, lalu klik **Run**.
- **Hasil**: Setiap aksi pengajuan (INSERT), persetujuan/penolakan (UPDATE), atau pembatalan (DELETE) pada Cuti akan otomatis tercatat di tabel `public."Activity_Log"` lengkap dengan nama pengguna yang melakukan aksi.

---

## 3. Langkah 2: Konfigurasi Frontend & Shim

Seluruh kode frontend dan shim penghubung sudah diperbarui secara otomatis di repositori ini:

1. **Shim Supabase ([supabase/shim-supabase.js](supabase/shim-supabase.js))**:
   Pastikan konstanta kredensial Supabase Anda sudah terisi:
   ```javascript
   const SUPABASE_URL = 'https://<project-id>.supabase.co';
   const SUPABASE_ANON_KEY = '<anon-key-anda>';
   ```
   Tabel `RPC_MAP` sudah memetakan seluruh pemanggilan fungsi cuti:
   ```javascript
   ajukanCuti:   { rpc: 'kpi_ajukan_cuti',   params: ['p_token', 'p_data'] },
   batalkanCuti: { rpc: 'kpi_batalkan_cuti', params: ['p_token', 'p_id'] },
   approveCuti:  { rpc: 'kpi_approve_cuti',  params: ['p_token', 'p_data'] },
   rejectCuti:   { rpc: 'kpi_reject_cuti',   params: ['p_token', 'p_data'] },
   getKuotaCuti: { rpc: 'kpi_get_kuota_cuti', params: ['p_token', 'p_tahun'] }
   ```

2. **Frontend ([index.html](index.html))**:
   Jika Anda menggunakan file shim terpisah, pastikan tag `<script src="supabase/shim-supabase.js"></script>` terpasang di `index.html`.

---

## 4. Langkah 3: Panduan Penggunaan Aplikasi

### A. Panduan Karyawan (Role: User)

1. **Akses Menu**:
   - Login dengan akun karyawan Anda.
   - Di sidebar menu kiri, klik menu **Pengajuan Cuti** (ikon kalender, tepat di bawah *Riwayat Aktivitas*).
2. **Memeriksa Sisa Kuota**:
   - Card bagian atas menampilkan **Jatah Tahunan** (12 Hari), **Cuti Terpakai**, dan **Sisa Kuota** tahun berjalan.
   - Anda dapat memilih tahun lain pada dropdown tahun untuk melihat riwayat kuota tahun sebelumnya.
3. **Mengajukan Cuti**:
   - Pilih jenis cuti:
     - `Cuti Tahunan` (memotong kuota).
     - `Sakit`, `Izin`, atau `Lainnya` (tidak memotong kuota).
   - Tentukan **Tanggal Mulai** dan **Tanggal Selesai**.
   - Sistem akan menghitung jumlah hari kalender secara otomatis.
   - Jika mengajukan Cuti Tahunan yang durasinya melebihi sisa kuota, sistem akan memunculkan kotak peringatan kuning.
   - Tulis alasan/keterangan cuti (minimal 5 karakter, maksimal 500 karakter).
   - Klik tombol hijau **Ajukan Cuti**.
4. **Membatalkan Pengajuan Sendiri**:
   - Lihat tabel di card **Riwayat Pengajuan Cuti Saya**.
   - Pada baris pengajuan yang masih berstatus **Pending**, klik tombol merah **Batalkan**.
   - Konfirmasi dialog pembatalan -> pengajuan akan dihapus dari sistem.

---

### B. Panduan Administrator (Role: Admin)

1. **Akses Menu**:
   - Login dengan akun ber-role **Admin**.
   - Di sidebar menu kiri, klik menu **Persetujuan Cuti** (tepat di bawah *Antrean Persetujuan*).
2. **Memproses Antrean Persetujuan**:
   - Card teratas **Menunggu Persetujuan Cuti** menampilkan seluruh pengajuan berstatus Pending dari semua karyawan.
   - **Menyetujui**:
     - Klik tombol hijau **Setujui**.
     - Konfirmasi dialog. Sistem akan memvalidasi ulang ketersediaan kuota. Jika kuota mencukupi, status berubah menjadi **Disetujui (Approved)** dan kuota terpakai bertambah otomatis.
   - **Menolak**:
     - Klik tombol merah **Tolak**.
     - Dialog akan meminta alasan/catatan penolakan (wajib diisi minimal 5 karakter).
     - Masukkan alasan (misal: *"Jadwal bertabrakan dengan agenda rapat kerja"*) -> klik **Tolak Pengajuan**.
     - Status berubah menjadi **Ditolak (Rejected)** dan alasan admin akan tampil pada riwayat karyawan.
3. **Melihat Riwayat Seluruh Cuti**:
   - Card kedua menampilkan semua riwayat pengajuan cuti.
   - Anda dapat memfilter berdasarkan Karyawan, Jenis Cuti, Status, maupun Tahun.
4. **Memantau Saldo Kuota Karyawan**:
   - Card ketiga **Kuota Cuti Tahunan Karyawan** menyajikan tabel ringkas seluruh karyawan aktif (Role: User) dengan kolom Jatah, Terpakai, dan Sisa Kuota.

---

## 5. Langkah 4: Checklist Pengujian (Verifikasi Fitur)

Lakukan pengujian berikut untuk memastikan seluruh logika berjalan sempurna:

| No | Skenario Uji | Tindakan yang Dilakukan | Hasil yang Diharapkan |
| :---: | :--- | :--- | :--- |
| **1** | Pengajuan Normal | Karyawan mengajukan Cuti Tahunan 2 hari dalam batas kuota | Data tersimpan dengan badge kuning `Pending`, muncul di riwayat sendiri dan di antrean admin. |
| **2** | Melebihi Kuota | Karyawan mengajukan Cuti Tahunan melebihi sisa kuota | Sistem client menampilkan peringatan kuning; server menolak dengan pesan rincian sisa kuota. |
| **3** | Non-Kuota | Karyawan mengajukan jenis Sakit atau Izin selama 5 hari | Berhasil tersimpan Pending; kuota cuti tahunan tidak berkurang. |
| **4** | Pembatalan Mandiri | Karyawan klik "Batalkan" pada pengajuan miliknya yang Pending | Baris pengajuan terhapus dari tabel riwayat karyawan dan antrean admin. |
| **5** | Proteksi Batal | Mencoba membatalkan pengajuan yang sudah Approved / Rejected | Tombol "Batalkan" tidak muncul; RPC server menolak jika dipanggil paksa. |
| **6** | Persetujuan Admin | Admin klik tombol "Setujui" | Status berubah hijau `Disetujui`, kuota terpakai bertambah, hilang dari antrean pending. |
| **7** | Penolakan Admin | Admin klik tombol "Tolak" dan mengisi catatan alasan | Status berubah merah `Ditolak`, catatan admin tampil di riwayat karyawan pemohon. |
| **8** | Proteksi Operator | Login sebagai Operator | Menu "Persetujuan Cuti" tidak muncul di sidebar; pemanggilan RPC langsung ditolak server. |
| **9** | Race Condition Guard | Dua pengajuan disetujui berurutan yang totalnya melebihi kuota | Pengajuan kedua ditolak server saat diklik "Setujui" karena kuota sudah tidak cukup. |
| **10** | Card Kuota Admin | Buka menu Persetujuan Cuti -> lihat tabel kuota | Angka Jatah, Terpakai, dan Sisa akurat untuk semua karyawan. |
| **11** | Jejak Audit Log | Admin membuka menu Activity Log | Tercatat aksi INSERT (pengajuan), UPDATE (persetujuan/penolakan), dan DELETE (pembatalan). |

---

## 6. Troubleshooting & Solusi Kendala

1. **Error: `relation "Cuti" does not exist` saat menjalankan migrasi all_data**
   - *Penyebab*: Anda menjalankan Langkah 1B sebelum Langkah 1A.
   - *Solusi*: Jalankan [08_functions_cuti.sql](supabase/08_functions_cuti.sql) terlebih dahulu, baru kemudian [08_migration_all_data_cuti.sql](supabase/08_migration_all_data_cuti.sql).

2. **Data Cuti tidak muncul di tabel setelah reload**
   - *Penyebab*: Fungsi `_kpi_all_data` di database belum diperbarui dengan versi Langkah 1B.
   - *Solusi*: Eksekusi ulang file [08_migration_all_data_cuti.sql](supabase/08_migration_all_data_cuti.sql).

3. **Error: `Sesi habis atau tidak valid. Silakan login ulang.`**
   - *Penyebab*: Token sesi lokal di browser telah kedaluwarsa (masa berlaku 6 jam) atau user dinonaktifkan.
   - *Solusi*: Klik tombol Logout di sidebar bawah lalu login kembali.

4. **Mengubah Jatah Kuota Default dari 12 Hari ke Angka Lain**
   - *Cara*: Sebagai Admin, Anda dapat memperbarui nilai Config langsung lewat query SQL:
     ```sql
     update public."Config"
        set "Value" = '14'
      where "Key" = 'kuota_cuti_tahunan_default';
     ```
     Sistem secara otomatis akan menghitung ulang sisa kuota seluruh karyawan berdasarkan nilai jatah baru tersebut.
