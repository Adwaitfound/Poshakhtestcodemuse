import "server-only";
const variables = [
    "META_ACCESS_TOKEN", "META_API_VERSION", "META_ACCOUNT_IDS", "META_CREATION_ACCESS_TOKEN",
    "ADS_CREATION_ENABLED", "ADS_COMPLETE_CREATION_ENABLED", "ADS_AUDIENCE_TEST_CREATION_ENABLED",
    "ADS_ACTIVATION_ENABLED", "ADS_CREATION_USE_REPORTING_TOKEN",
    "ADS_CAMPAIGN_PAUSE_ENABLED", "ADS_CAMPAIGN_BUDGET_ENABLED",
    "SHOPIFY_STORE_DOMAIN", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET",
    "SHOPIFY_ADMIN_ACCESS_TOKEN", "SHOPIFY_API_VERSION",
] as const;
export function adsEnvironment(): Record<string, string | undefined> {
    return Object.fromEntries([
        ...variables.map(key => [key, process.env[`POSHAKH_ADS_${key}`]]),
        ["NODE_ENV", process.env.NODE_ENV],
        ["VERCEL", process.env.VERCEL],
        ["AWS_LAMBDA_FUNCTION_NAME", process.env.AWS_LAMBDA_FUNCTION_NAME],
    ]);
}
