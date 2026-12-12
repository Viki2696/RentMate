import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'
import { Button, Card } from './ui'

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

/** "Add RentMate to your home screen", with the browser's own install button where it offers one. */
export function InstallApp() {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null)
  const [installed, setInstalled] = useState(() => window.matchMedia?.('(display-mode: standalone)').matches ?? false)
  useEffect(() => {
    const onPrompt = (e: Event) => { e.preventDefault(); setPrompt(e as InstallEvent) }
    const onInstalled = () => setInstalled(true)
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled) }
  }, [])
  if (installed) return null
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent)
  return (
    <Card className="p-4">
      <h2 className="mb-1 flex items-center gap-2 font-semibold"><Smartphone className="size-4" /> Install RentMate on your phone</h2>
      <p className="text-sm text-slate-600">Open RentMate from your home screen like an app, full screen.</p>
      {prompt ? (
        <Button className="mt-3" onClick={async () => { await prompt.prompt(); setPrompt(null) }}>Install app</Button>
      ) : ios ? (
        <p className="mt-2 text-sm text-slate-700">On iPhone: open this page in <strong>Safari</strong>, tap the <strong>Share</strong> button, then <strong>Add to Home Screen</strong>.</p>
      ) : (
        <p className="mt-2 text-sm text-slate-700">On Android: open this page in <strong>Chrome</strong>, tap the <strong>⋮</strong> menu, then <strong>Install app</strong> or <strong>Add to Home screen</strong>.</p>
      )}
    </Card>
  )
}
