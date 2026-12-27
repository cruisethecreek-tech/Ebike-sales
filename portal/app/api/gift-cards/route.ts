import { NextRequest, NextResponse } from 'next/server'
import { corsFor, requireAdminKey } from '@/lib/api-auth'
import { createServiceClient } from '@/lib/supabase/service'
import { sendMail } from '@/lib/mailer'
import { logEmail, newEmailToken } from '@/lib/email-tracking'
import {
  buyerEmail,
  newGiftCardCode,
  normalizeGiftCardCode,
  parseGiftCardRequest,
  staffEmail,
  staffRecipients,
} from '@/lib/gift-cards'

// Gift certificate requests (gift-cards.html -> invoice.html).
//
//   POST /api/gift-cards  (public: storefront form)
//   → { ok: true, id: "GC-XXXX-XXXX", emailed: true }
//
//   GET  /api/gift-cards  (staff only: x-ctc-admin-key, used by invoice.html)
//   → { ok: true, giftCards: [...] }

const PER_EMAIL_PER_HOUR = 3

export async function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: corsFor(req) })
}

export async function GET(req: NextRequest) {
  const denied = requireAdminKey(req)
  if (denied) return denied
  const cors = corsFor(req)

  const db = createServiceClient()
  const rawCode = req.nextUrl.searchParams.get('code')
  if (rawCode) {
    const code = normalizeGiftCardCode(rawCode)
    if (!code) {
      return NextResponse.json({ ok: false, error: 'Invalid gift card code.' }, { status: 400, headers: cors })
    }
    const { data, error } = await db.from('gift_cards').select('*').eq('code', code).maybeSingle()
    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: cors })
    }
    return NextResponse.json({ ok: true, giftCards: data ? [data] : [] }, { headers: cors })
  }

  const status = (req.nextUrl.searchParams.get('status') || 'pending_payment').trim()
  let query = db
    .from('gift_cards')
    .select('code, created_at, status, amount, tier, bonus_perks, buyer_name, buyer_phone, buyer_email, recipient_name, occasion, message, delivery_method, spring_target, bike_interests')
    .order('created_at', { ascending: false })
    .limit(50)

  if (status && status !== 'all') {
    query = query.eq('status', status)
  }

  const { data, error } = await query
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: cors })
  }
  return NextResponse.json({ ok: true, giftCards: data || [] }, { headers: cors })
}

export async function POST(req: NextRequest) {
  const cors = corsFor(req)
  const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: cors })

  // The form sends text/plain to skip a CORS preflight, so parse it ourselves.
  const raw = await req.text().catch(() => '')
  let body: unknown = null
  try { body = JSON.parse(raw) } catch { /* handled by the parser below */ }

  // Honeypot: a hidden field people never fill in.
  if (body && typeof body === 'object' && (body as Record<string, unknown>).website) {
    return reply({ ok: true, id: newGiftCardCode() })
  }

  const parsed = parseGiftCardRequest(body)
  if (!parsed.ok) return reply({ ok: false, error: parsed.error }, 400)
  const r = parsed.value

  const db = createServiceClient()

  // This endpoint emails whatever address it is given, so cap how often.
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count } = await db
    .from('gift_cards')
    .select('code', { count: 'exact', head: true })
    .eq('buyer_email', r.buyer_email)
    .gte('created_at', since)
  if ((count || 0) >= PER_EMAIL_PER_HOUR) {
    return reply({ ok: false, error: 'We already have several requests from this email in the last hour. Please text us and we will help directly.' }, 429)
  }

  let code = ''
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const candidate = newGiftCardCode()
    const { error } = await db.from('gift_cards').insert({ ...r, code: candidate })
    if (!error) code = candidate
    else if (error.code !== '23505') {
      console.error(`[gift-cards] insert failed: ${error.message}`)
      return reply({ ok: false, error: 'Could not save your request.' }, 500)
    }
  }
  if (!code) return reply({ ok: false, error: 'Could not save your request.' }, 500)

  const staff = staffEmail(code, r)
  const buyer = buyerEmail(code, r)
  const [staffSent, buyerSent] = await Promise.all([
    sendMail({ to: staffRecipients(), replyTo: r.buyer_email, ...staff }),
    sendMail({ to: r.buyer_email, replyTo: 'info@cruisethecreek.com', ...buyer }),
  ])
  if (!staffSent.ok) console.error(`[gift-cards] ${code} staff email failed: ${staffSent.error}`)
  if (!buyerSent.ok) console.error(`[gift-cards] ${code} buyer email failed: ${buyerSent.error}`)

  await logEmail(db, {
    token: newEmailToken(),
    email: r.buyer_email,
    kind: 'gift_card_request',
    subject: buyer.subject,
    ref: code,
    status: buyerSent.ok ? 'sent' : 'failed',
    error: buyerSent.ok ? null : buyerSent.error,
  })

  return reply({ ok: true, id: code, amount: r.amount, emailed: staffSent.ok && buyerSent.ok })
}
