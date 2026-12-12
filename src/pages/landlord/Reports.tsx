import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Download, Printer } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDate, formatMoney, todayISO } from '../../lib/format'
import { addMonths, CHARGE_LABEL, formatPeriod, METHOD_LABEL, monthStart } from '../../lib/money'
import { csvMoney, downloadCsv, toCsv, type CsvColumn } from '../../lib/csv'
import { getReport, type Report } from '../../services/reports'
import { Button, Card, ErrorBanner, Field, Input, PageHeader, Select, Spinner } from '../../components/ui'

type Preset = 'this_month' | 'last_month' | 'this_fy' | 'last_fy' | 'this_year' | 'custom'
const PRESET_LABEL: Record<Preset, string> = {
  this_month: 'This month', last_month: 'Last month', this_fy: 'This financial year (Apr–Mar)',
  last_fy: 'Last financial year', this_year: 'This calendar year', custom: 'Custom dates',
}

function dayBefore(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

export function rangeFor(preset: Preset, today = todayISO()): [string, string] {
  const m = monthStart(today)
  const y = Number(today.slice(0, 4))
  const fyStart = Number(today.slice(5, 7)) >= 4 ? y : y - 1
  switch (preset) {
    case 'this_month': return [m, today]
    case 'last_month': return [addMonths(m, -1), dayBefore(m)]
    case 'this_fy': return [`${fyStart}-04-01`, today]
    case 'last_fy': return [`${fyStart - 1}-04-01`, `${fyStart}-03-31`]
    case 'this_year': return [`${y}-01-01`, today]
    default: return [m, today]
  }
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'red' | 'green' }) {
  return (
    <Card className="p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${tone === 'red' ? 'text-red-700' : tone === 'green' ? 'text-emerald-700' : ''}`}>{value}</p>
      {sub && <p className="text-xs text-slate-500">{sub}</p>}
    </Card>
  )
}

