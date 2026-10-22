-- =====================================================================
-- KPI KARYAWAN WAHDAH ISLAMIYAH MAKASSAR - FITUR CUTI (RPC & TABEL)
-- File: supabase/08_functions_cuti.sql
-- ---------------------------------------------------------------------
-- Urutan eksekusi migrasi Supabase:
--   1. 08_functions_cuti.sql            (file ini: tabel Cuti, RLS, Config, & RPC cuti)
--   2. 08_migration_all_data_cuti.sql   (update _kpi_all_data agar memuat data cuti)
--   3. 09_migration_audit_cuti.sql      (pasang trigger Activity_Log untuk Cuti)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABEL public."Cuti"
-- ---------------------------------------------------------------------
create table if not exists public."Cuti" (
  "Cuti_ID"         text primary key default ('CTI-' || gen_random_uuid()),
  "User_ID"         text not null references public."Users"("User_ID") on delete cascade on update cascade,
  "Jenis"           text not null check ("Jenis" in ('Cuti Tahunan', 'Sakit', 'Izin', 'Lainnya')),
  "Tanggal_Mulai"   date not null,
  "Tanggal_Selesai" date not null check ("Tanggal_Selesai" >= "Tanggal_Mulai"),
  "Jumlah_Hari"     integer not null check ("Jumlah_Hari" > 0),
  "Keterangan"      text not null check (char_length(btrim("Keterangan")) between 5 and 500),
  "Status"          text not null default 'Pending' check ("Status" in ('Pending', 'Approved', 'Rejected')),
  "Catatan_Admin"   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

comment on table  public."Cuti" is 'Pengajuan & riwayat cuti karyawan Wahdah Islamiyah Makassar.';
comment on column public."Cuti"."Jenis" is 'Jenis cuti: Cuti Tahunan (memotong kuota default 12 hari/tahun), Sakit, Izin, Lainnya.';
comment on column public."Cuti"."Status" is 'Status persetujuan: Pending (menunggu), Approved (disetujui admin), Rejected (ditolak admin).';

-- Index untuk performa query antrean & riwayat
create index if not exists idx_cuti_user_tanggal on public."Cuti" ("User_ID", "Tanggal_Mulai" desc);
create index if not exists idx_cuti_status       on public."Cuti" ("Status") where "Status" = 'Pending';
create index if not exists idx_cuti_tanggal_mulai on public."Cuti" ("Tanggal_Mulai" desc);

-- Trigger updated_at otomatis (fungsi set_updated_at sudah ada di 01_schema.sql)
drop trigger if exists trg_Cuti_updated_at on public."Cuti";
create trigger trg_Cuti_updated_at
  before update on public."Cuti"
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY (Deny by default)
-- ---------------------------------------------------------------------
alter table public."Cuti" enable row level security;
revoke all on public."Cuti" from anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. SEED CONFIG DEFAULT KUOTA CUTI TAHUNAN
-- ---------------------------------------------------------------------
insert into public."Config" ("Key", "Value")
values ('kuota_cuti_tahunan_default', '12')
on conflict ("Key") do nothing;

-- ---------------------------------------------------------------------
-- 4. RPC: kpi_ajukan_cuti
-- ---------------------------------------------------------------------
-- Semua karyawan (User, Operator, Admin) dapat mengajukan cuti untuk diri sendiri.
-- User_ID diambil dari token sesi, BUKAN dari input parameter client.
create or replace function public.kpi_ajukan_cuti(
  p_token text,
  p_data  jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess           jsonb;
  v_uid            text;
  v_jenis          text;
  v_tgl_mulai_raw  text;
  v_tgl_sel_raw    text;
  v_tgl_mulai      date;
  v_tgl_selesai    date;
  v_keterangan     text;
  v_jumlah_hari    integer;
  v_total_approved integer;
  v_kuota_str      text;
  v_kuota          integer;
  v_sisa           integer;
begin
  -- 1. Validasi sesi aktif (semua role boleh mengajukan untuk diri sendiri)
  v_sess := public._kpi_require_session(p_token);
  v_uid  := v_sess ->> 'user_id';

  -- 2. Parsing & sanitasi input
  v_jenis         := btrim(coalesce(p_data ->> 'jenis', ''));
  v_tgl_mulai_raw := btrim(coalesce(p_data ->> 'tanggal_mulai', ''));
  v_tgl_sel_raw   := btrim(coalesce(p_data ->> 'tanggal_selesai', ''));
  v_keterangan    := btrim(coalesce(p_data ->> 'keterangan', ''));

  if v_jenis not in ('Cuti Tahunan', 'Sakit', 'Izin', 'Lainnya') then
    raise exception 'Jenis cuti tidak valid. Pilihan: Cuti Tahunan, Sakit, Izin, Lainnya.';
  end if;

  if v_tgl_mulai_raw = '' or v_tgl_sel_raw = '' then
    raise exception 'Tanggal mulai dan tanggal selesai cuti wajib diisi.';
  end if;

  begin
    v_tgl_mulai   := v_tgl_mulai_raw::date;
    v_tgl_selesai := v_tgl_sel_raw::date;
  exception when others then
    raise exception 'Format tanggal tidak valid (gunakan format YYYY-MM-DD).';
  end;

  if v_tgl_selesai < v_tgl_mulai then
    raise exception 'Tanggal selesai tidak boleh lebih awal dari tanggal mulai.';
  end if;

  if v_tgl_mulai < current_date then
    raise exception 'Tanggal mulai cuti tidak boleh di masa lalu.';
  end if;

  if char_length(v_keterangan) < 5 or char_length(v_keterangan) > 500 then
    raise exception 'Keterangan cuti wajib diisi antara 5 hingga 500 karakter.';
  end if;

  -- 3. Hitung jumlah hari kalender inklusif
  v_jumlah_hari := (v_tgl_selesai - v_tgl_mulai) + 1;

  -- 4. Validasi kuota khusus Cuti Tahunan
  if v_jenis = 'Cuti Tahunan' then
    select coalesce(sum("Jumlah_Hari"), 0)
      into v_total_approved
    from public."Cuti"
    where "User_ID" = v_uid
      and "Jenis" = 'Cuti Tahunan'
      and "Status" = 'Approved'
      and extract(year from "Tanggal_Mulai") = extract(year from v_tgl_mulai);

    v_kuota_str := public._kpi_config('kuota_cuti_tahunan_default', '12');
    v_kuota     := coalesce(v_kuota_str::integer, 12);
    v_sisa      := greatest(0, v_kuota - v_total_approved);

    if (v_total_approved + v_jumlah_hari) > v_kuota then
      raise exception 'Jatah cuti tahunan tidak mencukupi. Kuota tahun %: % hari, Terpakai: % hari, Sisa kuota: % hari, Pengajuan ini: % hari.',
        extract(year from v_tgl_mulai)::int, v_kuota, v_total_approved, v_sisa, v_jumlah_hari;
    end if;
  end if;

  -- 5. Simpan pengajuan dengan status Pending
  insert into public."Cuti" (
    "User_ID",
    "Jenis",
    "Tanggal_Mulai",
    "Tanggal_Selesai",
    "Jumlah_Hari",
    "Keterangan",
    "Status"
  ) values (
    v_uid,
    v_jenis,
    v_tgl_mulai,
    v_tgl_selesai,
    v_jumlah_hari,
    v_keterangan,
    'Pending'
  );

  return public._kpi_all_data(p_token);
end;
$$;

grant execute on function public.kpi_ajukan_cuti(text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. RPC: kpi_batalkan_cuti
-- ---------------------------------------------------------------------
-- Karyawan dapat membatalkan pengajuan sendiri selama masih Pending.
-- Role Admin dapat membatalkan pengajuan milik siapa saja selama masih Pending.
create or replace function public.kpi_batalkan_cuti(
  p_token text,
  p_id    text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess jsonb;
  v_uid  text;
  v_role text;
  v_row  public."Cuti"%rowtype;
begin
  v_sess := public._kpi_require_session(p_token);
  v_uid  := v_sess ->> 'user_id';
  v_role := v_sess ->> 'role';

  select * into v_row
  from public."Cuti"
  where "Cuti_ID" = p_id;

  if not found then
    raise exception 'Data pengajuan cuti dengan ID % tidak ditemukan.', p_id;
  end if;

  -- Karyawan hanya boleh membatalkan milik sendiri, KECUALI Admin
  if v_row."User_ID" <> v_uid and v_role <> 'Admin' then
    raise exception 'Anda tidak memiliki hak untuk membatalkan pengajuan cuti karyawan lain.';
  end if;

  -- Hanya boleh dibatalkan jika masih Pending
  if v_row."Status" <> 'Pending' then
    raise exception 'Pengajuan cuti tidak dapat dibatalkan karena sudah berstatus %.', v_row."Status";
  end if;

  -- Hapus pengajuan
  delete from public."Cuti" where "Cuti_ID" = p_id;

  return public._kpi_all_data(p_token);
end;
$$;

grant execute on function public.kpi_batalkan_cuti(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. RPC: kpi_approve_cuti
-- ---------------------------------------------------------------------
-- Hanya role Admin yang boleh menyetujui pengajuan cuti.
-- Ada validasi ulang kuota cuti tahunan untuk mencegah kuota minus akibat race condition.
create or replace function public.kpi_approve_cuti(
  p_token text,
  p_data  jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess           jsonb;
  v_id             text;
  v_row            public."Cuti"%rowtype;
  v_total_approved integer;
  v_kuota_str      text;
  v_kuota          integer;
  v_sisa           integer;
begin
  -- HANYA Admin
  v_sess := public._kpi_require_session(p_token, array['Admin']);

  v_id := btrim(coalesce(p_data ->> 'id', ''));
  if v_id = '' then
    raise exception 'ID pengajuan cuti wajib disertakan.';
  end if;

  -- Kunci baris dengan FOR UPDATE agar konsisten
  select * into v_row
  from public."Cuti"
  where "Cuti_ID" = v_id
  for update;

  if not found then
    raise exception 'Data pengajuan cuti dengan ID % tidak ditemukan.', v_id;
  end if;

  if v_row."Status" <> 'Pending' then
    raise exception 'Pengajuan cuti sudah tidak berstatus Pending (Status: %).', v_row."Status";
  end if;

  -- Validasi ulang sisa kuota jika Cuti Tahunan
  if v_row."Jenis" = 'Cuti Tahunan' then
    select coalesce(sum("Jumlah_Hari"), 0)
      into v_total_approved
    from public."Cuti"
    where "User_ID" = v_row."User_ID"
      and "Jenis" = 'Cuti Tahunan'
      and "Status" = 'Approved'
      and extract(year from "Tanggal_Mulai") = extract(year from v_row."Tanggal_Mulai");

    v_kuota_str := public._kpi_config('kuota_cuti_tahunan_default', '12');
    v_kuota     := coalesce(v_kuota_str::integer, 12);
    v_sisa      := greatest(0, v_kuota - v_total_approved);

    if (v_total_approved + v_row."Jumlah_Hari") > v_kuota then
      raise exception 'Persetujuan gagal: Jatah cuti tahunan karyawan tidak mencukupi. Kuota: % hari, Terpakai: % hari, Sisa: % hari, Pengajuan ini: % hari.',
        v_kuota, v_total_approved, v_sisa, v_row."Jumlah_Hari";
    end if;
  end if;

  update public."Cuti"
     set "Status" = 'Approved',
         "Catatan_Admin" = coalesce(nullif(btrim(p_data ->> 'catatan'), ''), "Catatan_Admin")
   where "Cuti_ID" = v_id;

  return public._kpi_all_data(p_token);
end;
$$;

grant execute on function public.kpi_approve_cuti(text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. RPC: kpi_reject_cuti
-- ---------------------------------------------------------------------
-- Hanya role Admin yang boleh menolak pengajuan cuti.
-- Alasan/catatan penolakan WAJIB diisi (minimal 5 karakter).
create or replace function public.kpi_reject_cuti(
  p_token text,
  p_data  jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess    jsonb;
  v_id      text;
  v_catatan text;
  v_row     public."Cuti"%rowtype;
begin
  -- HANYA Admin
  v_sess := public._kpi_require_session(p_token, array['Admin']);

  v_id      := btrim(coalesce(p_data ->> 'id', ''));
  v_catatan := btrim(coalesce(p_data ->> 'catatan', ''));

  if v_id = '' then
    raise exception 'ID pengajuan cuti wajib disertakan.';
  end if;

  if char_length(v_catatan) < 5 then
    raise exception 'Alasan penolakan cuti wajib diisi (minimal 5 karakter).';
  end if;

  select * into v_row
  from public."Cuti"
  where "Cuti_ID" = v_id
  for update;

  if not found then
    raise exception 'Data pengajuan cuti dengan ID % tidak ditemukan.', v_id;
  end if;

  if v_row."Status" <> 'Pending' then
    raise exception 'Pengajuan cuti sudah tidak berstatus Pending (Status: %).', v_row."Status";
  end if;

  update public."Cuti"
     set "Status"        = 'Rejected',
         "Catatan_Admin" = v_catatan
   where "Cuti_ID" = v_id;

  return public._kpi_all_data(p_token);
end;
$$;

grant execute on function public.kpi_reject_cuti(text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 8. RPC: kpi_get_kuota_cuti
-- ---------------------------------------------------------------------
-- Menghitung Jatah, Terpakai, dan Sisa kuota Cuti Tahunan untuk tahun tertentu.
-- Role Admin/Operator: Mengembalikan array semua karyawan aktif (Role='User').
-- Role User: Mengembalikan array berisi 1 objek untuk dirinya sendiri.
create or replace function public.kpi_get_kuota_cuti(
  p_token text,
  p_tahun int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sess          jsonb;
  v_uid           text;
  v_role          text;
  v_tahun         int;
  v_kuota_str     text;
  v_kuota_default int;
  v_res           jsonb;
begin
  v_sess := public._kpi_require_session(p_token);
  v_uid  := v_sess ->> 'user_id';
  v_role := v_sess ->> 'role';

  v_tahun := coalesce(p_tahun, extract(year from current_date)::int);

  v_kuota_str     := public._kpi_config('kuota_cuti_tahunan_default', '12');
  v_kuota_default := coalesce(v_kuota_str::integer, 12);

  if v_role in ('Admin', 'Operator') then
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'User_ID',  u."User_ID",
               'Nama',     u."Nama",
               'Jatah',    v_kuota_default,
               'Terpakai', coalesce(c.terpakai, 0),
               'Sisa',     greatest(0, v_kuota_default - coalesce(c.terpakai, 0))
             ) order by u."Nama"
           ), '[]'::jsonb)
      into v_res
    from public."Users" u
    left join (
      select "User_ID", sum("Jumlah_Hari") as terpakai
      from public."Cuti"
      where "Jenis" = 'Cuti Tahunan'
        and "Status" = 'Approved'
        and extract(year from "Tanggal_Mulai") = v_tahun
      group by "User_ID"
    ) c on c."User_ID" = u."User_ID"
    where u.is_active and u."Role" = 'User';
  else
    select coalesce(jsonb_agg(
             jsonb_build_object(
               'User_ID',  u."User_ID",
               'Nama',     u."Nama",
               'Jatah',    v_kuota_default,
               'Terpakai', coalesce(c.terpakai, 0),
               'Sisa',     greatest(0, v_kuota_default - coalesce(c.terpakai, 0))
             )
           ), '[]'::jsonb)
      into v_res
    from public."Users" u
    left join (
      select "User_ID", sum("Jumlah_Hari") as terpakai
      from public."Cuti"
      where "Jenis" = 'Cuti Tahunan'
        and "Status" = 'Approved'
        and extract(year from "Tanggal_Mulai") = v_tahun
      group by "User_ID"
    ) c on c."User_ID" = u."User_ID"
    where u."User_ID" = v_uid;
  end if;

  return v_res;
end;
$$;

grant execute on function public.kpi_get_kuota_cuti(text, int) to anon, authenticated;
