import type { ReactNode } from 'react'
import { Check, ChevronDown, Shirt, Layers, CalendarDays, ImagePlus, Ruler } from 'lucide-react'
import CheckoutHelp from './CheckoutHelp'

const icons = [Shirt, Layers, CalendarDays, ImagePlus, Ruler]

interface Props {
  id: string
  number: number
  title: string
  summary: string
  hint: string
  expanded: boolean
  complete?: boolean
  optional?: boolean
  onToggle: () => void
  onNext: () => void
  nextLabel: string
  children: ReactNode
  friendly?: boolean
  hideNext?: boolean
}

export default function StitchingSetupCard({ id, number, title, summary, hint, expanded, complete, optional, onToggle, onNext, nextLabel, children, friendly = false, hideNext = false }: Props) {
  const Icon = icons[number - 1] || Shirt
  if (friendly) return <section id={id} hidden={!expanded} aria-label={`${title} card`} className="stitching-setup-card is-active rounded-2xl border">
    <header className="flex items-center justify-between gap-3 p-3 sm:p-4">
      <h4 className="text-sm font-bold text-white">{title}{optional && <span className="ml-2 text-xs font-normal text-emerald-300">Optional</span>}</h4>
      <CheckoutHelp label={title}>{hint}</CheckoutHelp>
    </header>
    <div className="space-y-3 border-t border-emerald-800/50 p-3 sm:p-4">
      {children}
      {!hideNext && <button type="button" onClick={onNext} className="setup-next min-h-11 w-full rounded-full px-3 py-2 text-sm font-bold">{nextLabel} →</button>}
    </div>
  </section>
  return <section aria-label={`${title} card`} className={`rounded-2xl border ${expanded ? 'border-emerald-500 bg-emerald-950/30' : 'border-gray-700 bg-gray-900'}`}>
    <header className="flex items-center gap-1 pr-2">
    <button type="button" aria-expanded={expanded} aria-controls={id} onClick={onToggle} className="flex min-h-16 min-w-0 flex-1 items-center gap-3 p-3 text-left sm:p-4">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${complete ? 'bg-lime-300 text-emerald-950' : 'bg-emerald-900 text-emerald-200'}`}><Icon className="h-4 w-4" aria-hidden="true" /></span>
      <span className="min-w-0 flex-1"><span className="block text-sm font-bold text-white">{number}. {title}<span className="ml-2 text-[10px] font-normal text-emerald-300">{optional ? 'Optional' : ''}</span></span><span className="mt-1 block break-words text-xs text-emerald-200">{summary}</span></span>
      {complete && <Check className="h-4 w-4 shrink-0 text-lime-300" aria-label="Complete" />}
      <ChevronDown className={`h-4 w-4 shrink-0 text-emerald-200 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
    </button>
    </header>
    <div id={id} hidden={!expanded} className="space-y-3 border-t border-emerald-800/50 p-3 sm:p-4">
      <p className="text-xs text-emerald-200">{hint}</p>
      {children}
      <button type="button" onClick={onNext} className="min-h-11 w-full rounded-full bg-emerald-800 px-3 py-2 text-sm font-bold text-lime-100">{nextLabel} →</button>
    </div>
  </section>
}
