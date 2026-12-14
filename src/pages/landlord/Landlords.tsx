import { useState } from 'react'
import { Navigate } from 'react-router'
import { ShieldCheck } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import { listLandlordAccounts, setLandlordAccess } from '../../services/access'
import { Badge, Button, Card, EmptyState, ErrorBanner, PageHeader, Spinner } from '../../components/ui'

/** App owner only: approve, reject or block landlord accounts. The database enforces this too. */
export default function Landlords() {
  const { profile } = useAuth()
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(() => listLandlordAccounts(), [])
  if (!profile?.is_app_owner) return <Navigate to="/app" replace />

  const act = async (id: string, status: 'approved' | 'rejected') => {
    setBusy(id + status); setActionError(null)
    try { await setLandlordAccess(id, status); await reload() } catch (e) { setActionError(friendlyError(e)) } finally { setBusy(null) }
  }

  return (
    <>
      <PageHeader title="Landlord accounts" description="As the RentMate owner, you decide who can use RentMate as a landlord. New sign-ups wait here until you approve them." />
      {actionError && <ErrorBanner message={actionError} />}
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length <= 1 && (
        <EmptyState icon={<ShieldCheck className="size-10" />} title="No other landlords yet" description="When someone signs up as a landlord, they appear here for your approval." />
      )}
      {data && data.length > 1 && (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{l.full_name || 'No name given'} {l.is_app_owner && <Badge tone="blue">You, owner</Badge>}</p>
                  <p className="truncate text-xs text-slate-500">{l.email}{l.phone ? ` · ${l.phone}` : ''} · signed up {formatDateTime(l.created_at)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {l.access_status === 'approved' && <Badge tone="green">Approved</Badge>}
                  {l.access_status === 'pending' && <Badge tone="amber">Waiting</Badge>}
                  {l.access_status === 'rejected' && <Badge tone="red">Blocked</Badge>}
                  {!l.is_app_owner && l.access_status !== 'approved' && (
                    <Button loading={busy === l.id + 'approved'} onClick={() => act(l.id, 'approved')}>Approve</Button>
                  )}
                  {!l.is_app_owner && l.access_status !== 'rejected' && (
                    <Button variant="secondary" loading={busy === l.id + 'rejected'} onClick={() => act(l.id, 'rejected')}>
                      {l.access_status === 'pending' ? 'Reject' : 'Block'}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
