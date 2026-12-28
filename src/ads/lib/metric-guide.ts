export const metricGuide = {
    spend: { label: "Ad spend", definition: "Amount Meta reports spent on ads during the selected reporting dates." },
    purchases: { label: "Website purchases (Meta)", definition: "Website Purchase events attributed by Meta, not all store orders or verified new customers. Zero may reflect missing tracking." },
    value: { label: "Purchase value (Meta)", definition: "Value of website purchases attributed by Meta. Not Shopify sales, net revenue or profit." },
    roas: { label: "Return on ad spend (ROAS)", definition: "Meta purchase value divided by ad spend. 2x means ₹2 of attributed purchase value per ₹1 spent, not ₹2 of profit. Unavailable when spend is zero." },
    cpa: { label: "Cost per purchase", definition: "Ad spend divided by Meta-attributed website purchases. Unavailable when no purchases were reported; not a verified cost per new customer." }
} as const;
