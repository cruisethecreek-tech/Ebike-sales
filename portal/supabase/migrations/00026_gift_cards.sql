-- E-bike gift certificates (gift-cards.html, verify.html).
--
-- Replaces the Gift_Cards tab the Apps Script used to keep. The storefront
-- posts a request to /api/gift-cards, which writes a row here as
-- pending_payment and emails the buyer and the shop. Staff move it along by
-- changing `status` (in the portal or the Supabase table editor):
--
--   pending_payment -> paid       payment link completed, certificate issued
--   paid            -> redeemed   used toward a bike
--   any             -> cancelled
--
-- `code` is what the certificate shows and what verify.html looks up. It is
-- random (GC-XXXX-XXXX, no look-alike characters), not a timestamp, so codes
-- cannot be guessed by counting.
--
-- Staff only: anon and customers have no policy here. The API routes use the
-- service role.

create table public.gift_cards (
  code             text primary key check (code ~ '^GC-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  created_at       timestamptz not null default now(),
  status           text not null default 'pending_payment'
                   check (status in ('pending_payment', 'paid', 'redeemed', 'cancelled')),
  amount           numeric(10, 2) not null check (amount > 0),
  tier             text,
  bonus_perks      text,
  buyer_name       text not null,
  buyer_phone      text,
  buyer_email      text not null,
  recipient_name   text,
  occasion         text,
  message          text,
  delivery_method  text not null default 'digital' check (delivery_method in ('digital', 'physical')),
  spring_target    text,
  bike_interests   text,
  terms_agreed     boolean not null default false,
  paid_at          timestamptz,
  redeemed_at      timestamptz,
  staff_notes      text
);

comment on table public.gift_cards is
  'E-bike gift certificates requested on gift-cards.html. Change status as payment and redemption happen.';
comment on column public.gift_cards.buyer_email is 'Stored lower case.';

create index gift_cards_buyer_email_created_at on public.gift_cards (buyer_email, created_at desc);
create index gift_cards_status_created_at on public.gift_cards (status, created_at desc);

-- Stamp paid_at / redeemed_at when staff change the status, so nobody has to
-- fill them in by hand.
create function public.gift_cards_stamp_status()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'paid' and new.paid_at is null then
      new.paid_at := now();
    elsif new.status = 'redeemed' and new.redeemed_at is null then
      new.redeemed_at := now();
    end if;
  end if;
  return new;
end;
$$;

create trigger gift_cards_stamp_status
  before update on public.gift_cards
  for each row execute function public.gift_cards_stamp_status();

alter table public.gift_cards enable row level security;

create policy "gift_cards: admin read"
  on public.gift_cards for select
  to authenticated
  using (public.is_admin());

create policy "gift_cards: admin update"
  on public.gift_cards for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());
