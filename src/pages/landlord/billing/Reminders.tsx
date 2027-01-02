import { useState } from 'react'
import { Link } from 'react-router'
import { BellRing, Copy, MessageCircle } from 'lucide-react'
import { landlordName } from '../../../lib/roles'
import { useAuth } from '../../../auth/AuthProvider'
import { useAsync } from '../../../lib/useAsync'
import { friendlyError } from '../../../lib/errors'
import { formatDate, formatDateTime, formatMoney } from '../../../lib/format'
import { shareTenantLink } from '../../../services/tenantLinks'
import { listTenantsWithLogin } from '../../../services/access'
import { getReminderCandidates, logReminder, whatsappNumber, type ReminderCandidate } from '../../../services/reports'
import { Badge, Button, Card, EmptyState, ErrorBanner, Select, Spinner } from '../../../components/ui'

export function reminderText(c: ReminderCandidate, landlordName: string): string {
  const first = c.full_name.split(' ')[0]
  const where = c.unit_label ? ` for ${c.property_name ?? ''} ${c.unit_label}`.replace('  ', ' ') : ''
  const overdue = Number(c.overdue_amount) > 0
  const line = overdue
    ? `${formatMoney(c.amount_due)} is due${where}, including ${formatMoney(c.overdue_amount)} that was due on ${formatDate(c.oldest_due_date)}.`
    : `${formatMoney(c.amount_due)} is due${where} on ${formatDate(c.next_due_date ?? c.oldest_due_date)}.`
  return `Hello ${first}, a friendly reminder from ${landlordName || 'your landlord'}: ${line} Please pay at your earliest convenience and let me know once done. Thank you!`
}

/** Tenants to remind: unpaid now or due soon. RentMate prepares the message; you send it from your phone. */
export function RemindersTab() {
  const { profile } = useAuth()
  const [days, setDays] = useState(3)
  const [withLink, setWithLink] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const [list, logins] = await Promise.all([getReminderCandidates(days), listTenantsWithLogin()])
    return list.map((c) => ({ ...c, hasLogin: logins.has(c.tenant_id) }))
  }, [days])

  async function send(c: ReminderCandidate & { hasLogin: boolean }, channel: 'whatsapp' | 'copied') {
    setMsg(null)
    // Phones only allow a new tab straight from the tap, so open it first and fill it in after.
    const tab = channel === 'whatsapp' ? window.open('', '_blank') : null
    try {
      // Someone who has moved out can still owe money but no longer has a link: send the plain message.
      const link = withLink && !c.hasLogin ? await shareTenantLink(c.tenant_id).catch(() => null) : null
      const text = reminderText(c, landlordName(profile)) + (link ? `\n\nSee your bill and receipts, or send your payment screenshot, on your private link: ${link}` : '')
      if (channel === 'whatsapp') {
        const n = whatsappNumber(c.phone)
        const url = `https://wa.me/${n ?? ''}?text=${encodeURIComponent(text)}`
        if (tab) { tab.opener = null; tab.location.href = url } else window.location.href = url
      } else {
        await navigator.clipboard.writeText(text)
        setCopied(c.tenant_id)
      }
      await logReminder(c.tenant_id, channel, c.amount_due)
      await reload()
    } catch (e) {
      tab?.close()
      setMsg(friendlyError(e))
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">Tenants with unpaid bills, or bills due soon. Tap WhatsApp to send a ready-made message from your phone.</p>
        <label className="flex items-center gap-2 text-sm text-slate-600">Include bills due within
          <Select className="w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Days ahead">
            <option value={0}>overdue only</option><option value={3}>3 days</option><option value={7}>7 days</option><option value={31}>31 days</option>
          </Select>
        </label>
      </div>
      <label className="mb-4 flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" className="size-4" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} /> Add each tenant's private link, so one tap shows the bill
      </label>
      {msg && <div className="mb-3"><ErrorBanner message={msg} /></div>}
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState icon={<BellRing className="size-10" />} title="Nobody to remind" description="Everyone has paid what is due. 🎉" />}
      {data && data.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.map((c) => (
            <Card key={c.tenant_id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <Link to={`/app/tenants/${c.tenant_id}`} className="font-medium text-brand-700 underline">{c.full_name}</Link>
                  <p className="text-xs text-slate-500">{[c.property_name, c.unit_label].filter(Boolean).join(' ')} · {c.phone}</p>
                </div>
                <div className="text-right">
                  <p className="font-semibold">{formatMoney(c.amount_due)}</p>
                  {Number(c.overdue_amount) > 0 ? <Badge tone="red">{formatMoney(c.overdue_amount)} overdue</Badge> : <Badge tone="amber">Due {formatDate(c.next_due_date)}</Badge>}
                </div>
              </div>
              <p className="mt-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-700">{reminderText(c, landlordName(profile))}{withLink && !c.hasLogin && <span className="mt-1 block text-slate-500">+ their private link</span>}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button onClick={() => send(c, 'whatsapp')} disabled={!whatsappNumber(c.phone)}><MessageCircle className="size-4" /> WhatsApp</Button>
                <Button variant="secondary" onClick={() => send(c, 'copied')}><Copy className="size-4" /> {copied === c.tenant_id ? 'Copied' : 'Copy message'}</Button>
                <span className="text-xs text-slate-500">{c.last_reminded_at ? `Last reminded ${formatDateTime(c.last_reminded_at)}` : 'Not reminded yet'}</span>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}
