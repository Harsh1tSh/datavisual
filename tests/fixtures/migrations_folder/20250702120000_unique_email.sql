create unique index accounts_email_key on public.accounts (email);
alter table public.tickets alter column subject type varchar(200);
alter table public.agents add column email text not null default '';
comment on column public.tickets.account_id is 'Renamed from customer_id in April';
