"use client";
import { useState } from "react";
import type { StorefrontProduct } from "../lib/storefront-products";
import { storefrontProductUrl } from "../lib/storefront-products";
export default function ProductChoices({ products, label, disabled = false, onSelect }: {
    products: StorefrontProduct[];
    label: string;
    disabled?: boolean;
    onSelect?: (product: StorefrontProduct) => void;
}) {
    const [query, setQuery] = useState("");
    const matches = products.filter(product => `${product.title} ${product.handle} ${product.id}`.toLowerCase().includes(query.trim().toLowerCase()));
    return <section aria-label={label}>
    <label>{label}<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Product name or handle"/></label>
    <p className="fine">{matches.length} of {products.length} loaded products. Search checks only these results; availability is not verification of all sizes, stock or Meta catalog eligibility.</p>
    {!matches.length ? <p>No matching loaded products. Clear the search or load another page where available. You can still enter a verified name manually.</p>
            : <ul className="creative-choices">{matches.map(product => <li key={product.id}>
        <span><a href={storefrontProductUrl(product.handle)} target="_blank" rel="noopener noreferrer">{product.title}</a>
          <small>{product.available ? "At least one variant reported available" : "No available variant reported"}</small>
          <details><summary>Details</summary><small>Storefront product ID {product.id} / {product.handle}</small></details></span>
        {onSelect && <button type="button" className="secondary" disabled={disabled || !product.available} onClick={() => onSelect(product)}>Use this product</button>}
      </li>)}</ul>}
  </section>;
}
