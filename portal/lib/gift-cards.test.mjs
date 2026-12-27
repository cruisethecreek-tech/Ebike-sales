import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newGiftCardCode, normalizeGiftCardCode, giftCardCodesFromText, parseGiftCardRequest, verifyView, buyerEmail, staffEmail } from './gift-cards.ts'

const good = {
  buyerName: '  Pat Smith ', buyerEmail: 'Pat@Example.com', buyerPhone: '330-555-0100',
  amount: 1500, tier: 'The Trailblazer ($1,500)', termsAgreed: true, deliveryMethod: 'physical',
}

test('codes are GC-XXXX-XXXX without look-alike characters, and differ', () => {
  for (let i = 0; i < 200; i++) {
    const c = newGiftCardCode()
    assert.match(c, /^GC-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/)
  }
  assert.notEqual(newGiftCardCode(), newGiftCardCode())
})

test('typed codes are tidied up', () => {
  assert.equal(normalizeGiftCardCode(' gc-abcd-2345 '), 'GC-ABCD-2345')
  assert.equal(normalizeGiftCardCode('abcd2345'), 'GC-ABCD-2345')
  assert.equal(normalizeGiftCardCode('GC ABCD 2345'), 'GC-ABCD-2345')
  assert.equal(normalizeGiftCardCode('GC-ABC'), null)
  assert.equal(normalizeGiftCardCode(undefined), null)
})

test('a good request parses and is cleaned', () => {
  const r = parseGiftCardRequest(good)
  assert.ok(r.ok)
  assert.equal(r.value.buyer_name, 'Pat Smith')
  assert.equal(r.value.buyer_email, 'pat@example.com')
  assert.equal(r.value.amount, 1500)
  assert.equal(r.value.delivery_method, 'physical')
  assert.equal(r.value.terms_agreed, true)
})

test('bad requests are refused with a reason', () => {
  assert.equal(parseGiftCardRequest(null).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, buyerName: ' ' }).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, buyerEmail: 'nope' }).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, amount: 10 }).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, amount: 'abc' }).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, termsAgreed: false }).ok, false)
  assert.equal(parseGiftCardRequest({ ...good, termsAgreed: 'true' }).ok, true)
})

test('verify hides contact details and the message, and shortens the buyer name', () => {
  const r = parseGiftCardRequest({ ...good, message: 'secret note' })
  const v = verifyView({ ...r.value, code: 'GC-ABCD-2345', status: 'paid', created_at: '2026-12-02T00:00:00Z' })
  assert.equal(v.buyerName, 'Pat S.')
  assert.equal(v.status, 'paid')
  const json = JSON.stringify(v)
  assert.ok(!json.includes('pat@example.com'))
  assert.ok(!json.includes('330-555-0100'))
  assert.ok(!json.includes('secret note'))
})

test('emails carry the code and amount', () => {
  const r = parseGiftCardRequest(good).value
  for (const m of [buyerEmail('GC-ABCD-2345', r), staffEmail('GC-ABCD-2345', r)]) {
    assert.ok(m.subject.includes('GC-ABCD-2345'))
    assert.ok(m.text.includes('$1,500'))
  }
  assert.ok(staffEmail('GC-5WVS-PKTU', r).text.includes('invoice.html?giftcard=GC-5WVS-PKTU'))
})

test('gift card codes are extracted from invoice items and notes', () => {
  assert.deepEqual(
    giftCardCodesFromText(
      [{ description: 'Holiday E-Bike Gift Certificate — The Trailblazer ($1,500) (GC-5WVS-PKTU)', qty: 1, price: 1500 }],
      'Gift Certificate Code: gc-5wvs-pktu · Second card GC-ABCD-2345',
    ),
    ['GC-5WVS-PKTU', 'GC-ABCD-2345'],
  )
  assert.deepEqual(giftCardCodesFromText([{ description: 'Velotric Discover 3', qty: 1, price: 1899 }]), [])
})
