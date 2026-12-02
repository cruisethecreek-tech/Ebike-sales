-- Tie gift certificates to the invoice that bills for them.
--
-- The invoice generator's "Gift card requests" panel starts an invoice with a
-- line item that names the certificate code (e.g. "E-Bike Gift Certificate —
-- The Trailblazer (GC-42KN-CDHB)"). When that invoice reaches the portal's
-- invoices table, this trigger:
--
--   * records the invoice number on the gift card (first invoice wins, so a
--     later invoice that merely mentions the code cannot steal it), and
--   * once the invoice is paid, moves the gift card from pending_payment to
--     paid, so verify.html shows it as valid. paid_at is stamped by the
--     existing gift_cards_stamp_status trigger.
--
-- Doing this in the database covers every way an invoice becomes paid in the
-- portal (the invoice generator's sync, the admin status buttons, imports)
-- without each path having to remember it.

alter table public.gift_cards add column invoice_number text;
comment on column public.gift_cards.invoice_number is
  'The invoice that bills for this certificate. Set automatically from the invoice line items.';
create index gift_cards_invoice_number on public.gift_cards (invoice_number);

create function public.invoices_link_gift_cards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  codes text[];
begin
  if new.invoice_number is null or new.items is null or jsonb_typeof(new.items) <> 'array' then
    return new;
  end if;

  select array_agg(distinct m[1])
    into codes
    from jsonb_array_elements(new.items) as it,
         regexp_matches(upper(coalesce(it ->> 'description', '')),
                        '(GC-[A-Z0-9]{4}-[A-Z0-9]{4})', 'g') as m;

  if codes is null then
    return new;
  end if;

  update public.gift_cards
     set invoice_number = new.invoice_number
   where code = any (codes)
     and invoice_number is null
     and status <> 'cancelled';

  if new.status = 'paid' then
    update public.gift_cards
       set status = 'paid'
     where code = any (codes)
       and invoice_number = new.invoice_number
       and status = 'pending_payment';
  end if;

  return new;
end;
$$;

revoke all on function public.invoices_link_gift_cards() from public, anon, authenticated;

create trigger invoices_link_gift_cards
  after insert or update of status, items, invoice_number on public.invoices
  for each row execute function public.invoices_link_gift_cards();
