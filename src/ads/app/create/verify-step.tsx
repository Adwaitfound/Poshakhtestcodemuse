"use client";
import { useActionState } from "@/ads/use-action-state";
import { verifyPendingCreation,type CompleteState } from "./complete-actions";
export default function VerifyStep({ jobId, step }: {
    jobId: string;
    step: string;
}) {
    const [state, action, pending] = useActionState(verifyPendingCreation, { status: "idle", message: "" } satisfies CompleteState);
    return <form action={action}>
    <input type="hidden" name="jobId" value={jobId}/><input type="hidden" name="step" value={step}/>
    <button type="submit" className="secondary" disabled={pending || state.status === "created"}>{pending ? "Checking Meta…" : "Verify recorded object"}</button>
    {state.message && <p className={state.status === "error" ? "error" : "fine"} role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
  </form>;
}
