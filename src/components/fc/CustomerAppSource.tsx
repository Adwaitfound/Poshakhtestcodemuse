import React from 'react'

export default function CustomerAppSource({ order }: { order: { source?: string; appOrderRef?: string; shopifyOrderName?: string; appIntakeKind?: string; appMarket?: 'GB'; appCommunicationPhone?: string; appCustomerEmail?: string } }) {
  if (order.source !== 'customer-app') return null
  const uk = order.appMarket === 'GB'
  return <div className="my-2 space-y-1">
    <div className="flex flex-wrap gap-1">
      {uk && <span className="inline-flex rounded-full border border-fuchsia-300 bg-fuchsia-600 px-2 py-1 text-xs font-black text-white">🇬🇧 UK ORDER · £</span>}
      <span className={`inline-flex rounded-full border px-2 py-1 text-xs font-bold ${uk ? 'border-fuchsia-400 bg-fuchsia-950 text-fuchsia-100' : 'border-sky-400/60 bg-sky-950 text-sky-100'}`}>Customer App{uk ? ' · Made in India → UK warehouse' : ''}{order.appIntakeKind === 'quote' ? ' · Quote request' : ''}</span>
    </div>
    <p className={`break-all text-xs ${uk ? 'text-fuchsia-200' : 'text-sky-200'}`}>{[order.appOrderRef, order.shopifyOrderName ? `Shopify ${order.shopifyOrderName}` : uk ? 'UK Shopify draft' : 'Shopify draft'].filter(Boolean).join(' · ')}</p>
    {uk && (order.appCustomerEmail || order.appCommunicationPhone) && <p className="break-all text-xs text-fuchsia-200">{[order.appCustomerEmail, order.appCommunicationPhone].filter(Boolean).join(' · ')} · phone for communication only</p>}
  </div>
}
