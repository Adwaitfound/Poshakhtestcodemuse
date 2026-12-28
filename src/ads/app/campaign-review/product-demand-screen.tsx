"use client";
import { useActionState } from "@/ads/use-action-state";
import type { DateSelection } from "../../lib/dates";
import { checkProductDemand,type DemandState } from "./product-demand-actions";
export default function ProductDemandScreen({ selection }: {
    selection: DateSelection;
}) {
    const [state, action, pending] = useActionState(checkProductDemand, { status: "idle" } satisfies DemandState);
    return <section className="card audience-section">
    <p className="eyebrow">PRODUCT IDEAS / SHOPIFY / READ ONLY</p><h2>Find products for new ads</h2>
    <p>Find currently available storefront products appearing in recent Shopify orders, using exact unique SKU matches. This is store-wide demand, not ad attribution or product-level cart data.</p>
    <form action={action}><input type="hidden" name="range" value={selection.range}/>
      {selection.range === "custom" && selection.period && <><input type="hidden" name="since" value={selection.period.since}/><input type="hidden" name="until" value={selection.period.until}/></>}
      <button className="secondary" disabled={pending}>{pending ? "Checking products and orders…" : "Find product ideas"}</button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <div>
      <p>{state.result.period.since} to {state.result.period.until} UTC · {state.result.availableProducts} products currently report an available storefront variant.</p>
      {state.result.products.length ? <ol>{state.result.products.slice(0, 10).map(product => <li key={product.id}>
        <a href={product.url} target="_blank" rel="noopener noreferrer">{product.title} ↗</a> · {product.orders} eligible orders · {product.units} original units
      </li>)}</ol> : <p>No available storefront products matched the eligible order lines in this period.</p>}
      <p className="fine">{state.result.unmatchedLines} eligible order lines could not be uniquely matched by SKU to a currently available storefront product. Includes paid, partially refunded and refunded non-cancelled orders; quantities are original and not adjusted for refunds. All channels and countries are included. SKUs and storefront stock can change; the ordered variant may not be available. Margin, cart behaviour and ad suitability remain unverified. No ads are created.</p>
    </div>}
  </section>;
}
