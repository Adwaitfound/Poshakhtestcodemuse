export const audienceLabStorageKey = "poshakh-audience-lab-v1";
export const historicalCpa = 30607.8 / 23;
export const audienceThemes = [
    { id: "broad", name: "Broad control", query: "", reason: "Measure whether interest signals improve on broad delivery." },
    { id: "craft", name: "Handloom & textile craft", query: "Handloom", reason: "Craftsmanship hypothesis for Pichwai and Vanaspati." },
    { id: "ethnic", name: "Contemporary ethnic fashion", query: "Ethnic wear", reason: "Indian-print tops styled with modern silhouettes." },
    { id: "cotton", name: "Cotton & natural fabrics", query: "Cotton", reason: "Comfort and fabric-led buying motivation." },
    { id: "styling", name: "Women's fashion & styling", query: "Women's clothing", reason: "Versatile tops and outfit-led messaging." },
    { id: "block", name: "Block printing", query: "Block printing", reason: "Print and artisan-detail hypothesis." },
    { id: "slow", name: "Slow fashion", query: "Slow fashion", reason: "Small-batch and craftsmanship messaging; substantiate claims." },
    { id: "sustainable", name: "Sustainable fashion", query: "Sustainable fashion", reason: "Exploratory theme, not proof the products have sustainability certifications." },
    { id: "boutique", name: "Boutique shopping", query: "Boutique", reason: "Distinctive designs rather than mass-market styling." },
    { id: "design", name: "Fashion design", query: "Fashion design", reason: "Design, print and silhouette interest." },
    { id: "textiles", name: "Textile arts", query: "Textile", reason: "Textile appreciation; may include non-buyers." },
    { id: "online", name: "Online fashion shopping", query: "Online shopping", reason: "Broad shopping-intent hypothesis, not a verified buyer segment." },
    { id: "actors", name: "Actor & celebrity style affinity", query: "Deepika Padukone", reason: "Example search: Deepika Padukone, Alia Bhatt or Sonam Kapoor. Test style affinity, not an endorsement or a proven customer profile." },
    { id: "luxury", name: "Luxury goods & designer fashion", query: "Luxury goods", reason: "Premium design affinity is not proof of income, wealth or willingness to buy." },
    { id: "travel", name: "Frequent travel behaviour", query: "Frequent travelers", reason: "Search behaviours; frequent/international traveller options may be unavailable in India or this account." },
    { id: "holidays", name: "Holidays & resort styling", query: "Travel", reason: "Travel interests and holiday styling, distinct from verified travel behaviour." },
    { id: "engaged", name: "Engaged shopping behaviour", query: "Engaged Shoppers", reason: "Search behaviours. Availability is not guaranteed and engagement is not purchase intent." },
    { id: "brands", name: "Adjacent fashion brands", query: "Fabindia", reason: "Example searches: Fabindia, Anokhi or Zara. Brand affinity is not proof of past purchases or an affiliation." },
    { id: "accessories", name: "Accessories & jewellery styling", query: "Fashion accessories", reason: "Complementary styling rather than fabric-based targeting." },
    { id: "workwear", name: "Workwear & professional styling", query: "Business casual", reason: "Outfit use case. Job titles or industries are separate demographic options to verify." },
    { id: "designers", name: "Design & creative professions", query: "Fashion designer", reason: "Search work positions or industries; a profession does not establish disposable income." },
    { id: "graduates", name: "Education demographic exploration", query: "College", reason: "Available education categories only; no evidence currently links education to better ROAS." },
    { id: "events", name: "Life-stage & occasion dressing", query: "Newly engaged", reason: "Search supported life events only. Do not infer an individual's relationship or family circumstances." },
    { id: "culture", name: "Art & cultural experiences", query: "Art", reason: "Aesthetic affinity as an exploratory non-fabric signal." }
] as const;
export const targetingTypes = ["interests", "behaviors", "work_positions", "industries", "education_statuses", "life_events"] as const;
export type TargetingType = typeof targetingTypes[number];
export type Interest = {
    id: string;
    name: string;
    type?: TargetingType;
    path?: string[];
    description?: string;
};
export type AudienceCell = {
    key: string;
    themeId: string;
    name: string;
    age: {
        min: number;
        max: number;
    };
    gender: "all" | "women" | "men";
    interests: Interest[];
    hypothesis: string;
    creative?: string;
};
export type TestVariable = "audience" | "age" | "creative" | "value-rule";
export type LabPlan = {
    version: 1;
    account: string;
    products: string[];
    creatives: string[];
    themes: string[];
    interests: Record<string, Interest[]>;
    ages: {
        min: number;
        max: number;
    }[];
    gender: "all" | "women" | "men";
    daily: string;
    days: string;
    targetPurchases: string;
    breakEvenRoas: string;
    testVariable?: TestVariable;
    activeBatchKeys?: string[];
    cells?: AudienceCell[];
    reference?: {
        cpa: number;
        source: string;
        period: {
            since: string;
            until: string;
        };
        attribution: string;
    };
};
export const initialLabPlan: LabPlan = {
    version: 1, account: "1556543769812764",
    products: ["Peacock Pichwai top", "Ocean Blue / Vanaspati top", "Sage Green product - verify exact SKU and stock"],
    creatives: ["Pichwai product creative - pending review", "Vanaspati product creative - pending review", "Third product creative - pending selection"],
    themes: ["broad", "craft", "ethnic", "cotton", "styling"], interests: {},
    ages: [{ min: 25, max: 34 }, { min: 35, max: 54 }], gender: "all",
    daily: "5000", days: "7", targetPurchases: "10", breakEvenRoas: "", testVariable: "audience"
};
initialLabPlan.cells = ["broad", "craft", "ethnic", "actors", "luxury", "travel", "holidays", "engaged", "brands", "workwear"].map((id, index) => {
    const theme = audienceThemes.find(item => item.id === id)!;
    return { key: `cell-${index + 1}`, themeId: id, name: theme.name, age: { min: 25, max: 54 },
        gender: "all", interests: [], hypothesis: theme.reason, creative: initialLabPlan.creatives[0] };
});
initialLabPlan.activeBatchKeys = initialLabPlan.cells.map(cell => cell.key);
function positive(value: string, label: string, max: number, integer = false) {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number <= 0 || number > max || (integer && !Number.isInteger(number))) {
        throw new Error(`Enter a valid ${label}${integer ? " (whole number)" : ""}.`);
    }
    return number;
}
function validOptions(entries: unknown): entries is Interest[] {
    return Array.isArray(entries) && entries.length <= 5 && entries.every(item => item && typeof item === "object" &&
        typeof item.id === "string" && /^\d{1,30}$/.test(item.id) && typeof item.name === "string" && !!item.name.trim() &&
        item.name.length <= 300 && (item.type === undefined || targetingTypes.includes(item.type)) &&
        (item.path === undefined || (Array.isArray(item.path) && item.path.length <= 20 &&
            item.path.every((part: unknown) => typeof part === "string" && part.length <= 300))) &&
        (item.description === undefined || (typeof item.description === "string" && item.description.length <= 2000))) &&
        new Set(entries.map(item => `${item.type ?? "interests"}:${item.id}`)).size === entries.length;
}
export function readLabPlan(value: unknown): LabPlan {
    if (!value || typeof value !== "object")
        throw new Error("Invalid saved audience plan.");
    const p = value as Partial<LabPlan>;
    if (p.version !== 1 || !["1556543769812764", "3802939053359868"].includes(p.account ?? "") ||
        !Array.isArray(p.products) || p.products.length !== 3 || !Array.isArray(p.creatives) || p.creatives.length !== 3 ||
        [...p.products, ...p.creatives].some(item => typeof item !== "string" || !item.trim() || item.length > 300) ||
        !Array.isArray(p.themes) || p.themes.length !== 5 || new Set(p.themes).size !== 5 || !p.themes.includes("broad") ||
        p.themes.some(id => !audienceThemes.some(theme => theme.id === id)) ||
        !Array.isArray(p.ages) || p.ages.length !== 2 ||
        p.ages.some(age => !age || !Number.isInteger(age.min) || !Number.isInteger(age.max) ||
            age.min < 18 || age.max > 65 || age.min > age.max) ||
        p.ages[0]!.max >= p.ages[1]!.min || !["all", "women", "men"].includes(p.gender ?? "") ||
        !p.interests || typeof p.interests !== "object" || Array.isArray(p.interests) ||
        Object.entries(p.interests).some(([key, entries]) => !audienceThemes.some(theme => theme.id === key && key !== "broad") ||
            !validOptions(entries)) ||
        typeof p.daily !== "string" || typeof p.days !== "string" || typeof p.targetPurchases !== "string" ||
        typeof p.breakEvenRoas !== "string")
        throw new Error("Invalid audience plan. Choose three products, five themes including broad, and two non-overlapping adult age bands.");
    positive(p.daily, "daily budget", 10000000);
    positive(p.days, "test duration", 90, true);
    positive(p.targetPurchases, "purchases per cell", 1000, true);
    if (p.breakEvenRoas.trim())
        positive(p.breakEvenRoas, "break-even ROAS", 100);
    if (p.reference !== undefined && (!p.reference || !Number.isFinite(p.reference.cpa) || p.reference.cpa <= 0 ||
        p.reference.cpa > 10000000 || typeof p.reference.source !== "string" || !p.reference.source.trim() ||
        p.reference.source.length > 300 || typeof p.reference.attribution !== "string" || !p.reference.attribution.trim() ||
        p.reference.attribution.length > 300 || !p.reference.period || !validCalendarDate(p.reference.period.since) ||
        !validCalendarDate(p.reference.period.until) || p.reference.period.since > p.reference.period.until)) {
        throw new Error("Invalid existing-ad benchmark reference.");
    }
    if (p.cells !== undefined && (!Array.isArray(p.cells) || p.cells.length !== 10 ||
        new Set(p.cells.map(cell => cell?.key)).size !== 10 ||
        !p.cells.some(cell => cell?.themeId === "broad") || p.cells.some(cell => !cell ||
        typeof cell.key !== "string" || !/^[a-z0-9-]{1,80}$/.test(cell.key) ||
        !audienceThemes.some(theme => theme.id === cell.themeId) ||
        typeof cell.name !== "string" || !cell.name.trim() || cell.name.length > 150 ||
        typeof cell.hypothesis !== "string" || cell.hypothesis.length > 1000 ||
        cell.creative !== undefined && (typeof cell.creative !== "string" || !cell.creative.trim() || cell.creative.length > 300) ||
        !cell.age || !Number.isInteger(cell.age.min) || !Number.isInteger(cell.age.max) ||
        cell.age.min < 18 || cell.age.max > 65 || cell.age.min > cell.age.max ||
        !["all", "women", "men"].includes(cell.gender) || !validOptions(cell.interests) ||
        (cell.themeId === "broad" && cell.interests.length > 0))))
        throw new Error("Configure ten valid independent adult audience cells, including a broad control with no detailed targeting.");
    if (p.testVariable !== undefined && !["audience", "age", "creative", "value-rule"].includes(p.testVariable)) {
        throw new Error("Choose one supported test variable.");
    }
    const cellKeys = p.cells?.map(cell => cell.key) ??
        p.themes!.flatMap(theme => p.ages!.map(age => `${theme}-${age.min}-${age.max}`));
    if (p.activeBatchKeys !== undefined && (!Array.isArray(p.activeBatchKeys) || !p.activeBatchKeys.length ||
        p.activeBatchKeys.length > 10 || new Set(p.activeBatchKeys).size !== p.activeBatchKeys.length ||
        p.activeBatchKeys.some(key => typeof key !== "string" || !cellKeys.includes(key)))) {
        throw new Error("Select at least one valid planned audience cell for this batch.");
    }
    return p as LabPlan;
}
export function independentLabPlan(value: unknown): LabPlan {
    const plan = readLabPlan(value);
    if (plan.cells)
        return { ...plan, testVariable: plan.testVariable ?? "audience",
            activeBatchKeys: plan.activeBatchKeys ?? plan.cells.map(cell => cell.key),
            cells: plan.cells.map(cell => ({ ...cell, creative: cell.creative ?? plan.creatives[0] })) };
    const cells = buildAudienceTest(plan).cells.map(cell => ({ key: cell.key, themeId: cell.themeId,
        name: cell.name, age: cell.age, gender: plan.gender, interests: cell.interests,
        hypothesis: audienceThemes.find(theme => theme.id === cell.themeId)!.reason, creative: plan.creatives[0] }));
    return { ...plan, testVariable: plan.testVariable ?? "audience", activeBatchKeys: cells.map(cell => cell.key), cells };
}
export function buildAudienceTest(value: LabPlan) {
    const plan = readLabPlan(value), daily = Number(plan.daily), days = Number(plan.days);
    const cells = plan.cells ? plan.cells.map(cell => ({ ...cell, broad: cell.themeId === "broad" })) : plan.themes.flatMap(themeId => {
        const theme = audienceThemes.find(theme => theme.id === themeId)!;
        return plan.ages.map(age => ({ key: `${themeId}-${age.min}-${age.max}`, themeId,
            name: `${theme.name} | ${age.min}-${age.max === 65 ? "65+" : age.max}`,
            age, interests: plan.interests[themeId] ?? [], broad: themeId === "broad", gender: plan.gender, hypothesis: theme.reason,
            creative: plan.creatives[0] }));
    });
    const activeKeys = new Set(plan.activeBatchKeys ?? cells.map(cell => cell.key));
    const activeCells = cells.filter(cell => activeKeys.has(cell.key));
    const perCellDaily = Math.floor(daily * 100 / activeCells.length) / 100;
    const referenceCpa = plan.reference?.cpa ?? historicalCpa;
    if (perCellDaily < 0.01)
        throw new Error("Budget must allocate at least INR 0.01 per ad set per day.");
    return { cells, activeCells, daily, days, perCellDaily, allocatedDaily: perCellDaily * activeCells.length,
        nominalTotal: perCellDaily * activeCells.length * days,
        plannedDailyIfSimultaneous: perCellDaily * cells.length,
        modeledPurchasesPerCell: perCellDaily * days / referenceCpa,
        modeledDaysToTarget: Number(plan.targetPurchases) * referenceCpa / perCellDaily,
        requiredDaily: Math.ceil(activeCells.length * Number(plan.targetPurchases) * referenceCpa / days),
        screeningDaily: Math.ceil(activeCells.length * 5 * referenceCpa / days),
        unresolved: activeCells.filter(cell => !cell.broad && !cell.interests.length).length };
}
export type CellResult = {
    key: string;
    id: string;
    name: string;
    spend: number | null;
    purchases: number | null;
    value: number | null;
    dailyBudget: number | null;
    targeting: string;
    attribution: string;
    optimization: string;
    campaign: string;
};
export function rankAudienceResults(rows: CellResult[], minimum: number, breakEven: number | null) {
    if (!Number.isInteger(minimum) || minimum < 1 || (breakEven !== null && (!Number.isFinite(breakEven) || breakEven <= 0))) {
        throw new Error("Invalid evidence threshold or break-even ROAS.");
    }
    return rows.map(row => {
        if ([row.spend, row.purchases, row.value].some(value => value !== null &&
            (!Number.isFinite(value) || value < 0)))
            throw new Error("Invalid test result metrics.");
        const complete = row.spend !== null && row.purchases !== null && row.value !== null;
        const roas = row.spend !== null && row.value !== null && row.spend > 0 ? row.value / row.spend : null;
        const cpa = row.spend !== null && row.purchases !== null && row.purchases > 0 ? row.spend / row.purchases : null;
        return { ...row, roas, cpa,
            evidence: !complete ? "Incomplete or unavailable metrics" : row.purchases === null ? "Incomplete or unavailable metrics" : row.purchases < minimum ? "Insufficient purchases" :
                breakEven === null ? "Volume threshold met; profitability unknown" :
                    roas !== null && roas >= breakEven ? "Promising; validate before scaling" : "Below entered break-even ROAS" };
    }).sort((a, b) => Number(b.purchases !== null && b.purchases >= minimum) -
        Number(a.purchases !== null && a.purchases >= minimum) || (b.roas ?? -1) - (a.roas ?? -1) ||
        (b.purchases ?? -1) - (a.purchases ?? -1));
}
export function validateTestDesign(cells: AudienceCell[], variable: TestVariable) {
    if (variable === "value-rule") {
        return { ready: false, message: "Value-rule testing is unsupported here. No value rules will be created or submitted." };
    }
    if (cells.length < 2)
        return { ready: false, message: "Select at least two cells for a comparison." };
    const options = (cell: AudienceCell) => JSON.stringify(cell.interests.map(item => `${item.type ?? "interests"}:${item.id}`).sort());
    if (variable === "audience") {
        const control = cells.find(cell => cell.themeId === "broad");
        if (!control || !cells.some(cell => cell !== control && cell.themeId !== "broad")) {
            return { ready: false, message: "An audience comparison needs a broad control and at least one targeted cell in the current batch." };
        }
        if (cells.some(cell => cell.age.min !== control.age.min || cell.age.max !== control.age.max ||
            cell.gender !== control.gender || (cell.creative ?? "") !== (control.creative ?? ""))) {
            return { ready: false, message: "To isolate audience, keep age, gender and creative the same across the current batch." };
        }
    }
    else if (variable === "age") {
        if (cells.some(cell => cell.themeId !== cells[0]!.themeId || options(cell) !== options(cells[0]!) ||
            cell.gender !== cells[0]!.gender || (cell.creative ?? "") !== (cells[0]!.creative ?? "")) ||
            new Set(cells.map(cell => `${cell.age.min}-${cell.age.max}`)).size < 2) {
            return { ready: false, message: "To isolate age, use the same audience signals, gender and creative in at least two different age bands." };
        }
    }
    else if (cells.some(cell => cell.themeId !== cells[0]!.themeId || options(cell) !== options(cells[0]!) ||
        cell.gender !== cells[0]!.gender || cell.age.min !== cells[0]!.age.min || cell.age.max !== cells[0]!.age.max) ||
        new Set(cells.map(cell => cell.creative ?? "")).size < 2) {
        return { ready: false, message: "To isolate creative, keep audience, age and gender the same and assign at least two different creative notes." };
    }
    return { ready: true, message: `The current batch is configured to compare ${variable}; this is a design check, not proof of causal lift.` };
}
import { validCalendarDate } from "./dates";
