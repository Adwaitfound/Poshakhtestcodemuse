"use client";
import { useActionState } from "@/ads/use-action-state";
import { loadMetaPreview,type PreviewState } from "./preview-actions";
export default function MetaPreview({ account, creativeId }: {
    account: string;
    creativeId: string;
}) {
    const [state, action, pending] = useActionState(loadMetaPreview, { status: "idle" } satisfies PreviewState);
    return <div className="meta-preview">
    <form action={action}><input type="hidden" name="account" value={account}/>
      <input type="hidden" name="creativeId" value={creativeId}/>
      <button className="secondary" type="submit" disabled={pending}>{pending ? "Loading Meta preview…" : "View / play Meta preview"}</button>
    </form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {state.status === "ready" && <>
      <iframe title="Meta mobile feed creative preview" src={state.url} sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" loading="lazy" className="meta-preview-frame" allow="autoplay; encrypted-media"/>
      <p className="fine">This is Meta&apos;s mobile-feed preview, not every placement. Playback depends on Meta and your browser&apos;s Facebook session. The preview expires.</p>
    </>}
  </div>;
}
