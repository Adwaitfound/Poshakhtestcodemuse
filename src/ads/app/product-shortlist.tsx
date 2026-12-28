"use client";
import { useActionState } from "@/ads/use-action-state";
import { useEffect,useState } from "react";
import { estimateProductMargin,readProductMarginAssumptions } from "../lib/product-margin";
import { checkProductDemand,type DemandState } from "./campaign-review/product-demand-actions";
type Assumption = {
    price: string;
    costs: string;
};
type Assumptions = Record<string, Assumption>;
const key = "poshakh-product-margin-assumptions-v1";
const empty: Assumption = { price: "", costs: "" };
const money = (value: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
export default function ProductShortlist({ since, until }: {
    since: string;
    until: string;
}) {
    const [state, action, pending] = useActionState(checkProductDemand, { status: "idle" } satisfies DemandState);
    const [assumptions, setAssumptions] = useState<Assumptions>({});
    const [ready, setReady] = useState(false), [error, setError] = useState(""), [success, setSuccess] = useState("");
    const [visible, setVisible] = useState(10);
    useEffect(() => {
        try {
            const saved = localStorage.getItem(key);
            setAssumptions(saved === null ? {} : readProductMarginAssumptions(JSON.parse(saved)));
        }
        catch (issue) {
            console.error("Product margin assumptions could not be read", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Saved product assumptions could not be read; they were not replaced. Check browser storage before saving.");
        }
        setReady(true);
    }, []);
    function update(id: string, field: keyof Assumption, value: string) {
        setAssumptions(current => ({ ...current, [id]: { ...(current[id] ?? empty), [field]: value } }));
        setSuccess("");
        setError("");
    }
    function save() {
        try {
            const validated = readProductMarginAssumptions(assumptions);
            for (const assumption of Object.values(validated))
                if (assumption.price || assumption.costs)
                    estimateProductMargin(assumption);
            localStorage.setItem(key, JSON.stringify(validated));
            setAssumptions(validated);
            setSuccess("Margin assumptions saved on this browser only.");
            setError("");
        }
        catch (issue) {
            console.error("Product margin assumptions save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError(issue instanceof Error ? issue.message : "Product assumptions were not saved.");
        }
    }
    const result = state.status === "ready" ? state.result : null;
    const totalOrders = result?.products.reduce((sum, product) => sum + product.orders, 0) ?? 0;
    return <section className="card">
    <h2>Product demand &amp; supplied margins</h2>
    <p>Read unique-SKU-matched Shopify product demand alongside public variant availability. All channels, not Meta-attributed sales. Enter your own per-item price and variable costs to estimate a contribution-based target.</p>
    <form action={action} className="insights-filters">
      <input type="hidden" name="range" value="custom"/><input type="hidden" name="since" value={since}/><input type="hidden" name="until" value={until}/>
      <button type="submit" disabled={pending}>{pending ? "Reading Shopify demand…" : `Load store demand (${since}–${until})`}</button>
    </form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {result && <>
      <p className="fine">{result.period.since} to {result.period.until} UTC order-created dates. {result.availableProducts} public products with an available variant; {result.unmatchedLines} unmatched order lines. {totalOrders} product-order occurrences in this list. Original units/orders can include refunded orders; missing SKU matches are excluded.</p>
      {!result.products.length ? <p>No available, unique-SKU-matched products had eligible orders in this period. This is not proof of no demand.</p> :
                <div className="product-margin-list">{result.products.slice(0, visible).map(product => {
                        const current = assumptions[product.id] ?? empty;
                        let estimate: ReturnType<typeof estimateProductMargin> = null, validation = "";
                        if (current.price || current.costs)
                            try {
                                estimate = estimateProductMargin(current);
                            }
                            catch (issue) {
                                validation = issue instanceof Error ? issue.message : "Check the assumptions.";
                            }
                        return <article className="product-margin-card" key={product.id}>
            <h3><a href={product.url} target="_blank" rel="noopener noreferrer">{product.title} ↗</a></h3>
            <p>{product.orders} eligible order occurrences · {product.units} original units · all-channel store demand</p>
            <p className="fine">At least one available storefront variant was reported; individual sizes, stock across markets and catalog eligibility are not verified.</p>
            <div className="planner-fields">
              <label>Supplied selling price per item ({result.currency})<input inputMode="decimal" value={current.price} onChange={event => update(product.id, "price", event.target.value)}/></label>
              <label>All variable costs per item ({result.currency})<input inputMode="decimal" value={current.costs} onChange={event => update(product.id, "costs", event.target.value)} placeholder="Item, fee, fulfilment, return estimate"/></label>
            </div>
            {validation && <p className="error" role="alert">{validation}</p>}
            {estimate && <p className={estimate.contribution > 0 ? "notice" : "error"}>{estimate.contribution > 0 ? `Estimated contribution/item ${money(estimate.contribution, result.currency)}; illustrative break-even ROAS ${estimate.breakEvenRoas!.toFixed(2)}×.` : "No positive contribution under these supplied assumptions; no break-even ROAS."}</p>}
            <p className="fine">This estimate assumes Meta purchase value uses the supplied per-item price basis and one item per attributed purchase. It is not net profit; include taxes, payment fees, fulfilment, shipping subsidy, returns and other variable costs. Demand ranks store orders, not ad performance.</p>
          </article>;
                    })}</div>}
      {result.products.length > visible && <button type="button" className="secondary" onClick={() => setVisible(value => value + 10)}>Show 10 more products</button>}
      <button type="button" disabled={!ready} onClick={save}>Save supplied margins on this device</button>
      {success && <p className="fine" role="status">{success}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </>}
    <p className="fine">The read uses Shopify orders and the public storefront only. It does not expose customer details or modify inventory, orders, ads or budgets. Shopify reporting is limited to the supported recent order window.</p>
  </section>;
}
