// Gift certificate requests from gift-cards.html (table: gift_cards, 00026).
// Pure helpers only, so they can be tested without Supabase or email.

import { randomInt } from 'crypto'

export const SHOP_PHONE = '330-406-9686'

/** Where the shop's copy of each request goes. Override with GIFT_CARD_STAFF_TO. */
export function staffRecipients(): string[] {
  const raw = process.env.GIFT_CARD_STAFF_TO || 'info@cruisethecreek.com,salesteam@cruisethecreek.com'
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

// No 0/O, 1/I/L: codes get read aloud and typed in from a printed card.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function newGiftCardCode(): string {
  const part = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
  return `GC-${part()}-${part()}`
}

/** Tidy what someone typed on verify.html: case, spaces, missing dashes. */
export function normalizeGiftCardCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const bare = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^GC/, '')
  if (!/^[A-Z0-9]{8}$/.test(bare)) return null
  return `GC-${bare.slice(0, 4)}-${bare.slice(4)}`
}

/** Pull every distinct GC-XXXX-XXXX code mentioned in invoice line items or notes. */
export function giftCardCodesFromText(...inputs: unknown[]): string[] {
  const found = new Set<string>()
  for (const input of inputs) {
    const s = typeof input === 'string' ? input : JSON.stringify(input ?? '')
    for (const m of s.matchAll(/\bGC[\s-]?([A-Z0-9]{4})[\s-]?([A-Z0-9]{4})\b/gi)) {
      const norm = normalizeGiftCardCode(`GC-${m[1]}-${m[2]}`)
      if (norm) found.add(norm)
    }
  }
  return [...found]
}

export const MIN_AMOUNT = 50
export const MAX_AMOUNT = 20000

export type GiftCardRequest = {
  amount: number
  tier: string | null
  bonus_perks: string | null
  buyer_name: string
  buyer_phone: string | null
  buyer_email: string
  recipient_name: string | null
  occasion: string | null
  message: string | null
  delivery_method: 'digital' | 'physical'
  spring_target: string | null
  bike_interests: string | null
  terms_agreed: boolean
}

