-- Scaling profile for search_fields. Run by searchScaling.sh inside a
-- throwaway PostGIS container; never against Supabase.
-- psql variables: :n_venues, :show_plans (true|false).
\set ON_ERROR_STOP on
\pset footer off

truncate fields, venues;
select setseed(0.555);

-- Synthetic GTA-shaped catalog: venues cluster around the 10 city centres the
-- app serves (roughly Gaussian, sd about 4 km), 1.5 fields each.
insert into venues (id, name, lat, lng, address, photos, venue_type, hours, is_active, location)
select gen_random_uuid(), 'Venue ' || g, c.lat + (random() + random() + random() - 1.5) * 0.09,
       c.lng + (random() + random() + random() - 1.5) * 0.12, null, '{}',
       (array['public_park','private','community_centre']::venue_type[])[1 + (g % 3)],
       null, true, null
from generate_series(1, :n_venues) g
join (values (0, 43.2557, -79.8711), (1, 43.3255, -79.799), (2, 43.4675, -79.6877),
             (3, 43.5183, -79.8774), (4, 43.589, -79.6441), (5, 43.7315, -79.7624),
             (6, 43.6532, -79.3832), (7, 43.8361, -79.4983), (8, 43.8561, -79.337),
             (9, 43.8828, -79.4403)) c(i, lat, lng) on c.i = g % 10;
update venues set location = st_setsrid(st_makepoint(lng, lat), 4326)::geography;

-- Every venue gets field 1; even-numbered venues also get field 2.
insert into fields (id, venue_id, name, surface, size, price_per_hour, booking_url, booking_platform, is_active, created_at)
select gen_random_uuid(), v.id, 'Field ' || k, (array['turf','grass','indoor']::field_surface[])[1 + (k % 3)],
       '11v11', null, null, 'none', true, now()
from venues v, generate_series(1, 2) k
where k = 1 or substr(v.name, 7)::int % 2 = 0;

create temp table timings (ms float8);

-- What a player's downtown search does: 20 km, nearest first, 50 rows.
-- Median of 15 runs after 3 warm-ups, in milliseconds. Same data both times.
create index if not exists venues_location_gix on venues using gist (location);

analyze venues; analyze fields;
truncate timings;
do $$
declare t0 timestamptz; r jsonb;
begin
  for i in 1..18 loop
    t0 := clock_timestamp();
    r := search_fields(p_lat => 43.6532, p_lng => -79.3832, p_radius_meters => 20000, p_sort => 'distance', p_limit => 50);
    if i > 3 then insert into timings values (extract(epoch from clock_timestamp() - t0) * 1000); end if;
  end loop;
end $$;
select :n_venues as venues, (select count(*) from fields) as fields,
       exists (select 1 from pg_indexes where indexname = 'venues_location_gix') as gist_index,
       (select (search_fields(p_lat => 43.6532, p_lng => -79.3832, p_radius_meters => 20000, p_sort => 'distance', p_limit => 1)->>'total')::int) as matched_fields,
       round(percentile_cont(0.5) within group (order by ms)::numeric, 1) as median_ms,
       round(max(ms)::numeric, 1) as max_ms
from timings;
\if :show_plans
explain (analyze, costs off, timing off, summary off)
select count(*) from venues v
where v.is_active and st_dwithin(v.location, st_setsrid(st_makepoint(-79.3832, 43.6532), 4326)::geography, 20000);
\endif

drop index venues_location_gix;

analyze venues; analyze fields;
truncate timings;
do $$
declare t0 timestamptz; r jsonb;
begin
  for i in 1..18 loop
    t0 := clock_timestamp();
    r := search_fields(p_lat => 43.6532, p_lng => -79.3832, p_radius_meters => 20000, p_sort => 'distance', p_limit => 50);
    if i > 3 then insert into timings values (extract(epoch from clock_timestamp() - t0) * 1000); end if;
  end loop;
end $$;
select :n_venues as venues, (select count(*) from fields) as fields,
       exists (select 1 from pg_indexes where indexname = 'venues_location_gix') as gist_index,
       (select (search_fields(p_lat => 43.6532, p_lng => -79.3832, p_radius_meters => 20000, p_sort => 'distance', p_limit => 1)->>'total')::int) as matched_fields,
       round(percentile_cont(0.5) within group (order by ms)::numeric, 1) as median_ms,
       round(max(ms)::numeric, 1) as max_ms
from timings;
\if :show_plans
explain (analyze, costs off, timing off, summary off)
select count(*) from venues v
where v.is_active and st_dwithin(v.location, st_setsrid(st_makepoint(-79.3832, 43.6532), 4326)::geography, 20000);
\endif
