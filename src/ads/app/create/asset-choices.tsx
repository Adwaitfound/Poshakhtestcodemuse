"use client";
import { useState } from "react";
import type { AssetResult } from "../../lib/creation-assets";
export default function AssetChoices({ kind, account, result, selected, disabled = false, onSelect }: {
    kind: "Page" | "pixel";
    account: string;
    result: AssetResult;
    selected?: string;
    disabled?: boolean;
    onSelect?: (id: string) => void;
}) {
    const [query, setQuery] = useState("");
    const matches = result.status === "connected" ? result.assets.filter(asset => `${asset.name} ${asset.id}`.toLowerCase().includes(query.trim().toLowerCase())) : [];
    return <section aria-label={`${kind} choices`}>
    <h3>{kind === "Page" ? "Pages" : "Purchase pixel"}</h3>
    <p className="fine">Account ending {account.slice(-4)}. Returned access is not proof of {kind === "Page" ? "advertising eligibility. An existing creative keeps its own Page; this list does not change it." : "correct Purchase tracking. Confirm the pixel belongs to your website and receives the intended events."}</p>
    {result.status === "error" ? <>
      <p className="error" role="alert">{result.message}</p>
      <p className="fine">Check the system user&apos;s assigned {kind === "Page" ? "Page" : "ad-account and pixel"} access in Meta Business Settings and the private server connection, then retry. Do not paste tokens here.</p>
    </> : <>
      <label>Find a {kind}<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={`${kind} name or ID`}/></label>
      <p className="fine">{matches.length} of {result.assets.length} returned. No item is selected automatically.</p>
      {!result.assets.length ? <p>No {kind === "Page" ? "Pages" : "pixels"} returned. This does not prove none exist. Check assigned asset access before retrying.</p>
                : !matches.length ? <p>No matching {kind === "Page" ? "Pages" : "pixels"}. Try another name or ID, or clear the search.</p>
                    : <ul className="creative-choices">{matches.map(asset => <li key={asset.id}>
          <span><strong>{asset.name}</strong><details><summary>Details</summary><small>{kind} ID {asset.id} / account ending {account.slice(-4)}</small></details></span>
          {onSelect && <button type="button" className="secondary" disabled={disabled} onClick={() => onSelect(asset.id)}>{selected === asset.id ? "Selected" : `Use this ${kind}`}</button>}
        </li>)}</ul>}
      {selected && <p className="fine">Selected pixel: {result.assets.find(asset => asset.id === selected)?.name ?? "Not in this returned list; check the advanced ID and access before approval."}</p>}
    </>}
  </section>;
}
