-- =====================================================================
-- MIGRASI: TAMBAHKAN DATA CUTI KE public._kpi_all_data()
-- File: supabase/08_migration_all_data_cuti.sql
-- ---------------------------------------------------------------------
-- Jalankan SETELAH 08_functions_cuti.sql berhasil dieksekusi
-- (karena fungsi ini membaca dari public."Cuti").
-- =====================================================================

create or replace function public._kpi_all_data(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess        jsonb;
  v_uid         text;
  v_role        text;
  v_full_access boolean;
  v_users       jsonb;
  v_jobdesk     jsonb;
  v_piket       jsonb;
  v_kehadiran   jsonb;
  v_seragam     jsonb;
  v_cuti        jsonb;
begin
  v_sess := public._kpi_require_session(p_token);
  v_uid  := v_sess ->> 'user_id';
  v_role := v_sess ->> 'role';
  v_full_access := v_role in ('Admin', 'Operator');

  -- Daftar user (hanya identitas dasar, TANPA kolom PIN) - selalu dikirim
  -- karena dipakai untuk dropdown & leaderboard.
  select coalesce(jsonb_agg(
           jsonb_build_object('User_ID', u."User_ID", 'Nama', u."Nama", 'Role', u."Role")
           order by u."Nama"
         ), '[]'::jsonb)
    into v_users
  from public."Users" u
  where u.is_active;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'Task_ID',         j."Task_ID",
             'User_ID',         j."User_ID",
             'Tanggal',         to_char(j."Tanggal", 'YYYY-MM-DD'),
             'Deskripsi_Tugas', j."Deskripsi_Tugas",
             'Status',          j."Status",
             'Poin',            trim_scale(j."Poin"),
             'Status_Kerja',    j."Status_Kerja",
             'Catatan_Admin',   j."Catatan_Admin"
           ) order by j."Tanggal", j."Task_ID"
         ), '[]'::jsonb)
    into v_jobdesk
  from public."Jobdesk" j
  where v_full_access or j."User_ID" = v_uid;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'Schedule_ID',     p."Schedule_ID",
             'User_ID',         p."User_ID",
             'Tanggal',         to_char(p."Tanggal", 'YYYY-MM-DD'),
             'Jenis_Piket',     p."Jenis_Piket",
             'Status',          p."Status",
             'Poin',            trim_scale(p."Poin"),
             'Status_Kerja',    p."Status_Kerja",
             'Catatan_Admin',   p."Catatan_Admin"
           ) order by p."Tanggal", p."Schedule_ID"
         ), '[]'::jsonb)
    into v_piket
  from public."Piket" p
  where v_full_access or p."User_ID" = v_uid;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'Kehadiran_ID', k."Kehadiran_ID",
             'User_ID',      k."User_ID",
             'Bulan',        k."Bulan",
             'Nilai',        trim_scale(k."Nilai")
           ) order by k."Bulan", k."User_ID"
         ), '[]'::jsonb)
    into v_kehadiran
  from public."Kehadiran" k
  where v_full_access or k."User_ID" = v_uid;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'Seragam_ID', s."Seragam_ID",
             'User_ID',    s."User_ID",
             'Tanggal',    to_char(s."Tanggal", 'YYYY-MM-DD'),
             'Nilai',      trim_scale(s."Nilai"),
             'Rincian',    s."Rincian"
           ) order by s."Tanggal", s."User_ID"
         ), '[]'::jsonb)
    into v_seragam
  from public."Seragam" s
  where v_full_access or s."User_ID" = v_uid;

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

  return jsonb_build_object(
    'users',     v_users,
    'jobdesk',   v_jobdesk,
    'piket',     v_piket,
    'kehadiran', v_kehadiran,
    'seragam',   v_seragam,
    'cuti',      v_cuti
  );
end;
$$;
