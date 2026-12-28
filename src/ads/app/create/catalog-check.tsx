"use client";
import { useActionState } from "@/ads/use-action-state";
import { checkCatalogs,type CatalogState } from "./catalog-actions";
export default function CatalogCheck() {
    const [state, action, pending] = useActionState(checkCatalogs, { status: "idle" } satisfies CatalogState);
    return <section className="card audience-section"><p className="eyebrow">CATALOG / READ ONLY</p><h2>Compare Meta catalogs with your storefront</h2>
    <p>Match public product links against catalogs owned by the Poshakh business. This does not establish ad-account access, catalog approval or eligibility to advertise.</p>
    <form action={action}><button className="secondary" disabled={pending}>{pending ? "Checking catalogs…" : "Check catalog coverage"}</button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <div>
      <p className="fine">{state.result.storefrontCount} storefront products returned; {state.result.availableCount} report at least one available variant. Matching uses product URL handles, not variant IDs.</p>
      {state.result.catalogs.length === 0 && <p>No owned catalogs were returned. This does not prove that no shared catalogs exist.</p>}
      {state.result.catalogs.map(catalog => <article className="analysis-finding" key={catalog.id}>
        <h3>{catalog.name}</h3><p className="fine">Catalog ID {catalog.id} · {catalog.itemCount} items · {catalog.matchingProducts}/{state.result.availableCount} available storefront products have a matching link · {catalog.inStockProducts} have at least one catalog item marked in stock.</p>
        <p className="fine">Meta omitted error details for {catalog.unknownErrorItems} items. A link match or in-stock flag does not confirm approval, variant accuracy, account access, or delivery eligibility.</p>
        {catalog.unmatchedProducts.length > 0 && <details><summary>Show storefront products without a matching catalog link ({catalog.unmatchedProducts.length})</summary><ul>{catalog.unmatchedProducts.map((name, index) => <li key={`${name}-${index}`}>{name}</li>)}</ul></details>}
      </article>)}
    </div>}
  </section>;
}
