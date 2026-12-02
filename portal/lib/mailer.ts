// Sends email through Resend (https://resend.com) instead of the Apps Script.
//
// Needs two environment variables on the portal's Vercel project:
//   RESEND_API_KEY  the API key from resend.com
//   MAIL_FROM       e.g. "Cruise the Creek <info@cruisethecreek.com>"; the
//                   domain must be verified in Resend (a DNS record)
//
// Never throws: callers decide what a failed send means for them.

export type Mail = {
  to: string | string[]
  subject: string
  text: string
  html?: string
  replyTo?: string
}

export type MailResult = { ok: true; id: string } | { ok: false; error: string }

export function mailerConfigured(): boolean {
  return !!(process.env.RESEND_API_KEY || '').trim() && !!(process.env.MAIL_FROM || '').trim()
}

export async function sendMail(mail: Mail): Promise<MailResult> {
  const key = (process.env.RESEND_API_KEY || '').trim()
  const from = (process.env.MAIL_FROM || '').trim()
  if (!key || !from) return { ok: false, error: 'Email is not configured (RESEND_API_KEY / MAIL_FROM).' }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: Array.isArray(mail.to) ? mail.to : [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
        ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
      }),
    })
    const body = (await res.json().catch(() => null)) as { id?: string; message?: string } | null
    if (!res.ok || !body?.id) {
      return { ok: false, error: `Resend ${res.status}: ${body?.message || 'no id returned'}` }
    }
    return { ok: true, id: body.id }
  } catch (err) {
    return { ok: false, error: `Resend request failed: ${err}` }
  }
}
