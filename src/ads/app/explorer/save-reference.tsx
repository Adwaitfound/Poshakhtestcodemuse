"use client";
import { useState } from "react";
import { addCreativeReference,campaignPlanStorageKey,initialPlan,readCampaignPlan } from "../../lib/planner";
export default function SaveReference({ accountId, campaignId, adId }: {
    accountId: string;
    campaignId: string;
    adId: string;
}) {
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    function save() {
        try {
            const saved = localStorage.getItem(campaignPlanStorageKey);
            const plan = saved === null ? { ...initialPlan } : readCampaignPlan(JSON.parse(saved));
            const updated = addCreativeReference(plan, accountId, campaignId, adId);
            if (updated === plan) {
                setError("");
                setMessage("This reference is already in your saved draft.");
                return;
            }
            localStorage.setItem(campaignPlanStorageKey, JSON.stringify(updated));
            setError("");
            setMessage("Reference added to the saved draft on this device. No ad was linked or changed.");
        }
        catch (issue) {
            setMessage("");
            setError(issue instanceof Error && issue.message.includes("5,000")
                ? "The draft’s creative notes are full. Shorten them before adding another reference."
                : "Could not update the saved draft. It was not overwritten; check its contents and browser storage.");
        }
    }
    return <div><button type="button" className="button secondary" onClick={save}>Add reference to saved draft</button>
    {message && <p className="fine planner-feedback" role="status">{message}</p>}
    {error && <p className="error planner-feedback" role="alert">{error}</p>}
  </div>;
}
