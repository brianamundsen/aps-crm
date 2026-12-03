-- Step 2 of the security change. Run ONLY after the app version with staff
-- sign-in is live — this removes the open public access the old app relied on.

-- 1. Remove every "anyone with the public key can do anything" rule.
drop policy if exists allow_anon_aps_activities on public.aps_activities;
drop policy if exists allow_anon_aps_athletes on public.aps_athletes;
drop policy if exists allow_anon_aps_classes on public.aps_classes;
drop policy if exists allow_anon_aps_contacts on public.aps_contacts;
drop policy if exists allow_anon_aps_location_metrics on public.aps_location_metrics;
drop policy if exists allow_anon_aps_locations on public.aps_locations;
drop policy if exists allow_anon_aps_memberships on public.aps_memberships;
drop policy if exists allow_anon_aps_metrics on public.aps_metrics;
drop policy if exists allow_anon_payments on public.aps_payments;
drop policy if exists allow_anon_products on public.aps_products;
drop policy if exists allow_anon_aps_results on public.aps_results;
drop policy if exists allow_anon_aps_signups on public.aps_signups;
drop policy if exists allow_anon_aps_tasks on public.aps_tasks;

-- 2. Belt and braces: the public role gets no table access at all.
revoke all on all tables in schema public from anon;

-- 3. The old shared facility passwords are no longer used. Nobody can read them.
--    (A column can only be hidden by granting the other columns one by one.)
revoke select on public.aps_locations from authenticated;
grant select (id, name, code, created_at, stripe_account_id, stripe_onboarded, timezone, metrics, brand_name, brand_logo, brand_color)
  on public.aps_locations to authenticated;
-- NOTE: any column added to aps_locations later must be added to this grant.
update public.aps_locations set password = null where password is not null;

-- 4. Staff can't insert/update staff rows directly (the aps-staff server function
--    and aps_create_location do that), and can't write to the locations table
--    except owners updating their own facility (existing policy).
revoke insert, update on public.aps_staff from authenticated;
