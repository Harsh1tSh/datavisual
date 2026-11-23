-- A social app: users relate to users in several ways.
create table public.users (
  id bigserial primary key,
  handle varchar(30) not null unique,
  display_name text not null,
  bio text,
  created_at timestamptz not null default now()
);

-- Self many-to-many with a composite PK.
create table public.follows (
  follower_id bigint not null references public.users (id) on delete cascade,
  followee_id bigint not null references public.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index follows_followee_id_idx on public.follows (followee_id);

-- Self many-to-many with its own id.
create table public.blocks (
  id bigserial primary key,
  blocker_id bigint not null references public.users (id) on delete cascade,
  blocked_id bigint not null references public.users (id) on delete cascade,
  reason text,
  constraint blocks_pair_key unique (blocker_id, blocked_id),
  constraint blocks_not_self check (blocker_id <> blocked_id)
);

-- Two FKs to the same table.
create table public.messages (
  id bigserial primary key,
  sender_id bigint not null references public.users (id) on delete cascade,
  recipient_id bigint not null references public.users (id) on delete cascade,
  body text not null,
  read_at timestamptz,
  sent_at timestamptz not null default now()
);
create index messages_recipient_id_idx on public.messages (recipient_id, sent_at);

-- Optional self reference.
create table public.posts (
  id bigserial primary key,
  author_id bigint not null references public.users (id) on delete cascade,
  reply_to bigint references public.posts (id) on delete set null,
  body text not null,
  media jsonb,
  created_at timestamptz not null default now()
);

-- Composite unique instead of a primary key.
create table public.likes (
  user_id bigint not null references public.users (id) on delete cascade,
  post_id bigint not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint likes_once unique (user_id, post_id)
);

-- One-to-one settings row.
create table public.user_settings (
  user_id bigint primary key references public.users (id) on delete cascade,
  theme text not null default 'dark',
  email_digest boolean not null default true
);
