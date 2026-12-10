import { NextResponse } from 'next/server'
import { requireAdminKey, corsFor } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/supabase/service'

// Gift card requests still waiting for payment, for the invoice generator's
// "Gift card requests" panel. Staff only: these rows carry the buyer's
// contact details, so this needs the same admin key as /api/customers.
//
//   GET /api/gift-cards/pending
//   → { ok, giftCards: [{ code, created_at, amount, tier, ..., invoice_number }] }
//
// A request that already has an invoice is still listed (until it is paid or
// cancelled), with invoice_number set, so staff can see it was started.

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsFor(req) })
}

export async function GET(req: Request) {
  const denied = requireAdminKey(req)
  if (denied) return denied
  const cors = corsFor(req)

  const { data, error } = await createServiceClient()
    .from('gift_cards')
    .select(
      'code, created_at, amount, tier, bonus_perks, buyer_name, buyer_phone, buyer_email, ' +
        'recipient_name, occasion, message, delivery_method, spring_target, invoice_number',
    )
    .eq('status', 'pending_payment')
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) {
    console.error(`[gift-cards/pending] ${error.message}`)
    return NextResponse.json({ ok: false, error: 'Could not load gift card requests.' }, { status: 500, headers: cors })
  }
  return NextResponse.json({ ok: true, giftCards: data || [] }, { headers: cors })
}
