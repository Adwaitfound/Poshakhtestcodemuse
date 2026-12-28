"use client";
import { useState } from "react";
export type ControlData = {
    account: string;
    campaign: string;
    range: string;
    since: string;
    until: string;
    campaigns: {
        id: string;
        name: string;
        status: string;
    }[];
};
export default function ComparisonControls({ accounts, left, right }: {
    accounts: string[];
    left: ControlData;
    right: ControlData;
}) {
    const [values, setValues] = useState([left, right]);
    function change(index: number, patch: Partial<ControlData>) {
        setValues(current => current.map((item, position) => position === index ? { ...item, ...patch } : item));
    }
    return <form method="get" className="card comparison-controls">
    <div className="two-column">{values.map((side, index) => {
            const prefix = index === 0 ? "a" : "b";
            return <fieldset key={prefix}>
        <legend>{index === 0 ? "Campaign A" : "Campaign B"}</legend>
        <label>Ad account<select name={`${prefix}Account`} value={side.account} onChange={event => {
                    change(index, { account: event.target.value, campaign: "", campaigns: [] });
                }}>{accounts.map(id => <option key={id} value={id}>Account ending {id.slice(-4)}</option>)}</select></label>
        <label>Campaign<select name={`${prefix}Campaign`} value={side.campaign} onChange={event => change(index, { campaign: event.target.value })}>
          <option value="">Select a campaign</option>
          {side.campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name} ({campaign.status.replaceAll("_", " ")})</option>)}
        </select></label>
        {side.campaigns.length === 0 && <p className="fine">Campaign list not loaded or empty. Apply to retry and check any error below.</p>}
        <label>Reporting dates<select name={`${prefix}Range`} value={side.range} onChange={event => change(index, { range: event.target.value })}>
          <option value="today">Today</option><option value="yesterday">Yesterday</option>
          <option value="7d">Last 7 completed days</option><option value="30d">Last 30 completed days</option>
          <option value="90d">Last 90 completed days</option><option value="lifetime">Lifetime (Meta)</option><option value="custom">Custom dates</option>
        </select></label>
        {side.range === "custom" && <>
          <label>Start date<input type="date" name={`${prefix}Since`} required value={side.since} onChange={event => change(index, { since: event.target.value })}/></label>
          <label>End date<input type="date" name={`${prefix}Until`} required value={side.until} onChange={event => change(index, { until: event.target.value })}/></label>
        </>}
      </fieldset>;
        })}</div>
    <button type="submit">Apply comparison</button>
    <p className="fine">Changing accounts requires Apply once to load that account’s campaign list, then select a campaign and Apply again.</p>
  </form>;
}
