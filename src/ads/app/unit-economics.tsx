"use client";
import { useEffect,useState } from "react";
import { calculateEconomics,economicsKey,initialEconomics,readEconomics,type EconomicsInput } from "../lib/unit-economics";
const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(value);
export default function UnitEconomics({ average }: {
    average: number | null;
}) {
    const [values, setValues] = useState(initialEconomics);
    const [ready, setReady] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        try {
            const saved = localStorage.getItem(economicsKey);
            if (saved !== null) {
                setValues(readEconomics(JSON.parse(saved)));
                setMessage("Saved assumptions loaded from this browser.");
            }
        }
        catch {
            setError("Saved assumptions could not be read; they have not been overwritten.");
        }
        setReady(true);
    }, []);
    function update(key: keyof EconomicsInput, value: string) {
        setValues(current => ({ ...current, [key]: value }));
        setMessage("Unsaved assumptions.");
        setError("");
    }
    let result: ReturnType<typeof calculateEconomics> | null = null;
    let validation = "";
    try {
        result = calculateEconomics(values);
    }
    catch (issue) {
        validation = issue instanceof Error ? issue.message : "Invalid assumptions.";
    }
    function save() {
        if (validation) {
            setError(validation);
            return;
        }
        try {
            localStorage.setItem(economicsKey, JSON.stringify(values));
            setMessage("Assumptions saved on this browser only.");
            setError("");
        }
        catch {
            setError("Could not save assumptions. Check browser storage.");
        }
    }
    return <section id="economics">
    <div className="section-heading"><div><p className="eyebrow">ORDER ECONOMICS / ESTIMATE</p><h2>Estimate break-even ROAS</h2></div></div>
    <div className="card">
      <p>Enter assumptions for the same order-value basis used in the ROAS you want to compare. ₹600 per item is your estimate; items per order and other deductions are required.</p>
      {average !== null && <p>Shopify average original order value: <strong>{money(average)}</strong> for the selected dates, across the whole store.
        {" "}It includes tax and shipping, is before refunds, and is not Meta-attributed or net revenue.
        {" "}<button type="button" className="text-button" onClick={() => update("revenue", average.toFixed(2))}>Use as an illustrative order value</button></p>}
      <div className="planner-fields">
        <label>Order value used for ROAS (₹)<input type="number" min="0.01" step="0.01" value={values.revenue} onChange={e => update("revenue", e.target.value)}/></label>
        <label>Average items per order<input type="number" min="0.01" step="0.01" value={values.items} onChange={e => update("items", e.target.value)}/></label>
        <label>Cost per item (₹)<input type="number" min="0" step="0.01" value={values.itemCost} onChange={e => update("itemCost", e.target.value)}/></label>
        <label>Other deductions per order (₹)<input type="number" min="0" step="0.01" value={values.deductions} onChange={e => update("deductions", e.target.value)}/></label>
        <label>Acquisition cost per order, optional (₹)<input type="number" min="0" step="0.01" value={values.acquisition} onChange={e => update("acquisition", e.target.value)}/></label>
      </div>
      <p className="fine">Include estimated tax liability, shipping, fees and expected refunds/returns in other deductions if not already covered by item cost. Enter 0 only if none apply. Avoid double-counting costs.</p>
      {result ? <dl className="planner-totals">
        <div><dt>Contribution before ads</dt><dd>{money(result.contribution)}</dd></div>
        <div><dt>Estimated break-even ROAS</dt><dd>{result.breakEvenRoas === null ? "Not attainable: contribution is not positive" : `${result.breakEvenRoas.toFixed(2)}×`}</dd></div>
        {result.resultAfterAds !== null && <div><dt>Estimated contribution after acquisition</dt><dd>{money(result.resultAfterAds)}</dd></div>}
      </dl> : <p className="fine">{validation}</p>}
      <p className="fine">Estimate = order value ÷ contribution before ads. Assumes acquisition cost and revenue represent the same orders and that the ROAS numerator uses this same value basis. Fixed overheads, repeat purchases and attribution differences are not included. It is not verified profit or a guarantee.</p>
      <button type="button" disabled={!ready || !!validation} onClick={save}>Save assumptions on this device</button>
      {message && <p className="fine" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </section>;
}
