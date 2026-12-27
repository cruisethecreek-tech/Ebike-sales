'use server'

import { createClient } from '@/lib/supabase/server'
import { requireAdminUser } from '@/lib/require-admin'
import { revalidatePath } from 'next/cache'
import { APPS_SCRIPT_CMS_URL } from '@/lib/constants'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { notifyReferrerOfPaidPurchase } from '@/lib/referral-email'
import { removeInvoiceFromSheet } from '@/lib/invoice-removal'
import { giftCardCodesFromText } from '@/lib/gift-cards'

export type StatusResult = {
  ok: boolean
  message?: string
  sheetSynced?: boolean
  /** The Sheet never answered. The change may or may not have landed. */
  unknown?: boolean
}

/**
 * Push a status change to the Google Sheet.
 *
 * The Sheet is the system of record for invoicing — invoice.html and
 * balance.html bill from it, and the portal holds a mirror. Marking an
 * invoice paid only in Supabase therefore changed nothing real; it repainted
 * a badge while the Sheet still showed a balance owing.
 *
 * setInvoiceStatus writes status, zeroes balanceDue when paid, and appends a
 * dated note to paymentNotes. It sends NO email: nothing on this path touches
 * MailApp or GmailApp, and no Stripe call is made. That matters because this
 * is used to audit historical invoices, and a customer receiving a fresh bill
 * for something they settled months ago would be worse than the bug.
 *
 * Called from the server, so no CORS and no JSONP — just read the JSON back.
 */
async function syncStatusToSheet(
  invoiceNumber: string,
  status: string
): Promise<{ ok: boolean; error?: string; unknown?: boolean }> {
  if (!invoiceNumber) return { ok: false, error: 'this invoice has no number, so the Sheet row cannot be found' }

  const url =
    `${APPS_SCRIPT_CMS_URL}?action=setInvoiceStatus` +
    `&invoiceNumber=${encodeURIComponent(invoiceNumber)}` +
    `&status=${encodeURIComponent(status)}` +
    `&method=${encodeURIComponent('portal')}`

  // Apps Script is slow to start and gets slower under a run of back-to-back
  // requests: at 10s, 16 of 55 in one bulk pass ran out of time. Give it room,
  // and try once more before giving up — the retry usually lands.
  let lastErr = 'unknown'
  for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(attempt === 0 ? 25_000 : 40_000),
    })
    const text = await res.text()

    // setInvoiceStatus replies as JSONP when a callback is given and plain
    // JSON when not, so find the object either way.
    const a = text.indexOf('{')
    const b = text.lastIndexOf('}')
    if (a === -1) return { ok: false, error: 'the Sheet did not return JSON' }

    const data = JSON.parse(text.slice(a, b + 1))
    if (data.status === 'ok' || data.ok === true) return { ok: true }
    // A refusal is an answer, not a transport problem — do not retry it.
    return { ok: false, error: String(data.message || data.error || 'the Sheet refused the change') }
  } catch (err: any) {
    lastErr = err?.message || String(err)
    const timedOut = /timeout|aborted/i.test(lastErr)
    if (!timedOut) break
    // Fall through and retry once.
  }
  }

  // A timeout means the answer never came back. It does NOT mean the write
  // failed — Apps Script may well have saved the row and simply been slow to
  // say so. Reporting that as "could not write" is as wrong as reporting it
  // as success, so say what is actually known.
  if (/timeout|aborted/i.test(lastErr)) {
    return { ok: false, unknown: true, error: 'the Sheet did not answer in time — the change may or may not have been saved' }
  }
  return { ok: false, error: lastErr }
}

export async function updateInvoiceStatus(
  _prev: StatusResult | null,
  formData: FormData
): Promise<StatusResult> {
  await requireAdminUser()

  const invoiceId = String(formData.get('invoice_id') || '').trim()
  const status = String(formData.get('status') || '').trim()

  if (!invoiceId || !status) return { ok: false, message: 'Nothing to update.' }

  const supabase = await createClient()

  const updateData: any = { status }
  updateData.paid_at = status === 'paid' ? new Date().toISOString() : null

  const { data: rows, error } = await supabase
    .from('invoices')
    .update(updateData)
    .eq('id', invoiceId)
    .select('invoice_number, customer_id, items')

  if (error) return { ok: false, message: error.message }
  if (!rows || rows.length === 0) {
    return { ok: false, message: 'Nothing changed — the database refused the update for this account.' }
  }

  // Marked paid here rather than in the generator: if this customer was
  // referred, this may be the purchase their referrer should hear about.
  // Also activate any GC-XXXX-XXXX gift certificates invoiced on this order.
  let referralNote = ''
  if (status === 'paid') {
    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
    const gcCodes = giftCardCodesFromText(rows[0].items)
    if (gcCodes.length > 0) {
      await service
        .from('gift_cards')
        .update({ status: 'paid' })
        .in('code', gcCodes)
        .eq('status', 'pending_payment')
    }
    if (rows[0].customer_id) {
      const outcome = await notifyReferrerOfPaidPurchase(service, String(rows[0].customer_id))
      if (outcome.startsWith('email failed')) console.warn(`[referral email] ${outcome}`)
      // Say what happened to the referrer's email, so a failed one is not silent.
      if (outcome === 'sent') referralNote = ' Their referrer was emailed a thank-you.'
      else if (outcome.startsWith('email failed') || outcome === 'referrer has no email on file') {
        referralNote = ` The referral thank-you to their referrer was not sent (${outcome}); save Paid again to retry.`
      }
    }
  }

  const invoiceNumber = String(rows[0].invoice_number || '')
  const sheet = await syncStatusToSheet(invoiceNumber, status)

  revalidatePath('/admin/invoices')
  revalidatePath(`/admin/invoices/${invoiceId}`)
  revalidatePath('/admin/customers')
  revalidatePath('/dashboard/invoices')

  if (!sheet.ok) {
    // Deliberately still ok:false. The portal and the Sheet now disagree, and
    // the Sheet is the one that bills — saying "saved" here is exactly the
    // cosmetic success this change exists to eliminate.
    return {
      ok: false,
      sheetSynced: false,
      message:
        `Portal updated to "${status}", but the Google Sheet was NOT updated ` +
        `(${sheet.error}). The Sheet is what bills, so ${invoiceNumber || 'this invoice'} ` +
        `is not really ${status} yet — change it in the invoice generator, or retry.` + referralNote,
    }
  }

  return {
    ok: true,
    sheetSynced: true,
    message: `${invoiceNumber} set to ${status} in both the portal and the Sheet.${referralNote}`,
  }
}

