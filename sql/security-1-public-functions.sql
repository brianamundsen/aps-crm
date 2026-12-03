-- Step 1 of the security change (safe to run any time; adds only).
-- Parent pages read through these functions with a hard-to-guess code
-- instead of reading tables directly.

-- Parent report: ?r=<aps_athletes.share_token>
create or replace function public.aps_public_athlete(p_token uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', a.id, 'location_id', a.location_id, 'info', a.info,
    'location', jsonb_build_object('name', l.name, 'brand_name', l.brand_name, 'brand_logo', l.brand_logo,
                                   'brand_color', l.brand_color, 'metrics', l.metrics))
  from aps_athletes a join aps_locations l on l.id = a.location_id
  where a.share_token = p_token;
$$;

-- Parent booking page: ?b=<aps_contacts.share_token>
-- Returns this family's info and bookings, the facility's classes, and how
-- many spots are taken per session (never other families' names or ids).
create or replace function public.aps_public_booking(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c aps_contacts; l aps_locations;
begin
  select * into c from aps_contacts where share_token = p_token;
  if c.id is null then return null; end if;
  select * into l from aps_locations where id = c.location_id;
  return jsonb_build_object(
    'contact', jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'location_id', c.location_id),
    'location', jsonb_build_object('name', l.name, 'brand_name', l.brand_name, 'brand_logo', l.brand_logo, 'brand_color', l.brand_color),
    'classes', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'title', k.title, 'day_of_week', k.day_of_week,
                         'start_time', k.start_time, 'duration_minutes', k.duration_minutes, 'capacity', k.capacity, 'coach', k.coach) order by k.day_of_week, k.start_time)
                        from aps_classes k where k.location_id = c.location_id and k.active), '[]'::jsonb),
    'counts', coalesce((select jsonb_agg(jsonb_build_object('class_id', s.class_id, 'session_date', s.session_date, 'n', s.n))
                        from (select class_id, session_date, count(*) n from aps_signups
                              where location_id = c.location_id and status <> 'cancelled'
                                and session_date between current_date - 1 and current_date + 14
                              group by 1, 2) s), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'class_id', s.class_id, 'session_date', s.session_date, 'status', s.status))
                      from aps_signups s where s.contact_id = c.id and s.session_date >= current_date - 1), '[]'::jsonb));
end $$;

create or replace function public.aps_public_book(p_token uuid, p_class_id bigint, p_date date)
returns bigint language plpgsql security definer set search_path = public as $$
declare c aps_contacts; k aps_classes; taken int; new_id bigint;
begin
  select * into c from aps_contacts where share_token = p_token;
  if c.id is null then raise exception 'This booking link is not valid'; end if;
  select * into k from aps_classes where id = p_class_id and location_id = c.location_id and active for update;
  if k.id is null then raise exception 'That class is not available'; end if;
  if p_date < current_date - 1 or p_date > current_date + 14 then raise exception 'Pick a date in the next two weeks'; end if;
  if extract(dow from p_date)::int <> k.day_of_week then raise exception 'That class does not run on that day'; end if;
  if exists (select 1 from aps_signups where contact_id = c.id and class_id = k.id and session_date = p_date and status <> 'cancelled') then
    raise exception 'You are already booked for that session'; end if;
  select count(*) into taken from aps_signups where class_id = k.id and session_date = p_date and status <> 'cancelled';
  if taken >= k.capacity then raise exception 'That session is full'; end if;
  insert into aps_signups(location_id, class_id, contact_id, session_date, status)
    values (c.location_id, k.id, c.id, p_date, 'booked') returning id into new_id;
  return new_id;
end $$;

create or replace function public.aps_public_cancel(p_token uuid, p_signup_id bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare c aps_contacts;
begin
  select * into c from aps_contacts where share_token = p_token;
  if c.id is null then raise exception 'This booking link is not valid'; end if;
  update aps_signups set status = 'cancelled'
   where id = p_signup_id and contact_id = c.id and session_date >= current_date - 1 and status <> 'cancelled';
  return found;
end $$;

revoke all on function public.aps_public_athlete(uuid) from public;
revoke all on function public.aps_public_booking(uuid) from public;
revoke all on function public.aps_public_book(uuid, bigint, date) from public;
revoke all on function public.aps_public_cancel(uuid, bigint) from public;
grant execute on function public.aps_public_athlete(uuid) to anon, authenticated;
grant execute on function public.aps_public_booking(uuid) to anon, authenticated;
grant execute on function public.aps_public_book(uuid, bigint, date) to anon, authenticated;
grant execute on function public.aps_public_cancel(uuid, bigint) to anon, authenticated;

-- Staff can see who else works at their facility (owners already could).
drop policy if exists staff_read_coworkers on public.aps_staff;
create policy staff_read_coworkers on public.aps_staff for select to authenticated
  using (location_id is not null and aps_can_access(location_id));
