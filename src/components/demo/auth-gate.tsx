'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Demo } from '@/hooks/use-demo'

export function AuthGate({ demo }: { demo: Demo }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)

  const submit = async (fn: () => Promise<unknown>) => {
    setPending(true)
    await fn()
    setPending(false)
  }

  return (
    <div className="mx-auto mt-16 w-full max-w-sm rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Sign in to run the demo</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Runs and their Realtime channels are private to the account that created them.
      </p>
      <Button className="mt-5 w-full" disabled={pending} onClick={() => submit(demo.actions.signInGuest)}>
        Continue as guest
      </Button>
      <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        or use email
        <span className="h-px flex-1 bg-border" />
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(() => demo.actions.signInEmail(email, password, false))
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input id="password" type="password" autoComplete="current-password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="secondary" className="flex-1" disabled={pending}>
            Sign in
          </Button>
          <Button
            type="button"
            variant="outline"
            className="flex-1"
            disabled={pending || !email || password.length < 6}
            onClick={() => submit(() => demo.actions.signInEmail(email, password, true))}
          >
            Create account
          </Button>
        </div>
      </form>
      {demo.error && <p role="alert" className="mt-4 text-sm text-destructive">{demo.error}</p>}
    </div>
  )
}
