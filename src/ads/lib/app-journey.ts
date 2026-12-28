export const mainJourney = [
    { href: "/ads", label: "Home", hint: "Check results and connections" },
    { href: "/ads/campaign-review", label: "Review ads", hint: "Understand existing performance" },
    { href: "/ads/test-scale", label: "Test & Scale", hint: "Plan your next test or growth review" },
    { href: "/ads/create", label: "Campaign setup", hint: "Review before any live change" }
];
export const extraTools = [
    { href: "/ads/insights", label: "Creative insights", steps: ["Choose account and dates", "Compare creative evidence and alerts", "Review limits before any test"] },
    { href: "/ads/explorer", label: "Browse campaigns & creatives", steps: ["Choose account and dates", "Open a campaign", "Preview or save a creative reference"] },
    { href: "/ads/compare", label: "Compare two campaigns", steps: ["Choose two campaigns", "Apply the comparison", "Review results and creative details"] },
    { href: "/ads/audience", label: "Audience insights", steps: ["Choose account and dates", "Review age and location patterns", "Inspect the source data"] },
    { href: "/ads/audience-lab", label: "Audience testing plan", steps: ["Choose three products", "Verify audience options", "Review budget, then results"] },
    { href: "/ads/order-matches", label: "Check Shopify order matches", steps: ["Choose account and dates", "Review matched and unmatched orders", "Check attribution limitations"] },
    { href: "/ads/scenarios", label: "Explore budget scenarios", steps: ["Choose historical evidence", "Enter your assumptions", "Review the illustration, not a forecast"] },
    { href: "/ads/campaign-budget", label: "Review a budget change", steps: ["Open a campaign from Review ads", "Review the exact proposed budget", "Confirm separately only if enabled"] },
    { href: "/ads/campaign-pause", label: "Review a campaign pause", steps: ["Open a campaign from Review ads", "Check the exact campaign", "Confirm separately only if enabled"] }
];
export function journeySection(pathname: string) {
    if (pathname === "/ads")
        return "/ads";
    if (pathname === "/ads/audience-lab")
        return "/ads/test-scale";
    if (pathname === "/ads/campaign-budget" || pathname === "/ads/campaign-pause")
        return "/ads/campaign-review";
    return mainJourney.find(item => item.href !== "/ads" && pathname.startsWith(`${item.href}/`))?.href ?? pathname;
}
