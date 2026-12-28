const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Exact and phrase matches first, then names containing every typed word in any
// order, so "green dual" finds "Green Dual Block Print Midi Dress" at the top.
export function rankStyleMatches<T extends { name: string }>(products: T[], search: string): T[] {
  const query = normalize(search);
  if (!query) return products;
  const words = query.split(" ");
  return products
    .map((product, index) => {
      const name = normalize(product.name);
      const score = name === query ? 0
        : name.startsWith(query) ? 1
          : ` ${name}`.includes(` ${query}`) ? 2
            : name.includes(query) ? 3
              : words.every((word) => name.includes(word)) ? 4
                : -1;
      return { product, index, score };
    })
    .filter((item) => item.score >= 0)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((item) => item.product);
}

export function uniqueStyleChoices<T>(matches: T[], valueOf: (match: T) => string): [string, T][] {
  const choices = new Map<string, T>();
  for (const match of matches) {
    const value = valueOf(match);
    if (!choices.has(value)) choices.set(value, match);
  }
  return Array.from(choices);
}
