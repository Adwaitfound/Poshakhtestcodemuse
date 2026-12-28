import { readLabPlan,type AudienceCell,type LabPlan,type TargetingType } from "./audience-lab";
export const productCategories = ["tops", "kurtis", "sarees"] as const;
export type ProductCategory = typeof productCategories[number];
export type ProductAudienceInput = {
    name: string;
    category: ProductCategory;
    features: string;
};
export type AudienceBrief = {
    cell: AudienceCell;
    productReasons: string[];
    searches: {
        query: string;
        type: TargetingType;
    }[];
    creative: string;
    priority: "Control" | "Product-fit hypothesis" | "Exploratory";
};
export function inferProductCategory(name: string): ProductCategory | null {
    if (/\b(saree|sari|sarees|saris)\b/i.test(name))
        return "sarees";
    if (/\b(kurti|kurta|kurtis|kurtas)\b/i.test(name))
        return "kurtis";
    if (/\b(top|tops|tunic|crop)\b/i.test(name))
        return "tops";
    return null;
}
export function recommendProductAudiences(products: ProductAudienceInput[]): AudienceBrief[] {
    if (products.length !== 3 || products.some(product => !product || typeof product.name !== "string" ||
        !product.name.trim() || product.name.length > 300 || !productCategories.includes(product.category) ||
        typeof product.features !== "string" || product.features.length > 500) ||
        new Set(products.map(product => product.name.trim().toLowerCase())).size !== 3) {
        throw new Error("Confirm three product names, supported garment categories and factual feature notes.");
    }
    const has = (category: ProductCategory) => products.some(product => product.category === category);
    const print = products.some(product => /pichwai|vanaspati|block|print|kalamkari/i.test(`${product.name} ${product.features}`));
    const cotton = products.some(product => /cotton/i.test(`${product.name} ${product.features}`));
    const traditional = has("sarees") || has("kurtis");
    const searches = (queries: string[], type: TargetingType = "interests") => queries.map(query => ({ query, type }));
    const profiles = [
        { theme: "broad", name: "Broad product-offer benchmark", queries: [],
            creative: "Show all three products, fit and actual price; keep this lineup identical in every cell.", priority: "Control" as const },
        { theme: print ? "block" : "design", name: print ? "Print & artisan-design appreciation" : "Silhouette & fashion design",
            queries: searches(print ? ["Block printing", "Indian art", "Textile design"] : ["Fashion design", "Clothing"]),
            creative: print ? "Close-up print details followed by a full outfit; only claim hand printing if confirmed." : "Show silhouette, fit and two styling combinations.", priority: "Product-fit hypothesis" as const },
        { theme: "brands", name: traditional ? "Adjacent Indian ethnic brands" : "Indian contemporary craft brands",
            queries: searches(["Fabindia", "Anokhi", traditional ? "Biba" : "Nicobar"]),
            creative: "Explain what is distinctive about your own garment; do not imply affiliation or compare unsupported quality claims.", priority: "Product-fit hypothesis" as const },
        { theme: "cotton", name: cotton ? "Cotton comfort & everyday dressing" : "Everyday outfit versatility",
            queries: searches(cotton ? ["Cotton", "Casual wear", "Women's clothing"] : ["Casual wear", "Women's clothing"]),
            creative: cotton ? "Demonstrate drape and everyday styling. Use breathable/pure-cotton claims only where the product confirms them." : "Show the same garment for everyday and dressed-up use.", priority: "Product-fit hypothesis" as const },
        { theme: traditional ? "ethnic" : "styling", name: traditional ? "Contemporary ethnic dressing" : "Indo-western styling",
            queries: searches(traditional ? ["Ethnic wear", "Indian fashion", "Saree"] : ["Women's clothing", "Fashion accessories", "Street fashion"]),
            creative: traditional ? "Style the garments for an everyday cultural or social occasion, not only festivals." : "Show tops with jeans and a skirt; show how the third garment completes the offer.", priority: "Product-fit hypothesis" as const },
        { theme: "actors", name: traditional ? "Celebrity ethnic-style affinity" : "Celebrity contemporary-style affinity",
            queries: searches(traditional ? ["Vidya Balan", "Sonam Kapoor", "Indian cinema"] : ["Alia Bhatt", "Deepika Padukone", "Sonam Kapoor"]),
            creative: "Use your own original styling footage. No celebrity images, endorsement claims or assumptions about followers.", priority: "Exploratory" as const },
        { theme: "holidays", name: traditional ? "Travel & destination occasion dressing" : "Holiday & weekend outfit shoppers",
            queries: searches(["Travel", "Vacation", traditional ? "Fashion accessories" : "Beach"]),
            creative: traditional ? "Demonstrate packing and styling for social occasions away from home." : "Show a weekend outfit and packing versatility; avoid unsupported wrinkle-free claims.", priority: "Exploratory" as const },
        { theme: "travel", name: "Frequent-travel behaviour challenger",
            queries: searches(["Frequent travelers", "Frequent international travelers"], "behaviors"),
            creative: "Use the identical garment creative; test whether available travel behaviour signals help, not whether travellers are wealthy.", priority: "Exploratory" as const },
        { theme: "luxury", name: traditional ? "Premium ethnic-design affinity" : "Premium design & accessory affinity",
            queries: searches(traditional ? ["Luxury goods", "Designer clothing", "Sabyasachi Mukherjee"] : ["Luxury goods", "Designer clothing", "Fashion accessories"]),
            creative: "Show actual detailing, fit and price. Luxury affinity does not prove income or willingness to pay your price.", priority: "Exploratory" as const },
        { theme: "workwear", name: traditional ? "Ethnic officewear use case" : "Smart-casual workwear use case",
            queries: searches(["Business casual", "Workwear", "Women's clothing"]),
            creative: traditional ? "Show a daytime office-ready outfit using the garments." : "Show practical smart-casual styling; don't claim all garments satisfy office dress codes.", priority: "Exploratory" as const }
    ];
    return profiles.map((profile, index) => {
        const productReasons = products.map(product => {
            const use = product.category === "tops" ? "tops can be tested for casual, indo-western and weekend styling" :
                product.category === "sarees" ? "sarees support drape, ethnic-style and occasion hypotheses" :
                    "kurtis support everyday ethnic and officewear hypotheses";
            return `${product.name}: ${use}. In the "${profile.name}" cell, test this buying angle: ${profile.creative} Supplied features: ${product.features.trim() || "none confirmed"}.`;
        });
        const hypothesis = `${profile.name} is a rule-based test idea for ${products.map(product => product.name).join(", ")}; not a historically proven audience.`;
        return { cell: { key: `cell-${index + 1}`, themeId: profile.theme, name: profile.name,
                age: { min: 25, max: 54 }, gender: "all", interests: [], hypothesis: hypothesis.slice(0, 1000) },
            productReasons, searches: profile.queries, creative: profile.creative, priority: profile.priority };
    });
}
export function applyProductAudiences(plan: LabPlan, products: ProductAudienceInput[]): LabPlan {
    return readLabPlan({ ...plan, products: products.map(product => product.name.trim()),
        cells: recommendProductAudiences(products).map(brief => brief.cell) });
}
