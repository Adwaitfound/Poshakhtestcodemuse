"use client";
import { useActionState } from "@/ads/use-action-state";
import { checkPermissions,type PermissionState } from "./permission-actions";
export default function PermissionCheck() {
    const [state, action, pending] = useActionState(checkPermissions, { status: "idle" } satisfies PermissionState);
    return <div className="permission-check">
    <form action={action}><button type="submit" className="secondary" disabled={pending}>
      {pending ? "Checking with Meta…" : "Check current token permissions"}
    </button></form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "checked" && <div role="status" className="permission-results">
      <p><strong>ads_management:</strong> {state.permissions.adsManagement ? "Granted" : "Not reported as granted"}</p>
      <p><strong>pages_read_engagement:</strong> {state.permissions.pagesReadEngagement ? "Granted" : "Not reported as granted"}</p>
      <p className="fine">This checks token permissions only. It does not confirm Page access, asset eligibility or that new-media creation is implemented.</p>
    </div>}
  </div>;
}
