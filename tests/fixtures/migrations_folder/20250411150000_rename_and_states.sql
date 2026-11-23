-- Product renamed "customers" to "accounts".
alter table public.customers rename to accounts;
alter table public.tickets rename column customer_id to account_id;
alter type public.ticket_state add value 'pending' after 'open';
alter type public.ticket_state add value if not exists 'escalated';
alter table public.tickets drop column internal_note;
