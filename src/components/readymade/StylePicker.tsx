"use client";

import { useState } from "react";
import { ChevronDown, Search, Shirt } from "lucide-react";
import { rankStyleMatches, uniqueStyleChoices } from "@/lib/style-search";

type Style = { id?: string; name: string; image?: string | null; fallbackImage?: string | null };

type Props = {
  products: Style[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  label?: string;
  disabled?: boolean;
  valueMode?: "name" | "id";
};

export default function StylePicker({ products, value, onChange, className = "", label = "Select style", disabled = false, valueMode = "name" }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const productValue = (product: Props["products"][number]) => valueMode === "id" ? product.id ?? product.name : product.name;
  const selected = products.find((product) => productValue(product) === value);
  const imageFor = (style?: Style) => [style?.image, style?.fallbackImage].find(image => image && !failedImages.has(image));
  const failed = (image: string) => setFailedImages(current => new Set([...Array.from(current), image]));
  const matches = uniqueStyleChoices(rankStyleMatches(products, search), productValue);
  const selectedImage = imageFor(selected);
  return (
    <div className={`relative min-w-0 ${className}`} onKeyDown={(event) => {
      if (event.key === "Escape") setOpen(false);
    }}>
      <button type="button" disabled={disabled} aria-label={label} aria-expanded={open && !disabled} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 rounded-lg border border-gray-800 bg-black p-2 text-left text-sm text-white disabled:cursor-not-allowed">
        {selectedImage ? <img src={selectedImage} alt="" loading="lazy" onError={() => failed(selectedImage)} className="h-10 w-10 shrink-0 rounded object-cover" /> : <Shirt size={24} aria-label="Image unavailable" className="shrink-0 text-gray-500" />}
        <span className="min-w-0 flex-1 break-words">{selected?.name || value || "Select style..."}</span>
        <ChevronDown size={16} className="shrink-0" />
      </button>
      {open && !disabled && <div className="absolute left-0 top-full z-40 mt-1 w-full min-w-0 rounded-lg border border-gray-700 bg-[#111] p-2 shadow-xl sm:min-w-80">
        <label className="flex items-center gap-2 rounded border border-gray-700 px-2">
          <Search size={16} />
          <input autoFocus aria-label={label === "Select style" ? "Search product styles" : `Search ${label}`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search styles" className="min-w-0 flex-1 bg-transparent py-2 text-sm text-white outline-none" />
        </label>
        <div className="mt-2 max-h-72 overflow-y-auto">
          {matches.map(([optionValue, product]) => {
            const image = imageFor(product);
            return <button key={optionValue} type="button" aria-pressed={value === optionValue} onClick={() => { onChange(optionValue); setOpen(false); setSearch(""); }} className="flex w-full items-center gap-3 rounded p-2 text-left text-sm text-white hover:bg-gray-800 focus:bg-gray-800">
              {image ? <img src={image} alt="" loading="lazy" onError={() => failed(image)} className="h-14 w-12 shrink-0 rounded object-cover" /> : <Shirt size={24} aria-label="Image unavailable" className="h-14 w-12 shrink-0 text-gray-500" />}
              <span className="min-w-0 break-words">{product.name}</span>
            </button>;
          })}
          {matches.length === 0 && <p className="p-3 text-sm text-gray-400">No matching styles</p>}
        </div>
      </div>}
    </div>
  );
}