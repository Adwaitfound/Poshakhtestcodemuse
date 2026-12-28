"use client";
import { useEffect,useState } from "react";
const key = "poshakh-tracking-review-v1";
const checks = [
    "Confirmed the store is connected to the intended Meta dataset/pixel.",
    "Reviewed browser/server Purchase events, deduplication, value and currency.",
    "Reviewed consent, test-event diagnostics and attribution/conversion delays.",
    "Compared Meta-attributed purchases with store orders without expecting equality."
];
export default function TrackingReview() {
    const [values, setValues] = useState<boolean[]>(checks.map(() => false));
    const [ready, setReady] = useState(false), [error, setError] = useState("");
    useEffect(() => {
        try {
            const saved = localStorage.getItem(key);
            if (saved !== null) {
                const parsed: unknown = JSON.parse(saved);
                if (!Array.isArray(parsed) || parsed.length !== checks.length || parsed.some(value => typeof value !== "boolean"))
                    throw new Error("Saved review is invalid.");
                setValues(parsed);
            }
        }
        catch (issue) {
            console.error("Tracking review could not be read", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Saved self-review could not be read. It was not overwritten; check browser storage.");
        }
        setReady(true);
    }, []);
    function update(index: number, checked: boolean) {
        const next = values.map((value, position) => position === index ? checked : value);
        setValues(next);
        try {
            localStorage.setItem(key, JSON.stringify(next));
            setError("");
        }
        catch (issue) {
            console.error("Tracking review save failed", { type: issue instanceof Error ? issue.name : "Unknown" });
            setError("Self-review was not saved. Check browser storage; this does not change the tracking status.");
        }
    }
    return <div className="card">
    <p><strong>Tracking is not automatically verified.</strong> Reporting access and these operator self-checks do not confirm pixel correctness.</p>
    {checks.map((check, index) => <label className="tracking-check" key={check}>
      <input type="checkbox" checked={values[index]} disabled={!ready} onChange={event => update(index, event.target.checked)}/>
      {check}
    </label>)}
    <p className="fine">{values.filter(Boolean).length}/{checks.length} self-reported checks marked on this device. No Meta diagnostic API was run; this is not a certification.</p>
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
