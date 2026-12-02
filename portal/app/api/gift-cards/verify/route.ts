import { NextRequest, NextResponse } from 'next/server'
import { corsFor } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { normalizeGiftCardCode, verifyView, type GiftCardRow } from '@/lib/gift-cards'

// Certificate lookup for verify.html. Public: anyone holding a code can check
// it, so the answer is limited to what verifyView allows.
//
//   GET /api/gift-cards/verify?code=GC-XXXX-XXXX
//   → { ok, found, id, status, amount, ... } | { ok, found: false, message }

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsFor(req) })
}

export async function GET(req: NextRequest) {
  const cors = corsFor(req)
  const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: cors })

  const code = normalizeGiftCardCode(req.nextUrl.searchParams.get('code'))
  if (!code) return reply({ ok: false, found: false, message: 'Please enter a code like GC-ABCD-2345.' }, 400)

  const { data, error } = await createServiceClient().from('gift_cards').select('*').eq('code', code).maybeSingle()
  if (error) {
    console.error(`[gift-cards/verify] ${error.message}`)
    return reply({ ok: false, found: false, message: 'Lookup failed. Please try again.' }, 500)
  }
  if (!data) return reply({ ok: true, found: false, message: 'Certificate code not found in Cruise the Creek registry.' })
  return reply(verifyView(data as GiftCardRow))
}
