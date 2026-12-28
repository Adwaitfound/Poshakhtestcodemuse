import { adsEnvironment } from "@/ads/environment";
import "server-only";
export function authConfig() {
    const url = adsEnvironment().SUPABASE_URL?.trim();
    const key = adsEnvironment().SUPABASE_PUBLISHABLE_KEY?.trim();
    const operator = adsEnvironment().ADS_OPERATOR_EMAIL?.trim().toLowerCase();
    if (!url || !key || !operator)
        return null;
    const parsed = new URL(url);
    if (parsed.protocol !== "https:")
        throw new Error("Supabase must use HTTPS.");
    return { url, key, operator };
}
