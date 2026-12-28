'use client'

import {useEffect,useState} from 'react'
import {ArrowLeft,Printer,RefreshCw} from 'lucide-react'
import PhysicalLabelsModal,{type PhysicalLabel} from '@/components/PhysicalLabelsModal'

export default function BarcodeReplacementsPage(){
  const [labels,setLabels]=useState<PhysicalLabel[]>([])
  const [total,setTotal]=useState(0)
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [printing,setPrinting]=useState(false)
  const [needsLogin,setNeedsLogin]=useState(false)
  const load=async()=>{
    setLoading(true);setError('')
    try{
      const response=await fetch('/api/barcode/standardize',{credentials:'include',cache:'no-store'})
      const result=await response.json()
      if(response.status===401){setNeedsLogin(true);throw new Error('Sign in as an administrator to load replacement labels')}
      if(response.status===403)throw new Error('Administrator access is required to print replacement labels')
      if(!response.ok)throw new Error(result.error || 'Could not load replacement labels')
      setTotal(result.count || 0)
      setLabels(result.labels || [])
    }catch(failure){setError((failure as Error).message)}
    finally{setLoading(false)}
  }
  useEffect(()=>{void load()},[])
  return <main className="min-h-screen bg-gray-950 px-4 py-6 text-white"><div className="mx-auto max-w-3xl space-y-5">
    <header className="flex items-center justify-between border-b border-emerald-900 pb-4"><div><p className="text-xs font-bold uppercase text-lime-300">Poshakh</p><h1 className="text-xl font-bold">Barcode replacement batch</h1></div><a href="/" aria-label="Main app" title="Main app" className="flex h-11 w-11 items-center justify-center text-emerald-200"><ArrowLeft className="h-5 w-5"/></a></header>
    <p className="text-sm text-amber-200">Software codes are updated. Print and attach these labels; old physical tags no longer scan as unit IDs.</p>
    {loading && <p role="status" className="text-sm text-emerald-200">Loading replacement labels…</p>}
    {error && <div role="alert" className="space-y-3 rounded-lg border border-red-800 p-3 text-sm text-red-200"><p>{error}</p>{needsLogin && <a href="/" className="inline-flex min-h-11 items-center text-lime-300 underline">Go to sign in</a>}</div>}
    {!loading && !error && <section className="space-y-4"><p className="text-sm text-emerald-100">{labels.length} active labels to review from {total} barcode conversions.</p><div className="flex gap-3"><button type="button" disabled={!labels.length || printing} onClick={()=>setPrinting(true)} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg bg-lime-400 px-4 text-sm font-bold text-emerald-950 disabled:opacity-50"><Printer className="h-4 w-4"/>Review labels &amp; print</button><button type="button" title="Refresh batch" aria-label="Refresh batch" onClick={()=>void load()} className="flex h-12 w-12 items-center justify-center border border-emerald-700 text-emerald-200"><RefreshCw className="h-4 w-4"/></button></div><p className="text-xs text-emerald-300">Review prices and excluded labels, then choose Print in the preview.</p></section>}
  </div>{printing && <PhysicalLabelsModal labels={labels} onClose={()=>setPrinting(false)}/>}</main>
}