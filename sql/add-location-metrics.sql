-- Per-location test toggles for the evaluation app (⚙ Metrics tab).
-- NULL = every test is on. Otherwise a JSON array of the test names that are on,
-- e.g. ["10 yd split","40 yd dash","Vertical Jump","Broad Jump"].
alter table public.aps_locations add column if not exists metrics jsonb;
