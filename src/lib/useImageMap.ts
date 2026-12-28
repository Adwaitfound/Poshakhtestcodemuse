import { useState, useEffect } from 'react'
import { supabase } from './supabase'
import { imgUrl } from './utils'

// Shared module-level cache: used by both useImageMap (bulk fetch) and LazyImage (per-item fetch)
// Any image fetched by either path is available to the other immediately.
export const sharedImageCache = new Map<string, string>()

let fetchAllPromise: Promise<void> | null = null

function fetchAllImages(): Promise<void> {
    if (fetchAllPromise) return fetchAllPromise
    fetchAllPromise = Promise.all([
        // Only sellable inventory (outfits, jewellery, sarees, shirts, etc.) —
        // not raw fabrics, which we don't sell online and which would otherwise
        // hijack image lookups for outfits sharing a name keyword.
        supabase.from('fabrics').select('id,imageUrl,type').neq('type', 'fabric'),
        supabase.from('samples').select('id,imageUrl'),
    ]).then(([fabricsRes, samplesRes]) => {
        const rows = [...(fabricsRes.data || []), ...(samplesRes.data || [])]
        rows.forEach((r: { id: string; imageUrl?: string | null }) => {
            if (r.imageUrl) sharedImageCache.set(r.id, imgUrl(r.imageUrl))
        })
    })
    return fetchAllPromise
}

export function useImageMap(enabled = true): Record<string, string> {
    const [imageMap, setImageMap] = useState<Record<string, string>>(
        () => sharedImageCache.size > 0 ? Object.fromEntries(sharedImageCache) : {}
    )

    useEffect(() => {
        if (!enabled) return
        if (sharedImageCache.size > 0) {
            setImageMap(Object.fromEntries(sharedImageCache))
            return
        }
        fetchAllImages().then(() => {
            setImageMap(Object.fromEntries(sharedImageCache))
        })
    }, [enabled])

    return imageMap
}
