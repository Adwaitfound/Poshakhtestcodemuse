"use client";
import { useState } from "react";
import type { LabPlan,TargetingType } from "../../lib/audience-lab";
import { applyProductAudiences,inferProductCategory,productCategories,recommendProductAudiences,type AudienceBrief,type ProductAudienceInput } from "../../lib/product-audiences";
import { readProductInputDraft } from "../../lib/product-input-draft";
import type { StorefrontProduct } from "../../lib/storefront-products";
import DraftRecovery from "../draft-recovery";
import ProductChoices from "../product-choices";
import { loadAudienceProducts } from "./actions";
export default function ProductRecommendations({ plan, onApply, onSearch }: {
    plan: LabPlan;
    onApply: (next: LabPlan) => void;
    onSearch: (key: string, query: string, type: TargetingType) => void;
}) {
    const [inputs, setInputs] = useState<ProductAudienceInput[]>(() => plan.products.map(name => ({
        name, category: inferProductCategory(name) ?? "tops", features: ""
    })));
    const [catalog, setCatalog] = useState<StorefrontProduct[] | null>(null);
    const [showBriefs, setShowBriefs] = useState(false);
    const [briefs, setBriefs] = useState<{
        items: AudienceBrief[];
        signature: string;
    } | null>(() => {
        const products = plan.products.map(name => ({ name, category: inferProductCategory(name) ?? "tops", features: "" }));
        return { items: recommendProductAudiences(products), signature: JSON.stringify(products) };
    });
    const [pending, setPending] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
    const signature = JSON.stringify(inputs);
    const current = briefs?.signature === signature ? briefs.items : null;
    function edit(index: number, patch: Partial<ProductAudienceInput>) {
        setInputs(items => items.map((item, slot) => slot === index ? { ...item, ...patch } : item));
        setError("");
        setMessage("");
    }
    async function loadProducts() {
        setPending(true);
        setError("");
        try {
            const response = await loadAudienceProducts();
            if (response.status === "error") {
                setError(response.message);
                setCatalog(null);
            }
            else {
                setCatalog(response.data);
                setMessage("Live public product names loaded. Available means at least one variant; prices, all sizes and catalog eligibility still need review.");
            }
        }
        catch (issue) {
            console.error("Audience storefront read failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Storefront request failed. No product selection was changed. Retry this read or enter verified product names manually.");
        }
        finally {
            setPending(false);
        }
    }
    function generate() {
        try {
            setBriefs({ items: recommendProductAudiences(inputs), signature });
            setShowBriefs(true);
            setError("");
            setMessage("Ten product-led briefs prepared locally. No Meta requests or live changes.");
        }
        catch (issue) {
            setError(issue instanceof Error ? issue.message : "Product briefs could not be prepared.");
        }
    }
    return <section className="card" id="product-audience-briefs">
    <h2>{showBriefs ? "Review your audience ideas" : "Choose your three products"}</h2>
    <p>{showBriefs ? "Open an idea to see why it fits. Use the ideas in your plan when ready; no ads will be created." :
            "Confirm each product, garment type and true features. Then we will suggest ten audience ideas."}</p>
    <DraftRecovery storageKey="poshakh-product-input-recovery-v1" account={plan.account} value={{ account: plan.account, inputs }} validate={readProductInputDraft} paused={pending} scopeNote="Recovers these three product names, categories and feature notes, not generated briefs or live catalog results." onResume={draft => { setInputs(draft.inputs); setBriefs(null); setShowBriefs(false); setError(""); setMessage(`Product inputs resumed from account ending ${draft.account.slice(-4)}. The current audience-plan account is unchanged; confirm product fit before applying.`); }}/>
    <div hidden={showBriefs}>
    <button type="button" className="secondary" disabled={pending} onClick={loadProducts}>{pending ? "Loading products..." : "Load real storefront products - read only"}</button>
    <button type="button" className="text-button" onClick={() => {
            setInputs(plan.products.map(name => ({ name, category: inferProductCategory(name) ?? "tops", features: "" })));
            setBriefs(null);
            setMessage("Current plan product names copied. Confirm categories/features and generate briefs.");
        }}>Use current plan products</button>
    <div className="lab-product-grid">{inputs.map((input, index) => <article className="lab-product-card" key={index}>
      <h3>Product {index + 1}</h3>
      {catalog && <details><summary>Find storefront product {index + 1}</summary>
        <ProductChoices label={`Search storefront product ${index + 1}`} products={catalog} disabled={pending} onSelect={product => edit(index, { name: product.title, category: inferProductCategory(product.title) ?? input.category, features: "" })}/>
      </details>}
      <div className="planner-fields">
        <label>Recommendation product {index + 1} name<input maxLength={300} value={input.name} onChange={event => edit(index, { name: event.target.value })}/></label>
        <label>Confirmed garment category {index + 1}<select value={input.category} onChange={event => {
                const category = productCategories.find(category => category === event.target.value);
                if (category)
                    edit(index, { category });
            }}>{productCategories.map(category => <option key={category} value={category}>{category}</option>)}</select></label>
        <label>Confirmed product {index + 1} features<input maxLength={500} placeholder="e.g. cotton, block print, keyhole neck; only confirmed claims" value={input.features} onChange={event => edit(index, { features: event.target.value })}/></label>
      </div>
    </article>)}</div>
    <button type="button" onClick={generate}>Next: suggest audience ideas</button>
    <details className="advanced-details"><summary>How the suggestions work</summary>
      <p className="fine">Rule-based garment/category hypotheses, not discovered buyers or predicted ROAS. Unknown products default to tops; confirm the category. Live availability means at least one variant, not all sizes or catalog eligibility.</p>
    </details>
    </div>
    <div hidden={!showBriefs}>
    <button type="button" className="secondary" onClick={() => setShowBriefs(false)}>Back: edit products</button>
    {!current && <button type="button" onClick={generate}>Refresh audience ideas</button>}
    {briefs && !current && <p className="notice">Products changed. Regenerate briefs before applying or preparing searches.</p>}
    {current && <>
      <p className="notice">Start with the broad control and product-fit ideas. Actor, luxury and travel ideas are exploratory, not proven winners. Keep the same three products and creatives in each ad set.</p>
      <details className="advanced-details"><summary>Starting ages &amp; evidence limitations</summary>
        <p>25-54, all genders is a matched starting hypothesis, not a proven best demographic. Historical women 25-34: 19 purchases, about 0.99x ROAS; women 18-24: six, about 3.33x. Neither proves a winning audience. We have no product-by-interest demographic purchase evidence. Search terms must be verified with Meta.</p>
      </details>
      <div className="lab-brief-actions">
        <strong>10 proposed tests · Expand any brief to review</strong>
        <button type="button" onClick={() => {
                try {
                    onApply(applyProductAudiences(plan, inputs));
                    setMessage("Product-led cells applied locally. Signal selections and mappings cleared; budget and creative notes unchanged. Save explicitly.");
                }
                catch (issue) {
                    setError(issue instanceof Error ? issue.message : "Could not apply product-led plan.");
                }
            }}>Use these 10 briefs in my plan</button>
      </div>
      <div className="lab-cell-list">{current.map((brief, index) => <details className="lab-cell" key={brief.cell.key}>
        <summary><span className="lab-cell-number">{index + 1}</span><span><strong>{brief.cell.name}</strong>
          <small>{brief.searches.length ? brief.searches.map(search => search.query).join(" / ") : "No detailed targeting"}</small></span>
          <span className={`badge ${brief.priority === "Exploratory" ? "warning" : ""}`}>{brief.priority}</span></summary>
        <div className="lab-cell-body">
        <p><strong>Products:</strong> {inputs.map(input => input.name).join(" / ")}</p>
        <p><strong>Audience proposal:</strong> India, ages 25-54, all genders. Website Purchase. Value rules off.</p>
        <details><summary>Why this relates to each selected product</summary><ul>{brief.productReasons.map((reason, slot) => <li key={slot}>{reason}</li>)}</ul></details>
        <p><strong>Creative direction for a later creative round:</strong> {brief.creative}</p>
        <p className="fine">Do not change creative by audience in the initial audience test; that would confound the comparison.</p>
        {brief.searches.length ? <><strong>Specific targeting searches to verify:</strong>
          <ul>{brief.searches.map(search => <li key={`${search.type}:${search.query}`}>
            {search.query} <span className="fine">({search.type}; not yet verified)</span>{" "}
            <button type="button" className="text-button" disabled={plan.cells?.find(cell => cell.key === brief.cell.key)?.name !== brief.cell.name ||
                            JSON.stringify(plan.products) !== JSON.stringify(inputs.map(input => input.name.trim()))} onClick={() => onSearch(brief.cell.key, search.query, search.type)}>Prepare this search</button>
          </li>)}</ul></> : <p>No detailed signals: this is the broad benchmark.</p>}
        <p className="fine">No audience-size, purchase-efficiency, celebrity endorsement, income or traveller-value claim. Meta may not offer these options; use only returned, relevant matches.</p>
        </div>
      </details>)}</div>
      <p className="fine">Using these briefs replaces local cells and product names, clearing previous selected signals and mappings. Account, budget and creative notes stay unchanged. Save separately; no ads are created.</p>
    </>}
    </div>
    {message && <p role="status" className="notice">{message}</p>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>;
}
