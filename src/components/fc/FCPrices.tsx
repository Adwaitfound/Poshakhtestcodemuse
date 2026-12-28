'use client'

import React, { useState, useEffect, useRef } from 'react'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }
export const formatServicePriceName = (name: string) => name.replace(/[_-]+/g, ' ').replace(/\b\p{L}/gu, letter => letter.toUpperCase())

export default function FCPrices({ prices, onSave }: any) {
    const [draft, setDraftState] = useState<any>({})
    const [dirty, setDirty] = useState(false)
    const dirtyRef = useRef(false)
    const setDraft = (update: (previous: any) => any) => { dirtyRef.current = true; setDirty(true); setDraftState(update) }
    const [saving, setSaving] = useState(false)
    const [saved, setSaved] = useState(false)
    const [saveError, setSaveError] = useState('')
    const [newGarment, setNewGarment] = useState<{ name: string; price: string } | null>(null)
    const [newAddon, setNewAddon] = useState<{ type: string; name: string; price: string } | null>(null)
    const [confirmRemove, setConfirmRemove] = useState('')
    const [formError, setFormError] = useState('')

    // Background refreshes must not wipe edits that have not been saved yet.
    useEffect(() => {
        if (!dirtyRef.current) setDraftState(JSON.parse(JSON.stringify(prices)))
    }, [prices])

    const setBasePrice = (type: any, val: any) =>
        setDraft(p => ({ ...p, [type]: { ...p[type as keyof typeof p], basePrice: val } }))

    const setAddonPrice = (type: any, addon: any, val: any) =>
        setDraft(p => ({ ...p, [type]: { ...p[type as keyof typeof p], addons: { ...p[type as keyof typeof p].addons, [addon]: parseFloat(val) || 0 } } }))

    const removeAddon = (type: any, addon: any) => {
        setDraft(p => {
            const addons = { ...p[type as keyof typeof p].addons }
            delete addons[addon]
            return { ...p, [type]: { ...p[type as keyof typeof p], addons } }
        })
    }

    const addAddon = () => {
        if (!newAddon) return
        const name = newAddon.name.trim()
        const price = Number(newAddon.price || 0)
        if (!name) { setFormError('Enter an add-on name'); return }
        if (!Number.isFinite(price) || price < 0) { setFormError('Enter a valid price'); return }
        if (draft[newAddon.type]?.addons?.[name] !== undefined) { setFormError(`"${name}" already exists`); return }
        setDraft(p => ({ ...p, [newAddon.type]: { ...p[newAddon.type], addons: { ...p[newAddon.type].addons, [name]: price } } }))
        setNewAddon(null); setFormError('')
    }

    const addGarmentType = () => {
        if (!newGarment) return
        const name = newGarment.name.trim()
        const price = Number(newGarment.price || 0)
        if (!name) { setFormError('Enter a garment name'); return }
        if (!Number.isFinite(price) || price < 0) { setFormError('Enter a valid price'); return }
        if (Object.keys(draft).some(type => type.toLowerCase() === name.toLowerCase())) { setFormError(`"${name}" already exists`); return }
        setDraft(p => ({ ...p, [name]: { basePrice: price, addons: {} } }))
        setNewGarment(null); setFormError('')
    }

    const removeGarment = (type: any) => {
        setConfirmRemove('')
        setDraft(p => {
            const n = { ...p }
            delete n[type as keyof typeof n]
            return n
        })
    }

    const handleSave = async () => {
        setSaveError('')
        const cleaned = Object.fromEntries(
            Object.entries(draft).map(([type, config]: any) => [
                type,
                { ...config, basePrice: parseFloat(config.basePrice) || 0 }
            ])
        )
        setSaving(true)
        try {
            await onSave(cleaned)
            dirtyRef.current = false
            setDirty(false)
            setSaved(true)
            setTimeout(() => setSaved(false), 2500)
        } catch (error) {
            setSaved(false)
            setSaveError((error as Error).message || 'Could not save prices. Try again.')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div>
            <div className="flex justify-between items-center mb-2">
                <h2 className="text-lg font-bold text-white">Service Prices</h2>
                <button
                    onClick={() => { setNewAddon(null); setFormError(''); setNewGarment({ name: '', price: '' }) }}
                    className="text-lime-300 text-xs font-bold px-3 py-2 border border-emerald-700/40 rounded-xl hover:border-lime-400/60 transition"
                >
                    + Add Garment
                </button>
            </div>
            <p className="text-xs text-emerald-400 mb-5">
                These prices auto-fill when creating orders and can be edited per-order.
            </p>
            {newGarment && (
                <form onSubmit={event => { event.preventDefault(); addGarmentType() }} className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-lime-400/40 p-4">
                    <input aria-label="New garment name" autoFocus value={newGarment.name} onChange={event => setNewGarment({ ...newGarment, name: event.target.value })} placeholder="Garment name (e.g. Lehenga)" className="min-w-0 flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400" />
                    <input aria-label="New garment base price" type="number" min="0" value={newGarment.price} onChange={event => setNewGarment({ ...newGarment, price: event.target.value })} placeholder="Base Price ₹" className="w-32 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400" />
                    <button type="submit" className="rounded-xl bg-lime-400 px-3 py-2 text-xs font-bold text-emerald-950">Add</button>
                    <button type="button" onClick={() => { setNewGarment(null); setFormError('') }} className="px-2 py-2 text-xs text-emerald-300">Cancel</button>
                    {formError && <p role="alert" className="w-full text-xs text-red-300">{formError}</p>}
                </form>
            )}

            <div className="space-y-3">
                {Object.entries(draft).map(([type, config]: any) => (
                    <div key={type} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl p-4">
                        <div className="flex justify-between items-center mb-3">
                            <p className="font-bold text-white text-sm">{formatServicePriceName(type)}</p>
                            {confirmRemove === type ? (
                                <span className="flex items-center gap-2 text-xs">
                                    <span className="text-red-300">Remove {formatServicePriceName(type)}?</span>
                                    <button onClick={() => removeGarment(type)} className="font-bold text-red-400">Yes</button>
                                    <button onClick={() => setConfirmRemove('')} className="text-emerald-300">No</button>
                                </span>
                            ) : (
                                <button
                                    onClick={() => setConfirmRemove(type)}
                                    className="text-xs text-red-500/60 hover:text-red-400 transition"
                                >
                                    Remove
                                </button>
                            )}
                        </div>

                        {/* Base Price */}
                        <div className="flex items-center gap-3 mb-3">
                            <span className="text-xs text-lime-300 w-28 shrink-0">Base Price ₹</span>
                            <input
                                type="number"
                                value={config.basePrice}
                                onChange={e => setBasePrice(type, e.target.value)}
                                className="flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                            />
                        </div>

                        {/* Add-ons */}
                        {Object.entries(config.addons || {}).map(([addon, price]: any) => (
                            <div key={addon} className="flex items-center gap-3 mb-2">
                                <span className="text-xs text-lime-300 w-28 shrink-0 truncate">+ {formatServicePriceName(addon)} ₹</span>
                                <input
                                    type="number"
                                    value={price}
                                    onChange={e => setAddonPrice(type, addon, e.target.value)}
                                    className="flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                                />
                                <button
                                    onClick={() => removeAddon(type, addon)}
                                    className="text-red-500/50 hover:text-red-400 text-sm px-1 shrink-0"
                                >✕</button>
                            </div>
                        ))}

                        {newAddon?.type === type ? (
                            <form onSubmit={event => { event.preventDefault(); addAddon() }} className="mt-2 flex flex-wrap items-center gap-2">
                                <input aria-label={`New add-on name for ${type}`} autoFocus value={newAddon.name} onChange={event => setNewAddon({ ...newAddon, name: event.target.value })} placeholder="Add-on (e.g. Lining)" className="min-w-0 flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400" />
                                <input aria-label={`New add-on price for ${type}`} type="number" min="0" value={newAddon.price} onChange={event => setNewAddon({ ...newAddon, price: event.target.value })} placeholder="₹" className="w-24 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400" />
                                <button type="submit" className="rounded-xl bg-lime-400 px-3 py-2 text-xs font-bold text-emerald-950">Add</button>
                                <button type="button" onClick={() => { setNewAddon(null); setFormError('') }} className="px-2 py-2 text-xs text-emerald-300">Cancel</button>
                                {formError && <p role="alert" className="w-full text-xs text-red-300">{formError}</p>}
                            </form>
                        ) : (
                            <button
                                onClick={() => { setNewGarment(null); setFormError(''); setNewAddon({ type, name: '', price: '' }) }}
                                className="text-xs text-emerald-300 hover:text-lime-300 mt-1 transition"
                            >
                                + Add Add-on
                            </button>
                        )}
                    </div>
                ))}
            </div>

            {saveError && <p role="alert" className="mt-4 rounded-xl border border-red-700/50 bg-red-950/40 p-3 text-sm text-red-200">{saveError}</p>}
            <div className="sticky bottom-0 z-10 mt-6 bg-gradient-to-t from-black via-black/95 to-transparent pb-3 pt-4">
                {dirty && !saving && <p className="mb-2 text-center text-xs font-semibold text-amber-300">You have unsaved changes</p>}
                <button
                    onClick={handleSave}
                    disabled={saving}
                    className={`w-full py-4 font-bold rounded-2xl text-sm transition-all ${
                        saved
                            ? 'bg-green-500 text-white'
                            : 'bg-lime-400 hover:bg-lime-300 text-emerald-950 disabled:opacity-60'
                    }`}
                >
                    {saving ? 'Saving...' : saved ? '✓ Saved!' : 'Save Price List'}
                </button>
            </div>
        </div>
    )
}
