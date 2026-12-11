import { AuthCard } from './auth/AuthLayout'

export default function SetupRequired() {
  return (
    <AuthCard title="Connect Supabase to start" subtitle="RentMate needs its database settings before anyone can sign in.">
      <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
        <li>Copy <code className="rounded bg-slate-100 px-1">.env.example</code> to <code className="rounded bg-slate-100 px-1">.env.local</code>.</li>
        <li>Fill in <code className="rounded bg-slate-100 px-1">VITE_SUPABASE_URL</code> and <code className="rounded bg-slate-100 px-1">VITE_SUPABASE_ANON_KEY</code> from Supabase → Project Settings → API.</li>
        <li>Apply the SQL in <code className="rounded bg-slate-100 px-1">supabase/migrations</code>, then restart <code className="rounded bg-slate-100 px-1">npm run dev</code>.</li>
      </ol>
      <p className="mt-4 text-xs text-slate-500">Never use the service-role key in this app.</p>
    </AuthCard>
  )
}
