import { productionCostBreakdown } from '@/lib/tailor-production-ui'
import type { TailorProductionBatch, TailorProductionReceipt } from '@/lib/tailor-production'

const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
export default function ProductionCostBreakdown({ batch, receipts }: { batch: TailorProductionBatch; receipts: TailorProductionReceipt[] }) {
  const comparison = productionCostBreakdown(batch, receipts)
  const format = (value: number | null, unit: 'money' | 'metres') => value === null
    ? comparison.receiptCount ? 'Missing evidence' : 'Not received'
    : unit === 'metres' ? `${value.toLocaleString('en-IN', { maximumFractionDigits: 3 })} m` : money(value)
  return <details className="mt-3 rounded-lg border border-gray-700 p-3">
    <summary className="cursor-pointer text-sm font-bold text-lime-300">Predicted vs actual cost breakdown</summary>
    <div className="mt-3 space-y-3 text-xs">
      {batch.fabricPlan?.map(line => <p key={line.fabricId}>{line.fabricName} · {line.plannedMetres} m planned · frozen fabric rate {money(line.fabricCostPerMetre)}/m</p>)}
      <p>{!batch.fabricPlan && <>{batch.fabricName} · frozen fabric rate {money(batch.fabricCostPerMetre)}/m · </>}Cutting {money(batch.cuttingRate)}/piece · Stitching {money(batch.stitchingRate)}/piece</p>
      <p>Planned: {comparison.pieces} pieces · Accepted: {comparison.accepted} · Rejected: {comparison.rejected} · {comparison.receiptCount} receipts</p>
      {batch.status === 'cancelled' ? <p className="text-amber-200">Cancelled batch. Prediction is historical, not a current commitment or expense.</p>
        : !comparison.complete && <p className="text-amber-200">Partial / not completed: prediction covers the full batch; actuals cover receipts to date. Final variance is unavailable until completion.</p>}
      <div className="overflow-auto"><table className="w-full text-left"><thead><tr>
        <th className="p-2">Cost / usage</th><th className="p-2">Predicted full batch</th><th className="p-2">Receipt-recorded to date</th><th className="p-2">Final variance (actual − predicted)</th>
      </tr></thead><tbody>{comparison.rows.map(row => <tr key={row.label} className="border-t border-gray-800">
        <th className="p-2 font-medium">{row.label}</th><td className="p-2">{format(row.predicted, row.unit)}</td>
        <td className="p-2">{format(row.actual, row.unit)}</td><td className="p-2">{row.variance === null ? 'Unavailable' : format(row.variance, row.unit)}</td>
      </tr>)}</tbody></table></div>
      <p>Predicted / planned piece: {money(comparison.predictedPerPiece)} · Receipt cost / accepted piece: {comparison.actualPerAcceptedPiece === null ? 'Unavailable' : money(comparison.actualPerAcceptedPiece)}</p>
      <p className="text-amber-200">{comparison.hasEstimatedLabour
        ? 'Receipt labour is still estimated, not actual ledger earnings or proof of payment. Extras are allocated from the plan, not independently verified spend.'
        : 'Historical labour is recorded earnings, not proof of payment. Receipt costs are not bank-verified spend.'} Per-piece figures use different denominators when pieces are rejected. Carried costs must not be added again to the parent batch.</p>
    </div>
  </details>
}
