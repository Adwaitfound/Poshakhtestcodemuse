"use client";
import { useActionState } from "@/ads/use-action-state";
import { useState } from "react";
import MetaPreview from "../explorer/meta-preview";
import { loadCreativePage,type LibraryState } from "./creative-library-actions";
export type CreativeSelection = {
    account: string;
    id: string;
    name: string;
};
export default function CreativeLibrary({ account, disabled, selected, onSelect }: {
    account: string;
    disabled: boolean;
    selected: string;
    onSelect: (id: string, name: string) => void;
}) {
    const [state, action, pending] = useActionState(loadCreativePage, { status: "idle" } satisfies LibraryState);
    const page = state.status === "ready" && state.account === account ? state.page : null;
    const [query, setQuery] = useState("");
    const matches = page?.assets.filter(asset => `${asset.name} ${asset.id}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
    return <section className="creative-library">
    <h3>Choose an existing creative</h3>
    <p className="fine">Browse 50 at a time for account ending {account.slice(-4)}. Choosing an item changes only this form; review its contents before creating.</p>
    <form action={action}>
      <input type="hidden" name="account" value={account}/>
      <input type="hidden" name="cursor" value=""/>
      <button className="secondary" type="submit" disabled={pending || disabled}>{pending ? "Loading…" : page ? "Start from first page" : "Browse creatives"}</button>
    </form>
    {state.status === "error" && <p className="error" role="alert">{state.message}</p>}
    {selected && /^\d{1,30}$/.test(selected) && <MetaPreview key={`${account}-${selected}`} account={account} creativeId={selected}/>}
    {page && <>
      <label>Find a creative on this page<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Creative name or ID"/></label>
      <p className="fine">Search filters these {page.assets.length} loaded items only; use Next to check more. Eligibility must still be verified.</p>
      {!matches.length ? <p>No matching creatives on this page.</p> : <ul className="creative-choices">
        {matches.map(asset => <li key={asset.id}><span>{asset.name}<details><summary>Details</summary><small>Creative ID {asset.id} / account ending {account.slice(-4)}</small></details></span>
          <button type="button" className="secondary" disabled={pending || disabled} onClick={() => onSelect(asset.id, asset.name)}>
            {selected === asset.id ? "Selected" : "Select"}
          </button></li>)}
      </ul>}
      {page.nextCursor && <form action={action}>
        <input type="hidden" name="account" value={account}/>
        <input type="hidden" name="cursor" value={page.nextCursor}/>
        <button className="secondary" type="submit" disabled={pending || disabled}>{pending ? "Loading…" : "Next 50 creatives"}</button>
      </form>}
      {!page.nextCursor && <p className="fine">End of the creatives returned by Meta.</p>}
    </>}
  </section>;
}
