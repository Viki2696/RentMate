import { useState } from 'react'
import { Landmark } from 'lucide-react'
import { formatDate, formatMoney } from '../lib/format'
import { depositLineIsOut, depositLineLabel, fromPaise, toPaise } from '../lib/money'
import type { DepositTransaction } from '../lib/types'
import { reverseDeposit } from '../services/billing'
import { updateOccupancy } from '../services/occupancies'
import { DepositForm, ReasonForm } from './forms/BillingForms'
import { AgreedDepositForm, RemoveAgreedDeposit } from './forms/AgreedDepositForms'
import { Button, Card, Modal } from './ui'

/** Deposit entries. A deleted entry stays, crossed out, with the reason; an edited one says what it was before. */
export function DepositLines({ txns, onEdit, onDelete }: {
  txns: DepositTransaction[]; onEdit?: (d: DepositTransaction) => void; onDelete?: (d: DepositTransaction) => void
}) {
  const deletedBy = new Map(txns.filter((d) => d.reverses_id).map((d) => [d.reverses_id, d]))
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {txns.filter((d) => d.type !== 'reversal').map((d) => {
        const deleted = deletedBy.get(d.id)
        const lastEdit = d.edits.at(-1)
        const canChange = (d.type === 'received' || d.type === 'additional') && !d.from_charge_id && !deleted
        return (
          <li key={d.id} className={`flex items-start justify-between gap-3 py-2 ${deleted ? 'text-slate-500' : ''}`}>
            <span className="min-w-0 break-words">
              <span className={deleted ? 'line-through' : ''}>{depositLineLabel(d)} · {formatDate(d.transaction_date)}</span>
              {d.reason && <span className="block text-xs text-slate-500">{d.reason}</span>}
              {lastEdit && !deleted && (
                <span className="block text-xs text-slate-500">
                  Edited {formatDate(lastEdit.at)}, was {formatMoney(lastEdit.old_amount)} on {formatDate(lastEdit.old_date)}: {lastEdit.reason}
                </span>
              )}
              {deleted && <span className="block text-xs">Deleted {formatDate(deleted.transaction_date)}: {deleted.reason}</span>}
            </span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <span className={`font-medium ${deleted ? 'line-through' : ''}`}>{depositLineIsOut(d.type) ? '−' : ''}{formatMoney(d.amount)}</span>
              {canChange && (onEdit || onDelete) && (
                <span className="flex gap-3 text-xs">
                  {onEdit && <button type="button" className="text-brand-700 underline" onClick={() => onEdit(d)}>Edit</button>}
                  {onDelete && <button type="button" className="text-red-700 underline" onClick={() => onDelete(d)}>Delete</button>}
                </span>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Landlord: one tenancy's deposit, with record, edit and delete. Use only while it is not settled.
 * After move-out the agreed amount is locked, but wrong entries can still be corrected.
 */
export function DepositCard({ occupancyId, agreed, held, txns, agreedLocked, bare, onChanged }: {
  occupancyId: string; agreed: string | number; held: string | number; txns: DepositTransaction[]
  agreedLocked?: boolean; bare?: boolean; onChanged: () => void
}) {
  const [modal, setModal] = useState<'record' | 'agreed' | 'remove-agreed' | null>(null)
  const [fixing, setFixing] = useState<{ txn: DepositTransaction; mode: 'edit' | 'delete' } | null>(null)
  const done = () => { setModal(null); setFixing(null); onChanged() }
  const missing = fromPaise(Math.max(0, toPaise(agreed) - toPaise(held)))
  const hasAgreed = toPaise(agreed) > 0
  const setAgreed = async (amount: string) => { await updateOccupancy(occupancyId, { deposit_agreed: amount }); done() }

  const body = (
    <>
      <div className="mb-2 flex items-center justify-between gap-2">
        {bare ? <span className="text-sm text-slate-600">Held: <strong>{formatMoney(held)}</strong></span> : <h3 className="text-sm font-semibold">Security deposit</h3>}
        <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => setModal('record')}><Landmark className="size-3.5" /> Record deposit</Button>
      </div>
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2 text-sm">
        <span>Agreed amount</span>
        <span className="flex flex-col items-end gap-1">
          <span className="font-medium">{formatMoney(agreed)}</span>
          {!agreedLocked && (
            <span className="flex gap-3 text-xs">
              <button type="button" aria-label="Edit agreed amount" className="text-brand-700 underline" onClick={() => setModal('agreed')}>Edit</button>
              {hasAgreed && <button type="button" aria-label="Delete agreed amount" className="text-red-700 underline" onClick={() => setModal('remove-agreed')}>Delete</button>}
            </span>
          )}
        </span>
      </div>
      {txns.length === 0 ? <p className="pt-2 text-sm text-slate-500">No deposit received yet.</p> : (
        <DepositLines txns={txns} onEdit={(txn) => setFixing({ txn, mode: 'edit' })} onDelete={(txn) => setFixing({ txn, mode: 'delete' })} />
      )}
    </>
  )

  return (
    <>
      {bare ? body : <Card className="p-4">{body}</Card>}
      <Modal open={modal === 'record'} onClose={() => setModal(null)} title="Record deposit">
        <DepositForm occupancyId={occupancyId} suggested={missing} onCancel={() => setModal(null)} onDone={done} />
      </Modal>
      <Modal open={modal === 'agreed'} onClose={() => setModal(null)} title="Edit agreed deposit">
        <AgreedDepositForm agreed={String(agreed)} onCancel={() => setModal(null)} onSubmit={setAgreed} />
      </Modal>
      <Modal open={modal === 'remove-agreed'} onClose={() => setModal(null)} title="Delete agreed deposit?">
        <RemoveAgreedDeposit agreed={agreed} held={held} onCancel={() => setModal(null)} onConfirm={() => setAgreed('0')} />
      </Modal>
      <Modal open={fixing?.mode === 'edit'} onClose={() => setFixing(null)} title="Edit deposit entry">
        {fixing && <DepositForm occupancyId={occupancyId} editing={fixing.txn} onCancel={() => setFixing(null)} onDone={done} />}
      </Modal>
      <Modal open={fixing?.mode === 'delete'} onClose={() => setFixing(null)} title="Delete deposit entry">
        {fixing && (
          <ReasonForm
            intro={`Delete the ${formatMoney(fixing.txn.amount)} deposit received on ${formatDate(fixing.txn.transaction_date)}? It no longer counts as held. It stays in the history, crossed out, and the tenant can see the reason.`}
            label="Reason" submitLabel="Delete deposit" onCancel={() => setFixing(null)}
            onSubmit={async (r) => { await reverseDeposit(fixing.txn.id, r); done() }}
          />
        )}
      </Modal>
    </>
  )
}
