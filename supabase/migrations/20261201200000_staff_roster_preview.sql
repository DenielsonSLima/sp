begin;

-- Read-only candidate roster for a saved week, using that week's frozen policy.
create function sp_private.staff_week_preview(company uuid,week_key text) returns jsonb
  language plpgsql stable security invoker set search_path='' as $$
declare
  saved jsonb;
  settings jsonb;
begin
  perform sp_private.require_access(company,'staff_schedules');
  if not sp_private.valid_date(week_key) or extract(isodow from week_key::date)<>1 then
    raise exception 'Selecione uma segunda-feira válida.';
  end if;
  select data into saved from public.staff_schedules where company_id=company and id=week_key;
  if saved is null or saved->'rules' is null then
    return sp_private.staff_schedule_v2(company,jsonb_build_object('id',week_key,'generate',true),null);
  end if;
  settings := saved->'rules';
  -- Use only the frozen policy, not the frozen roster; a transfer should use the current department.
  return sp_private.staff_schedule_v2(company,jsonb_build_object('id',week_key,
    'assignments',sp_private.staff_draft(company,settings)),jsonb_build_object('rules',settings));
end
$$;

do $wire$
declare
  src text := pg_get_functiondef('sp_private.calculate(uuid,text,jsonb)'::regprocedure);
  anchor text := 'return sp_private.staff_schedule_v2(company,jsonb_build_object(''id'',input->>''week'',''generate'',true),null);';
begin
  if strpos(src,anchor)=0 then raise exception 'RPC de escala incompatível.'; end if;
  execute replace(src,anchor,'return sp_private.staff_week_preview(company,input->>''week'');');

  src := pg_get_functiondef('sp_private.staff_schedule_v2(uuid,jsonb,jsonb)'::regprocedure);
  anchor := 'union select jsonb_object_keys(settings->''sectors'')';
  if strpos(src,anchor)=0 then raise exception 'Cobertura da escala incompatível.'; end if;
  execute replace(src,anchor,anchor || '
    union select data->>''sector'' from public.employees where company_id=company and data->''active''=''true''::jsonb
    union select j->>''sector'' from jsonb_array_elements(coalesce(previous->''assignments'',''[]'')) j');
end
$wire$;
revoke all on function sp_private.staff_week_preview(uuid,text) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
