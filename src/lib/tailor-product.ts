export type TailorProductRef = {
  id?: string | null;
  name?: string | null;
};

export type TailorProductLike = {
  id?: string | null;
  name: string;
  image?: string | null;
};

// Strips pasted URLs, tab-separated image columns and trailing separators so
// legacy catalogue lines such as "Name\t[" resolve to the same product name.
export function cleanTailorProductName(value?: string | null) {
  if (!value) return "Unnamed Item";
  return (
    String(value)
      .split(/https?:\/\//i)[0]
      .split("\t")[0]
      .replace(/[\s,:\-\[\]]+$/, "")
      .trim() || "Unnamed Item"
  );
}

export function tailorProductKey(value?: string | null) {
  return cleanTailorProductName(value).replace(/\s+/g, " ").toLowerCase();
}

// Resolves a task or piece to a catalogue product. The product ID wins when it
// exists. Otherwise only an exact normalized name match is accepted, or a
// substring match when exactly one product qualifies, so loose matches cannot
// attach the wrong product or image.
export function findTailorProduct<T extends TailorProductLike>(
  products: T[],
  ref: TailorProductRef,
): T | undefined {
  if (ref.id) {
    const byId = products.find((product) => product.id === ref.id);
    if (byId) return byId;
  }
  const key = tailorProductKey(ref.name);
  if (!key || key === "unnamed item") return undefined;
  const exact = products.find((product) => tailorProductKey(product.name) === key);
  if (exact) return exact;
  const partial = products.filter((product) => {
    const haystack = tailorProductKey(product.name);
    return haystack.includes(key) || key.includes(haystack);
  });
  return partial.length === 1 ? partial[0] : undefined;
}
