import type { GrowthOpportunity } from "./growth-opportunities";
export type AdConcept = {
    title: string;
    aim: string;
    evidence: string;
    audience: string;
    creative: string;
    copy: string;
    destination: string;
    blockers: string[];
};
export function buildAdConcept(opportunity: GrowthOpportunity): AdConcept {
    const source = opportunity.creativeId
        ? "Inspect the source creative as a possible reference. Reuse, editing rights, placement compatibility and performance for a new ad are not verified."
        : "Meta did not return a source creative; choose and review suitable image or video assets.";
    if (opportunity.kind === "cart-review")
        return {
            title: "Test a cart-reminder ad",
            aim: "Explore a retargeting test, not an automatic launch.",
            evidence: `Source ad reported ${opportunity.carts ?? "unavailable"} add-to-cart events and ${opportunity.purchases} purchases; these are not necessarily from the same people or products.`,
            audience: "A website add-to-cart audience with an appropriate lookback and purchaser exclusions; size, eligibility and overlap have not been checked.",
            creative: source,
            copy: "Explore the Poshakh collection and find your favourites.",
            destination: "A reviewed, available product or collection page. The source ad does not establish which products generated the carts.",
            blockers: ["Verify event tracking and product evidence", "Verify audience eligibility, size, lookback and exclusions",
                "Choose and review creative and destination", "Choose an account, budget, schedule and placements",
                "Implement and verify campaign creation and activation"]
        };
    return {
        title: "Test a new creative variation",
        aim: "Explore a controlled creative test, not an automatic budget increase.",
        evidence: `Source ad reported ${opportunity.purchases} purchases and ${opportunity.roas.toFixed(2)}× ROAS. Its creative, audience and placement effects cannot be separated.`,
        audience: "A comparable audience for a controlled test; existing targeting and overlap have not been verified.",
        creative: source,
        copy: "Explore fabrics and styles from Poshakh.",
        destination: "A reviewed, available product or collection page that matches the creative.",
        blockers: ["Verify tracking, product margins and recent performance", "Review the source targeting and existing budget",
            "Choose and review creative, copy and destination", "Choose an account, budget, schedule and placements",
            "Implement and verify campaign creation and activation"]
    };
}
