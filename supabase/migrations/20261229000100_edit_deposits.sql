-- RentMate update (2026-12-29), requested by the owner: correct a tenant's deposit.
--   * Edit a deposit entry (amount, date, method, reference, note), with a reason. The old values
--     stay on the entry, so landlord and tenant can both see what changed.
--   * Delete a deposit entry: reverse_deposit_transaction(), unchanged. The entry stops counting
--     and stays in the history.
--   * The agreed deposit is already editable on a current tenancy (occupancies.deposit_agreed).
-- Nothing can change once the deposit is settled.

alter table public.deposit_transactions
  add column edits jsonb not null default '[]'::jsonb;

create or replace function public.edit_deposit_transaction(
  p_transaction_id uuid,
  p_type public.deposit_txn_type,
  p_amount numeric,
  p_transaction_date date,
  p_method public.payment_method,
  p_reference text,
  p_note text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ_id uuid;
  v_txn public.deposit_transactions%rowtype;
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for the change' using errcode = '22023';
  end if;
  if p_type is null or p_type not in ('received', 'additional') then
    raise exception 'Only deposits received can be edited here' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_transaction_date is null or p_transaction_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Date cannot be in the future' using errcode = '22023';
  end if;

  select d.occupancy_id into v_occ_id from public.deposit_transactions d
   where d.id = p_transaction_id and d.owner_id = v_owner;
  if not found then
    raise exception 'Deposit entry not found' using errcode = 'P0002';
  end if;
  -- Lock the tenancy first, like approve_settlement, so an edit cannot slip in during settlement.
  perform public.owned_occupancy(v_occ_id);
  perform public.assert_not_settled(v_occ_id);

  select * into v_txn from public.deposit_transactions d where d.id = p_transaction_id for update;
  if v_txn.type not in ('received', 'additional') or v_txn.from_charge_id is not null then
    raise exception 'Only deposits received can be edited here' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.deposit_transactions r where r.reverses_id = v_txn.id) then
    raise exception 'A deleted deposit entry cannot be edited' using errcode = 'P0001';
  end if;

  update public.deposit_transactions
     set type = p_type,
         amount = p_amount,
         transaction_date = p_transaction_date,
         method = p_method,
         reference = btrim(coalesce(p_reference, '')),
         reason = btrim(coalesce(p_note, '')),
         edits = v_txn.edits || jsonb_build_array(jsonb_build_object(
           'at', now(), 'reason', btrim(p_reason), 'old_amount', v_txn.amount::text,
           'old_date', v_txn.transaction_date))
   where id = v_txn.id;
end;
$$;

revoke execute on function public.edit_deposit_transaction(uuid, public.deposit_txn_type, numeric, date, public.payment_method, text, text, text) from public, anon;
grant execute on function public.edit_deposit_transaction(uuid, public.deposit_txn_type, numeric, date, public.payment_method, text, text, text) to authenticated;
