"use client";
import { useState } from "react";
import { historicalScenario,type History } from "../../lib/scenario-math";
export default function ScenarioCalculator({ histories, currency }: {
    histories: History[];
    currency: string;
}) {
    const [budget, setBudget] = useState("");
    const valid = /^\d{1,8}(?:\.\d{1,2})?$/.test(budget) && Number(budget) > 0;
    const result = valid ? historicalScenario(histories, Number(budget)) : null;
    const eligible = historicalScenario(histories, 1000) !== null;
    const money = (value: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    return <div className="card">
    <h2>Illustrative budget scenarios</h2>
    <p>Enter a total test budget for this one account. We apply each historical period’s purchase value per unit of spend and purchase count per unit of spend to that budget.</p>
    {!eligible ? <p className="notice">No numeric scenario: both periods need spend and at least 20 reported website purchases, plus purchase value. This conservative screening rule does not establish reliability. Review the historical evidence above instead.</p> : <>
      <label>Total hypothetical spend ({currency})<input type="number" min="0.01" max="99999999" step="0.01" value={budget} onChange={event => setBudget(event.target.value)} placeholder="Enter a total test budget"/></label>
      {budget && !valid && <p className="error" role="alert">Enter a positive amount up to 99,999,999, with at most two decimal places.</p>}
      {result && <div className="notice" role="status">
        <strong>Historical-rate scenarios—not a prediction:</strong>
        <p>Meta-attributed website purchase value: {money(result.minValue)} to {money(result.maxValue)}.</p>
        <p>Meta-attributed website purchases: {result.minPurchases.toFixed(1)} to {result.maxPurchases.toFixed(1)} (arithmetic estimates, not actual orders).</p>
      </div>}
    </>}
    <p className="fine">The endpoints are the two historical rates, not a statistical confidence interval or a minimum/maximum outcome. Actual results can fall outside them, including zero. Assumes the same rate at a different budget, which may not hold. New products, creatives, targeting, auction conditions and tracking can change performance. Meta-attributed purchases are not Shopify store orders; value is not profit. Do not combine scenarios across accounts because attribution can overlap.</p>
  </div>;
}
