import { Construction } from 'lucide-react'
import { EmptyState, PageHeader } from '../components/ui'

export default function ComingSoon({ title, phase, items }: { title: string; phase: string; items: string[] }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState
        icon={<Construction className="size-10" />}
        title={`Arrives in ${phase}`}
        description={items.join(' · ')}
      />
    </>
  )
}
