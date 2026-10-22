-- =====================================================================
-- MIGRASI: AUDIT LOG UNTUK TABEL public."Cuti"
-- File: supabase/09_migration_audit_cuti.sql
-- ---------------------------------------------------------------------
-- Jalankan SETELAH 08_functions_cuti.sql berhasil dieksekusi.
-- Menambahkan Cuti_ID ke fungsi log_activity() dan memasang trigger
-- audit pada tabel Cuti sehingga setiap INSERT, UPDATE, dan DELETE
-- tercatat otomatis di public."Activity_Log".
-- =====================================================================

-- 1. Perbarui fungsi trigger log_activity() dengan menyertakan Cuti_ID
create or replace function public.log_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_action text := tg_op;
  v_old    jsonb;
  v_new    jsonb;
  v_id     text;
  v_actor  text := coalesce(nullif(current_setting('kpi.actor', true), ''), 'system');
begin
  v_old := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else null end;
  v_new := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else null end;

  -- Kunci identitas per tabel (Task_ID, Schedule_ID, Kehadiran_ID, Seragam_ID, Cuti_ID, User_ID, Key)
  v_id := coalesce(
    v_new ->> 'Task_ID',
    v_new ->> 'Schedule_ID',
    v_new ->> 'Kehadiran_ID',
    v_new ->> 'Seragam_ID',
    v_new ->> 'Cuti_ID',
    v_new ->> 'User_ID',
    v_new ->> 'Key',
    v_old ->> 'Task_ID',
    v_old ->> 'Schedule_ID',
    v_old ->> 'Kehadiran_ID',
    v_old ->> 'Seragam_ID',
    v_old ->> 'Cuti_ID',
    v_old ->> 'User_ID',
    v_old ->> 'Key'
  );

  -- Jangan pernah menulis hash PIN ke log.
  if tg_table_name = 'Users' then
    v_old := v_old - 'PIN' - 'auth_user_id';
    v_new := v_new - 'PIN' - 'auth_user_id';
  end if;

  insert into public."Activity_Log" (actor, action, entity, entity_id, old_data, new_data)
  values (v_actor, v_action, tg_table_name, v_id, v_old, v_new);

  return coalesce(new, old);
end;
$$;

-- 2. Pasang trigger audit pada tabel public."Cuti"
drop trigger if exists trg_Cuti_audit on public."Cuti";
create trigger trg_Cuti_audit
  after insert or update or delete on public."Cuti"
  for each row execute function public.log_activity();
