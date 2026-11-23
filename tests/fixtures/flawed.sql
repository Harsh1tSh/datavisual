-- Deliberately flawed: the doctor must flag every problem.
create table public.events (            -- no primary key
  name text not null,
  payload json,                         -- json, not jsonb
  happened_at timestamp                 -- no time zone
);
create table public.teams (
  id bigint primary key,
  "teamName" text not null              -- camelCase
);
create table public.players (
  id bigint primary key,
  team_id integer references public.teams (id)   -- type mismatch + no index
);
