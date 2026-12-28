"use client";
import { useActionState } from "@/ads/use-action-state";
import { retryPausedStep,type CompleteState } from "./complete-actions";
export default function RetryStep({ jobId, step, request, enabled }: {
    jobId: string;
    step: string;
    request: string;
    enabled: boolean;
}) {
    const [state, action, pending] = useActionState(retryPausedStep, { status: "idle", message: "" } satisfies CompleteState);
    return <details><summary>Review possible retry of this paused {step}</summary>
    <p>A retry can create this object if the original did not. It uses the identical stored request and key, never activates it, and does not continue to later steps. Check Ads Manager first.</p>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{request}</pre>
    <p className="fine">Available only for a settled attempt, at least two minutes after it ended and within six days of the original request. A crash during sending remains blocked for manual investigation.</p>
    <form action={action}>
      <input type="hidden" name="jobId" value={jobId}/><input type="hidden" name="step" value={step}/><input type="hidden" name="request" value={request}/>
      <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/>
        <span>I reviewed this exact request and approve retrying it as paused.</span></label>
      <button className="secondary" type="submit" disabled={!enabled || pending || state.status === "created" || state.status === "uncertain"}>
        {pending ? "Checking and retrying…" : "Retry this paused step"}
      </button>
      {!enabled && <p className="fine">Retry is disabled while full creation is disabled.</p>}
      {state.message && <p className={state.status === "created" ? "notice" : "error"} role={state.status === "created" ? "status" : "alert"}>{state.message}</p>}
    </form>
  </details>;
}
