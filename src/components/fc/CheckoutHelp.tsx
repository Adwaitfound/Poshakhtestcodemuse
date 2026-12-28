import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'

export default function CheckoutHelp({ label, children }: { label: string; children: ReactNode }) {
  return <details className="checkout-help">
    <summary aria-label={`Help: ${label}`} className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-400">
      <CircleAlert className="h-4 w-4" aria-hidden="true" />
    </summary>
    <div className="checkout-help-content rounded-xl border p-3 text-xs leading-relaxed">{children}</div>
  </details>
}
