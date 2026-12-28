"use client";
import { useActionState } from "@/ads/use-action-state";
import { loadCreationAssets,type AssetState } from "./asset-actions";
import AssetChoices from "./asset-choices";
export default function PixelPicker({ account, selected, disabled, onSelect }: {
    account: string;
    selected: string;
    disabled: boolean;
    onSelect: (id: string) => void;
}) {
    const [state, action, pending] = useActionState(loadCreationAssets, { status: "idle" } satisfies AssetState);
    const assets = state.status === "ready" && state.account === account ? state.assets : null;
    return <section aria-label="Choose a Purchase pixel">
    <h3>Choose your website pixel</h3>
    <form action={action}>
      <input type="hidden" name="account" value={account}/>
      <button type="submit" className="secondary" disabled={disabled || pending}>{pending ? "Loading assets..." : assets ? "Refresh pixels & Pages" : "Load pixels & Pages - read only"}</button>
    </form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {assets && <>
      <AssetChoices kind="pixel" account={account} result={assets.pixels} selected={selected} disabled={disabled || pending} onSelect={onSelect}/>
      <details><summary>Check available Pages</summary><AssetChoices kind="Page" account={account} result={assets.pages}/></details>
    </>}
  </section>;
}