/** A report table with its own CSV download. */
function Section<T>({ title, rows, columns, file, empty, children }: {
  title: string; rows: T[]; columns: (CsvColumn<T> & { show: (r: T) => ReactNode; align?: 'right' })[]; file: string; empty: string; children?: ReactNode
}) {
  return (
    <Card className="break-inside-avoid p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {rows.length > 0 && (
          <Button variant="ghost" className="min-h-8 px-2 text-xs print:hidden" onClick={() => downloadCsv(file, toCsv(rows, columns))}>
            <Download className="size-3.5" /> CSV
          </Button>
        )}
      </div>
      {children}
      {rows.length === 0 ? <p className="text-sm text-slate-500">{empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>{columns.map((c) => <th key={c.header} className={`py-1 pr-2 ${c.align === 'right' ? 'text-right' : ''}`}>{c.header}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={i}>{columns.map((c) => <td key={c.header} className={`py-1.5 pr-2 ${c.align === 'right' ? 'whitespace-nowrap text-right' : ''}`}>{c.show(r)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

const money = (key: string) => ({ value: (r: Record<string, unknown>) => csvMoney(r[key] as number), show: (r: Record<string, unknown>) => formatMoney(r[key] as number), align: 'right' as const })

export default function Reports() {
  const [params, setParams] = useSearchParams()
  const preset = (params.get('range') as Preset) || 'this_month'
  const [customFrom, setCustomFrom] = useState(params.get('from') ?? monthStart(todayISO()))
  const [customTo, setCustomTo] = useState(params.get('to') ?? todayISO())
  const [from, to] = preset === 'custom' ? [params.get('from') ?? customFrom, params.get('to') ?? customTo] : rangeFor(preset)
  const { data, error, loading, reload } = useAsync(() => getReport(from, to), [from, to])
  const stamp = `${from}_to_${to}`

  return (
    <>
      <PageHeader
        title="Reports"
        description={`${formatDate(from)} to ${formatDate(to)}`}
        actions={<Button variant="secondary" className="print:hidden" onClick={() => window.print()}><Printer className="size-4" /> Print / save PDF</Button>}
      />
      <div className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
        <Field label="Period" htmlFor="rp-range">
          <Select id="rp-range" value={preset} onChange={(e) => setParams({ range: e.target.value })}>
            {(Object.keys(PRESET_LABEL) as Preset[]).map((p) => <option key={p} value={p}>{PRESET_LABEL[p]}</option>)}
          </Select>
        </Field>
        {preset === 'custom' && (
          <>
            <Field label="From" htmlFor="rp-from"><Input id="rp-from" type="date" value={customFrom} max={customTo} onChange={(e) => setCustomFrom(e.target.value)} /></Field>
            <Field label="To" htmlFor="rp-to"><Input id="rp-to" type="date" value={customTo} min={customFrom} max={todayISO()} onChange={(e) => setCustomTo(e.target.value)} /></Field>
            <Button variant="secondary" onClick={() => setParams({ range: 'custom', from: customFrom, to: customTo })}>Show</Button>
          </>
        )}
      </div>
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && <ReportBody r={data} stamp={stamp} />}
    </>
  )
}

function ReportBody({ r, stamp }: { r: Report; stamp: string }) {
  const net = r.collections.total - r.expenses.total - r.deposits.refunded + r.deposits.received
  const summary = [
    { item: 'Rent and bills collected', amount: r.collections.total },
    { item: 'Deposits received', amount: r.deposits.received },
    { item: 'Repair expenses paid', amount: -r.expenses.total || 0 },
    { item: 'Deposits refunded', amount: -r.deposits.refunded || 0 },
    { item: 'Net cash for the period', amount: net },
  ]
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Collected" value={formatMoney(r.collections.total)} sub={`${r.collections.count} payments`} tone="green" />
        <Tile label="Repair expenses" value={formatMoney(r.expenses.total)} sub={`${r.expenses.count} entries`} />
        <Tile label="Unpaid now" value={formatMoney(r.outstanding_now.total)} sub={`${formatMoney(r.outstanding_now.overdue)} overdue`} tone={r.outstanding_now.overdue > 0 ? 'red' : undefined} />
        <Tile label="Occupancy now" value={`${r.occupancy.places_filled}/${r.occupancy.places}`} sub={`${r.occupancy.occupied_units} of ${r.occupancy.units} units occupied`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Cash summary" rows={summary} file={`rentmate-cash-summary_${stamp}`} empty=""
          columns={[{ header: 'Item', value: (x) => x.item, show: (x) => x.item }, { header: 'Amount', ...money('amount') }]} />
        <Section title="Collections by month" rows={r.collections.by_month} file={`rentmate-collections-by-month_${stamp}`} empty="No payments recorded in this period."
          columns={[{ header: 'Month', value: (x) => x.month.slice(0, 7), show: (x) => formatPeriod(x.month) }, { header: 'Collected', ...money('amount') }]} />
        <Section title="Collections by tenant" rows={r.collections.by_tenant} file={`rentmate-collections-by-tenant_${stamp}`} empty="No payments recorded in this period."
          columns={[{ header: 'Tenant', value: (x) => x.name, show: (x) => <Link to={`/app/tenants/${x.tenant_id}`} className="text-brand-700 underline">{x.name}</Link> },
            { header: 'Payments', value: (x) => x.count, show: (x) => x.count, align: 'right' }, { header: 'Collected', ...money('amount') }]} />
        <Section title="Collections by method" rows={r.collections.by_method} file={`rentmate-collections-by-method_${stamp}`} empty="No payments recorded in this period."
          columns={[{ header: 'Method', value: (x) => METHOD_LABEL[x.method], show: (x) => METHOD_LABEL[x.method] },
            { header: 'Payments', value: (x) => x.count, show: (x) => x.count, align: 'right' }, { header: 'Amount', ...money('amount') }]} />
        <Section title="Unpaid and overdue (as of today)" rows={r.outstanding_now.tenants} file={`rentmate-outstanding_${todayISO()}`} empty="Nobody owes anything. 🎉"
          columns={[{ header: 'Tenant', value: (x) => x.name, show: (x) => <Link to={`/app/tenants/${x.tenant_id}`} className="text-brand-700 underline">{x.name}</Link> },
            { header: 'Unpaid', ...money('outstanding') }, { header: 'Overdue', ...money('overdue') },
            { header: 'Days overdue', value: (x) => x.days_overdue, show: (x) => (x.days_overdue > 0 ? x.days_overdue : '—'), align: 'right' }]} />
        <Section title="Bills for the period" rows={r.billing.by_type} file={`rentmate-bills_${stamp}`} empty="No bills for this period."
          columns={[{ header: 'Type', value: (x) => CHARGE_LABEL[x.type], show: (x) => CHARGE_LABEL[x.type] }, { header: 'Billed', ...money('billed') }, { header: 'Still unpaid', ...money('outstanding') }]} />
        <Section title="Utilities" rows={r.utilities} file={`rentmate-utilities_${stamp}`} empty="No meter readings in this period."
          columns={[{ header: 'Utility', value: (x) => x.type, show: (x) => <span className="capitalize">{x.type}</span> },
            { header: 'Used', value: (x) => x.consumption, show: (x) => `${Number(x.consumption)} ${x.unit}`, align: 'right' },
            { header: 'Readings', value: (x) => x.readings, show: (x) => x.readings, align: 'right' }, { header: 'Billed', ...money('billed') }]} />
        <Section title="Repair expenses by property" rows={r.expenses.by_property} file={`rentmate-expenses_${stamp}`} empty="No repair expenses in this period."
          columns={[{ header: 'Property', value: (x) => x.property, show: (x) => x.property }, { header: 'Spent', ...money('amount') }]}>
          <p className="mb-2 text-xs text-slate-500 print:hidden">Each expense is listed under <Link to="/app/maintenance?tab=expenses" className="underline">Maintenance → Repair expenses</Link>.</p>
        </Section>
        <Section title="Occupancy, deposits and settlements" file={`rentmate-occupancy-deposits_${stamp}`} empty=""
          rows={[
            { item: 'Move-ins in period', value: String(r.occupancy.move_ins) },
            { item: 'Move-outs in period', value: String(r.occupancy.move_outs) },
            { item: 'Deposits held now', value: formatMoney(r.deposits.held_now) },
            { item: 'Deposit deductions in period', value: formatMoney(r.deposits.deducted) },
            { item: 'Settlements approved', value: String(r.settlements.count) },
            { item: 'Refunds still to pay', value: formatMoney(r.settlements.pending_refunds) },
            { item: 'Maintenance requests raised / resolved', value: `${r.maintenance.raised} / ${r.maintenance.resolved}` },
            { item: 'Maintenance requests open now', value: String(r.maintenance.open_now) },
          ]}
          columns={[{ header: 'Item', value: (x) => x.item, show: (x) => x.item }, { header: 'Value', value: (x) => x.value, show: (x) => x.value, align: 'right' }]} />
      </div>
      <p className="text-xs text-slate-500">RentMate records what you enter; it is not an accounting or tax system. Amounts in CSV files are plain numbers in rupees.</p>
    </div>
  )
}
