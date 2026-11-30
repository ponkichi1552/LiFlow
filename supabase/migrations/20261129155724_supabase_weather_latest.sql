-- Weather is public. Only the server can write to its dedicated bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('weather-latest', 'weather-latest', true, 192000, array['application/json'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create schema if not exists liflow_weather;
revoke all on schema liflow_weather from public, anon, authenticated;
create table if not exists liflow_weather.refresh (
  region text primary key check (length(region) <= 60),
  token uuid not null,
  started_at timestamptz not null,
  due_at timestamptz not null,
  lease_until timestamptz not null
);

create table if not exists liflow_weather.met_pause (
  singleton boolean primary key default true check (singleton),
  due_at timestamptz not null
);

create or replace function public.weather_claim(p_region text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
  lease uuid := gen_random_uuid();
begin
  perform pg_advisory_xact_lock(73190422);
  if (p_region <> '!jma' and exists (select from liflow_weather.met_pause where due_at > stamp))
    or exists (select from liflow_weather.refresh where region = p_region and greatest(due_at, lease_until) > stamp)
    or (select count(*) from liflow_weather.refresh where started_at > stamp - interval '1 second') >= 2
    or (select count(*) from liflow_weather.refresh where lease_until > stamp) >= 4
    or (select count(*) from liflow_weather.refresh) >= 1915
       and not exists (select from liflow_weather.refresh where region = p_region)
  then return null; end if;
  insert into liflow_weather.refresh values (p_region, lease, stamp, stamp + interval '5 minutes', stamp + interval '45 seconds')
    on conflict (region) do update set token = excluded.token, started_at = excluded.started_at,
      due_at = excluded.due_at, lease_until = excluded.lease_until;
  return lease;
end;
$$;

create or replace function public.weather_finish(p_region text, p_lease uuid, p_due timestamptz) returns void
language sql security definer set search_path = '' as $$
  update liflow_weather.refresh set due_at = p_due, lease_until = '-infinity'
  where region = p_region and token = p_lease;
$$;

revoke all on function public.weather_claim(text), public.weather_finish(text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.weather_claim(text), public.weather_finish(text, uuid, timestamptz) to service_role;

create or replace function public.weather_pause_met(p_due timestamptz) returns void
language sql security definer set search_path = '' as $$
  insert into liflow_weather.met_pause values (true, p_due)
    on conflict (singleton) do update set due_at = greatest(liflow_weather.met_pause.due_at, excluded.due_at);
$$;
revoke all on function public.weather_pause_met(timestamptz) from public, anon, authenticated;
grant execute on function public.weather_pause_met(timestamptz) to service_role;

-- Pruning reserves expired MET object slots until Storage confirms the deletion.
-- The JMA worker holds the sole advisory lease for its own objects.
create or replace function public.weather_prune(p_lease uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
  names jsonb;
begin
  perform pg_advisory_xact_lock(73190422);
  with reserved as (
    update liflow_weather.refresh r set token = p_lease, lease_until = stamp + interval '45 seconds'
    from storage.objects o
    where o.bucket_id = 'weather-latest' and o.name = 'met/' || r.region || '.json'
      and o.updated_at < stamp - interval '3 days' and r.lease_until < stamp
    returning o.name
  ), expired_jma as (
    select name from storage.objects
    where bucket_id = 'weather-latest' and name like 'jma/%'
      and updated_at < stamp - case when name like '%-short.json' then interval '24 hours' else interval '36 hours' end
  )
  select coalesce(jsonb_agg(name), '[]'::jsonb) into names from (
    select name from reserved union all select name from expired_jma
  ) candidates;
  return names;
end;
$$;

create or replace function public.weather_release_prune(p_lease uuid) returns void
language sql security definer set search_path = '' as $$
  update liflow_weather.refresh set lease_until = '-infinity' where token = p_lease;
$$;

revoke all on function public.weather_prune(uuid), public.weather_release_prune(uuid) from public, anon, authenticated;
grant execute on function public.weather_prune(uuid), public.weather_release_prune(uuid) to service_role;
