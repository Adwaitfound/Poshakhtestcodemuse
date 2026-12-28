"use client";
import { useActionState } from "@/ads/use-action-state";
import type { StorefrontProduct } from "../../lib/storefront-products";
import ProductChoices from "../product-choices";
import { loadStorefrontPage,type StorefrontState } from "./storefront-actions";
export default function StorefrontBrowser({ onSelect }: {
    onSelect?: (product: StorefrontProduct) => void;
} = {}) {
    const [state, action, pending] = useActionState(loadStorefrontPage, { status: "idle" } satisfies StorefrontState);
    const current = state.status === "ready" ? state.page : 1;
    return <section className="card audience-section">
    <p className="eyebrow">PRODUCT FOCUS / READ ONLY</p><h2>Products on your storefront</h2>
    <p>Browse publicly listed products and their reported variant availability. This checks the website only; it does not verify Shopify Admin status, every market, or eligibility in a Meta catalog.</p>
    <form action={action}><input type="hidden" name="page" value="1"/><button className="secondary" disabled={pending}>
      {pending ? "Checking storefront…" : "Check storefront products"}
    </button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <>
      <p className="fine">Page {state.page} · {state.result.products.length} products returned · results may change between pages.</p>
      {state.result.products.length === 0 ? <p>No products were returned on this page.</p> :
                <ProductChoices label="Search loaded storefront products" products={state.result.products} disabled={pending} onSelect={onSelect}/>}
      <div className="explorer-tabs">
        {current > 1 && <form action={action}><input type="hidden" name="page" value={current - 1}/>
          <button className="secondary" disabled={pending}>Previous page</button></form>}
        {state.result.hasMore && current < 100 && <form action={action}><input type="hidden" name="page" value={current + 1}/>
          <button className="secondary" disabled={pending}>Next page</button></form>}
      </div>
      {state.result.hasMore && current === 100 && <p className="error">The browser reached its page limit. More products may exist.</p>}
    </>}
  </section>;
}