/**
 * Push the status the portal ALREADY holds to the Sheet, changing nothing here.
 *
 * Needed because the status buttons disable the option that is already
 * current, so an invoice the portal calls paid while the Sheet still calls it
 * pending could only be fixed by toggling to another status and back — which
 * writes a wrong status to the Sheet, however briefly, and leaves two
 * misleading lines in paymentNotes.
 *
 * This is the repair for every invoice that was marked paid before the portal
 * started telling the Sheet anything. It is idempotent: pushing a status the
 * Sheet already holds just rewrites the same value.
 *
 * Reads from Supabase, writes only to the Sheet. Sends no email, for the same
 * reason updateInvoiceStatus does not.
 */
export async function resyncStatusToSheet(
  _prev: StatusResult | null,
  formData: FormData
): Promise<StatusResult> {
  await requireAdminUser()

  const invoiceId = String(formData.get('invoice_id') || '').trim()
  if (!invoiceId) return { ok: false, message: 'No invoice was specified.' }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('invoices')
    .select('invoice_number, status')
    .eq('id', invoiceId)
    .single()

  if (error) return { ok: false, message: error.message }
  if (!data) return { ok: false, message: 'That invoice is no longer in the portal.' }

  const invoiceNumber = String(data.invoice_number || '')
  const status = String(data.status || '')
  if (!status) return { ok: false, message: 'This invoice has no status to push.' }

  const sheet = await syncStatusToSheet(invoiceNumber, status)
  if (!sheet.ok) {
    return {
      ok: false,
      sheetSynced: false,
      unknown: sheet.unknown === true,
      message: `${invoiceNumber || 'This invoice'}: ${sheet.error}`,
    }
  }

  // Nothing in Supabase changed, so only the views that show Sheet-derived
  // state need refreshing — but revalidate anyway so the page reflects a
  // known-good state rather than a stale render.
  revalidatePath(`/admin/invoices/${invoiceId}`)

  return {
    ok: true,
    sheetSynced: true,
    message: `Pushed "${status}" to the Sheet for ${invoiceNumber}. Nothing in the portal changed.`,
  }
}

/**
 * Delete an invoice from the portal.
 *
 * Returns a result instead of void, because the previous version could not
 * fail visibly. RLS on public.invoices had select, insert and update policies
 * for admins but no delete policy, and Postgres does not error when no policy
 * matches — it deletes nothing and reports success. The action discarded the
 * response, revalidated the path, and the row rendered again exactly where it
 * had been. Two clicks, a red "Confirm delete", and no effect of any kind.
 *
 * So: ask for the deleted rows back. Zero rows with no error is the signature
 * of an RLS refusal, and it is reported as one rather than swallowed.
 *
 * Once the portal copy is gone, the Google Sheet row goes too. Deleting only
 * the portal copy left the invoice in the generator, where the next save of
 * it synced it straight back, so a test invoice could never be got rid of.
 * If the Sheet cannot be reached the portal delete still stands and the
 * message says which row is left.
 */
export type DeleteInvoiceResult = { ok: boolean; message?: string }

export async function adminDeleteInvoice(
  _prev: DeleteInvoiceResult | null,
  formData: FormData
): Promise<DeleteInvoiceResult> {
  await requireAdminUser()

  const invoiceId = ((formData.get('invoice_id') as string) || '').trim()
  if (!invoiceId) return { ok: false, message: 'No invoice was specified.' }

  const supabase = await createClient()
  const { data: before } = await supabase
    .from('invoices')
    .select('invoice_number')
    .eq('id', invoiceId)
    .maybeSingle()
  const { data, error } = await supabase
    .from('invoices')
    .delete()
    .eq('id', invoiceId)
    .select('id')

  if (error) {
    return { ok: false, message: error.message }
  }
  if (!data || data.length === 0) {
    return {
      ok: false,
      message:
        'Nothing was deleted. The invoice is either already gone or the database ' +
        'refused the delete for this account.',
    }
  }

  revalidatePath('/admin/invoices')
  revalidatePath('/admin/customers')
  revalidatePath('/dashboard/invoices')

  const num = String(before?.invoice_number || '').trim()
  // WIX- orders were imported from a CSV and have no Sheet row.
  if (!num || /^WIX-/i.test(num)) return { ok: true }
  const sheet = await removeInvoiceFromSheet(APPS_SCRIPT_CMS_URL, num)
  if (!sheet.ok) {
    return {
      ok: true,
      message:
        `${num} was removed from the portal, but its Google Sheet row could not be removed ` +
        `(${sheet.error}). Delete that row by hand, or the invoice generator will keep listing it.`,
    }
  }
  return { ok: true }
}
