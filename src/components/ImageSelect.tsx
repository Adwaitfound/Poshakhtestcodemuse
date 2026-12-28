'use client'
import { useState, useRef, useEffect, useMemo } from 'react'
import { Search, X, ChevronDown } from 'lucide-react'

interface ImageSelectOption {
    id: string
    name: string
    imageUrl?: string
    subtitle?: string
}

interface ImageSelectProps {
    options?: ImageSelectOption[]
    value?: string
    onChange: (value: string) => void
    placeholder?: string
    valueKey?: 'id' | 'name'
    dark?: boolean
    className?: string
}

export default function ImageSelect({
    options = [],
    value = '',
    onChange,
    placeholder = 'Select...',
    valueKey = 'id',
    dark = true,
    className = '',
}: ImageSelectProps) {
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const ref = useRef<HTMLDivElement>(null)
    const listRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const handler = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
        }
        document.addEventListener('mousedown', handler)
        return () => document.removeEventListener('mousedown', handler)
    }, [])

    useEffect(() => {
        if (open && listRef.current && value) {
            const el = listRef.current.querySelector(`[data-value="${value}"]`)
            if (el) (el as HTMLElement).scrollIntoView({ block: 'nearest' })
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    const selected = useMemo(() => {
        if (!value) return null
        return options.find(o => (valueKey === 'id' ? o.id : o.name) === value) || null
    }, [options, value, valueKey])

    const filtered = useMemo(() => {
        if (!search.trim()) return options
        const term = search.toLowerCase()
        return options.filter(o =>
            (o.name && o.name.toLowerCase().includes(term)) ||
            (o.subtitle && o.subtitle.toLowerCase().includes(term))
        )
    }, [options, search])

    const handleSelect = (opt: ImageSelectOption) => {
        onChange(valueKey === 'id' ? opt.id : opt.name)
        setOpen(false)
        setSearch('')
    }

    const handleClear = (e: React.MouseEvent) => {
        e.stopPropagation()
        onChange('')
        setSearch('')
    }

    const base = dark
        ? 'bg-gray-800 text-white border-2 border-lime-glow/40'
        : 'bg-white text-gray-900 border border-purple-200'
    const dropBg = dark ? 'bg-gray-900 border-lime-glow/40' : 'bg-white border-gray-200'
    const hoverBg = dark ? 'hover:bg-gray-700' : 'hover:bg-purple-50'
    const selectedBg = dark ? 'bg-emerald-900/40' : 'bg-purple-100'

    return (
        <div ref={ref} className={`relative ${className}`}>
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold transition-all ${base}`}
            >
                {selected?.imageUrl ? (
                    <img loading="lazy" src={selected.imageUrl} alt={selected.name} className="w-10 h-10 rounded-lg object-cover flex-shrink-0" />
                ) : selected ? (
                    <div className="w-10 h-10 rounded-lg bg-emerald-700/60 flex items-center justify-center text-xs font-bold flex-shrink-0">
                        {(selected.name || '?').slice(0, 2).toUpperCase()}
                    </div>
                ) : null}
                <span className="flex-1 text-left truncate">{selected ? selected.name : <span className="opacity-50">{placeholder}</span>}</span>
                {value && (
                    <button type="button" onClick={handleClear} className="p-0.5 rounded hover:bg-white/10 flex-shrink-0">
                        <X className="w-3.5 h-3.5 opacity-70" />
                    </button>
                )}
                <ChevronDown className={`w-4 h-4 flex-shrink-0 opacity-60 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div className={`absolute z-50 mt-1 w-full rounded-xl border shadow-xl overflow-hidden ${dropBg}`}>
                    <div className="p-2 border-b border-white/10">
                        <div className="flex items-center gap-2 px-2 py-1.5 bg-white/10 rounded-lg">
                            <Search className="w-3.5 h-3.5 opacity-60" />
                            <input
                                autoFocus
                                className="flex-1 bg-transparent text-sm outline-none placeholder-white/40"
                                placeholder="Search..."
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                            />
                        </div>
                    </div>
                    <div ref={listRef} className="max-h-80 overflow-y-auto">
                        {filtered.length === 0 ? (
                            <div className="px-3 py-4 text-center text-sm opacity-50">No results</div>
                        ) : (
                            filtered.map(opt => {
                                const optVal = valueKey === 'id' ? opt.id : opt.name
                                const isSelected = optVal === value
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        data-value={optVal}
                                        onClick={() => handleSelect(opt)}
                                        className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm text-left transition-colors ${hoverBg} ${isSelected ? selectedBg : ''}`}
                                    >
                                        {opt.imageUrl ? (
                                            <img loading="lazy" src={opt.imageUrl} alt={opt.name} className="w-14 h-14 rounded-lg object-cover flex-shrink-0" />
                                        ) : (
                                            <div className="w-14 h-14 rounded-lg bg-emerald-700/60 flex items-center justify-center text-sm font-bold flex-shrink-0">
                                                {(opt.name || '?').slice(0, 2).toUpperCase()}
                                            </div>
                                        )}
                                        <div className="flex-1 min-w-0">
                                            <div className="font-semibold text-white truncate">{opt.name}</div>
                                            {opt.subtitle && (
                                                <div className="text-xs text-gray-300 truncate mt-0.5">{opt.subtitle}</div>
                                            )}
                                        </div>
                                        {isSelected && <span className="text-lime-400 text-base">✓</span>}
                                    </button>
                                )
                            })
                        )}
                    </div>
                </div>
            )}
        </div>
    )
}
