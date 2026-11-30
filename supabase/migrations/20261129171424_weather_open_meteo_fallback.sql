-- Regional GEFS fallback jobs share the weather budget without blocking the
-- scheduled JMA refresh or consuming all worker slots.
create or replace function public.weather_claim(p_region text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
  lease uuid := gen_random_uuid();
  supplemental boolean := starts_with(p_region, 'open-meteo:');
begin
  perform pg_advisory_xact_lock(73190422);
  if exists (select from liflow_weather.refresh where region = p_region and greatest(due_at, lease_until) > stamp)
    or (select count(*) from liflow_weather.refresh) >= 3829
       and not exists (select from liflow_weather.refresh where region = p_region)
    or p_region <> '!jma' and (
      (select count(*) from liflow_weather.refresh where started_at > stamp - interval '1 second' and region <> '!jma') >= 2
      or (select count(*) from liflow_weather.refresh where lease_until > stamp and region <> '!jma') >= 3
      or supplemental and exists (select from liflow_weather.refresh where starts_with(region, 'open-meteo:')
        and (lease_until > stamp or started_at > stamp - interval '1 second'))
      or not supplemental and exists (select from liflow_weather.met_pause where due_at > stamp)
    )
  then return null; end if;
  insert into liflow_weather.refresh values (p_region, lease, stamp, stamp + interval '5 minutes', stamp + interval '45 seconds')
    on conflict (region) do update set token = excluded.token, started_at = excluded.started_at,
      due_at = excluded.due_at, lease_until = excluded.lease_until;
  return lease;
end;
$$;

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
    where o.bucket_id = 'weather-latest' and o.name = case when starts_with(r.region, 'open-meteo:')
      then 'open-meteo/' || substr(r.region, 12) || '.json' else 'met/' || r.region || '.json' end
      and o.updated_at < stamp - case when starts_with(r.region, 'open-meteo:') then interval '1 day' else interval '3 days' end
      and r.lease_until < stamp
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

revoke all on function public.weather_claim(text), public.weather_prune(uuid) from public, anon, authenticated;
grant execute on function public.weather_claim(text), public.weather_prune(uuid) to service_role;
