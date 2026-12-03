-- Per-facility branding (⚙ Settings tab). All optional; empty = default APS look.
--   brand_name  : name shown in the app header and on parent pages
--   brand_logo  : logo as an https URL or a small data: image (uploaded in Settings)
--   brand_color : main color, #RRGGBB
alter table public.aps_locations
  add column if not exists brand_name text,
  add column if not exists brand_logo text,
  add column if not exists brand_color text;
alter table public.aps_locations drop constraint if exists aps_locations_brand_color_hex;
alter table public.aps_locations add constraint aps_locations_brand_color_hex check (brand_color is null or brand_color ~ '^#[0-9a-fA-F]{6}$');
alter table public.aps_locations drop constraint if exists aps_locations_brand_logo_size;
alter table public.aps_locations add constraint aps_locations_brand_logo_size check (brand_logo is null or length(brand_logo) <= 300000);