/** Validate the form body. Returns the row to insert, or a message for the buyer. */
export function parseGiftCardRequest(body: unknown): { ok: true; value: GiftCardRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Missing form details.' }
  const b = body as Record<string, unknown>
  const text = (v: unknown, max: number) => {
    if (typeof v !== 'string' && typeof v !== 'number') return null
    const s = String(v).trim()
    return s ? s.slice(0, max) : null
  }

  const buyerName = text(b.buyerName, 120)
  const buyerEmail = text(b.buyerEmail, 320)?.toLowerCase() || null
  const amount = Math.round(Number(b.amount) * 100) / 100
  const terms = b.termsAgreed === true || String(b.termsAgreed).toLowerCase() === 'true'

  if (!buyerName) return { ok: false, error: 'Please enter your name.' }
  if (!buyerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
    return { ok: false, error: 'Please enter a valid email address.' }
  }
  if (!Number.isFinite(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    return { ok: false, error: `Gift amount must be between $${MIN_AMOUNT} and $${MAX_AMOUNT.toLocaleString()}.` }
  }
  if (!terms) return { ok: false, error: 'Please agree to the gift certificate terms.' }

  return {
    ok: true,
    value: {
      amount,
      tier: text(b.tier, 120),
      bonus_perks: text(b.bonusPerks, 300),
      buyer_name: buyerName,
      buyer_phone: text(b.buyerPhone, 40),
      buyer_email: buyerEmail,
      recipient_name: text(b.recipientName, 120),
      occasion: text(b.occasion, 80),
      message: text(b.message, 1000),
      delivery_method: b.deliveryMethod === 'physical' ? 'physical' : 'digital',
      spring_target: text(b.springTarget, 80),
      bike_interests: text(b.bikeInterests, 300),
      terms_agreed: true,
    },
  }
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const presentation = (m: string) =>
  m === 'physical' ? 'Deluxe Presentation Envelope (pickup or mailed)' : 'Printable digital PDF'

export function staffEmail(code: string, r: GiftCardRequest) {
  return {
    subject: `🎁 New E-Bike Gift Card Request: ${money(r.amount)} from ${r.buyer_name} (${code})`,
    text: [
      `NEW HOLIDAY E-BIKE GIFT CARD REQUEST — ${code}`,
      '',
      `AMOUNT / TIER: ${money(r.amount)} (${r.tier || 'n/a'})`,
      `BONUS INCLUDED: ${r.bonus_perks || 'n/a'}`,
      '',
      'BUYER',
      `  Name:  ${r.buyer_name}`,
      `  Phone: ${r.buyer_phone || '(none)'}`,
      `  Email: ${r.buyer_email}`,
      '',
      'GIFT',
      `  For:            ${r.recipient_name || '(not specified)'}`,
      `  Occasion:       ${r.occasion || '(not specified)'}`,
      `  Message:        ${r.message || '(none)'}`,
      `  Presentation:   ${presentation(r.delivery_method)}`,
      `  Spring rollout: ${r.spring_target || '(not specified)'}`,
      `  Bike interests: ${r.bike_interests || '(none)'}`,
      '  Terms accepted: Yes',
      '',
      'ACTION REQUIRED',
      `Send ${r.buyer_name} a Stripe payment link for ${money(r.amount)}.`,
      `Open pre-filled invoice: https://www.cruisethecreek.com/invoice.html?giftcard=${code}`,
      `Once paid, set status to "paid" on ${code} in the gift_cards table and issue the certificate.`,
    ].join('\n'),
  }
}

export function buyerEmail(code: string, r: GiftCardRequest) {
  return {
    subject: `We received your E-Bike Gift Certificate request — Cruise the Creek (${code})`,
    text: [
      `Hi ${r.buyer_name},`,
      '',
      'Thank you for reserving a Cruise the Creek E-Bike Gift Certificate!',
      '',
      `YOUR RESERVATION (${code})`,
      `• Value: ${money(r.amount)} toward any e-bike`,
      `• Included perks: ${r.bonus_perks || 'Spring-Start Warranty Lock'}`,
      `• Spring-Start Guarantee: factory warranty activation is held until your spring rollout (${r.spring_target || 'Spring 2027'})`,
      `• Recipient: ${r.recipient_name || 'Gift recipient'}`,
      '',
      'WHAT HAPPENS NEXT',
      '1. Our team reviews your gift details.',
      '2. We text or email you a secure Stripe payment link to complete the purchase.',
      `3. Once payment is confirmed, we send your gift certificate (${presentation(r.delivery_method)}).`,
      '',
      'Your certificate keeps 100% of its cash face value and all Cruise the Creek shop bonuses. In spring, bike selection and purchase reflect the manufacturer pricing in effect at redemption.',
      '',
      `Questions, or need it rushed for a holiday? Text or call us at ${SHOP_PHONE}.`,
      '',
      'Warmly,',
      'The Cruise the Creek Team',
      '6685 Kirk Rd, Canfield, OH 44406',
      'cruisethecreek.com',
    ].join('\n'),
  }
}

export type GiftCardRow = GiftCardRequest & { code: string; status: string; created_at: string }

/**
 * What verify.html is told about a certificate. Anyone holding the code can
 * ask, so this leaves out the buyer's contact details and personal message,
 * and shortens the buyer's name to first name and last initial.
 */
export function verifyView(row: GiftCardRow) {
  const parts = row.buyer_name.trim().split(/\s+/)
  const buyer = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0]
  return {
    ok: true,
    found: true,
    id: row.code,
    status: row.status,
    amount: Number(row.amount),
    tier: row.tier || 'Holiday E-Bike Certificate',
    buyerName: buyer || 'Verified Purchaser',
    recipientName: row.recipient_name || 'Valued Cyclist',
    springTarget: row.spring_target || 'Spring 2027',
    bonusPerks: row.bonus_perks || 'Free Creek Ready™ Professional Assembly',
    occasion: row.occasion || 'Holiday',
    timestamp: row.created_at,
  }
}
