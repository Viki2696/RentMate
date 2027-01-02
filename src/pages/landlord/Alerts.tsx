import type { ComponentType } from 'react'
import { Link } from 'react-router'
import { Bell, IdCard, ImageUp, KeyRound, Phone, Receipt, Wrench } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDateTime } from '../../lib/format'
import { listAlerts, markAlertsSeen, type AlertKind } from '../../services/alerts'
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, Spinner, cx } from '../../components/ui'
import { PhoneAlerts } from '../../components/PhoneAlerts'

const ICON: Record<AlertKind, ComponentType<{ className?: string }>> = {
  payment_proof: ImageUp, request: Wrench, document: IdCard, receipt: Receipt, contact: Phone, sign_in: KeyRound,
}

/** Everything tenants did, newest first. */
export default function Alerts() {
  const { data, error, loading, reload } = useAsync(async () => {
    const alerts = await listAlerts()
    const before = await markAlertsSeen()
    window.dispatchEvent(new Event('rentmate-alerts-seen'))
    return { alerts, before: before ? new Date(before) : null }
  }, [])
  return (
    <>
      <PageHeader title="Alerts" description="What your tenants did: payments sent, requests, documents, receipts downloaded." />
      <PhoneAlerts />
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.alerts.length === 0 && <EmptyState icon={<Bell className="size-10" />} title="No alerts yet" description="When a tenant sends a payment screenshot, raises a request or uploads a document, it shows here." />}
      {data && data.alerts.length > 0 && (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.alerts.map((a) => {
              const Icon = ICON[a.kind]
              const fresh = !data.before || new Date(a.created_at) > data.before
              return (
                <li key={a.id}>
                  <Link to={a.link} className={cx('flex items-start gap-3 px-4 py-3 hover:bg-slate-50', fresh && 'bg-brand-50/60')}>
                    <Icon className="mt-0.5 size-5 shrink-0 text-slate-500" />
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block font-medium">{a.title}</span>
                      {a.body && <span className="block break-words text-slate-600">{a.body}</span>}
                      <span className="block text-xs text-slate-500">{formatDateTime(a.created_at)}</span>
                    </span>
                    {fresh && <Badge tone="blue">New</Badge>}
                  </Link>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </>
  )
}
