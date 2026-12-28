"use client";
import { useActionState } from "@/ads/use-action-state";
import { cancelUnsubmittedCreation,type CompleteState } from "./complete-actions";
export default function CancelUnsubmitted({ jobId }: {
    jobId: string;
}) {
    const [state, action, pending] = useActionState(cancelUnsubmittedCreation, { status: "idle", message: "" } satisfies CompleteState);
    return <form action={action}>
    <input type="hidden" name="jobId" value={jobId}/>
    <label className="creation-confirm"><input type="checkbox" name="confirm" value="yes" required/>
      <span>Cancel this unsubmitted request in the shared approval ledger. This cannot cancel any existing Meta object.</span></label>
    <button className="secondary" type="submit" disabled={pending || state.status === "created"}>
      {pending ? "Cancelling…" : "Cancel unsubmitted request"}
    </button>
    {state.message && <p className={state.status === "error" ? "error" : "fine"} role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
  </form>;
}
