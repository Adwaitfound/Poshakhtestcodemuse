import { randomUUID } from "node:crypto";
import { validatePauseTarget } from "./campaign-pause";
import { checkCompleteAssets,validateCompleteCampaign,type CompleteCampaign } from "./complete-campaign";
import { fetchCreativeReview,type CreativeReview } from "./creative-review";
import { accountResponseJson } from "./meta";
import { record,text } from "./reporting";
function supportedTextVariants(assetFeed: string | null): boolean {
    if (assetFeed === null)
        return true;
    const feed = record(JSON.parse(assetFeed));
    const allowed = ["optimization_type", "bodies", "titles", "descriptions", "promotional_metadata"];
    if (Object.keys(feed).some(key => !allowed.includes(key)))
        return false;
    if (feed.optimization_type !== undefined && typeof feed.optimization_type !== "string")
        return false;
    for (const key of ["bodies", "titles", "descriptions"]) {
        if (feed[key] === undefined)
            continue;
        if (!Array.isArray(feed[key]) || !feed[key].every(item => item !== null && typeof item === "object" &&
            !Array.isArray(item) && Object.keys(item).length === 1 && typeof item.text === "string"))
            return false;
    }
    if (feed.promotional_metadata !== undefined) {
        const metadata = record(feed.promotional_metadata);
        if (Object.keys(metadata).some(key => !["allowed_coupon_code_sources", "is_auto_update_allowed", "product_catalog_id"].includes(key)))
            return false;
        if (metadata.allowed_coupon_code_sources !== undefined && (!Array.isArray(metadata.allowed_coupon_code_sources) ||
            !metadata.allowed_coupon_code_sources.every(value => typeof value === "string")))
            return false;
        if (metadata.is_auto_update_allowed !== undefined && typeof metadata.is_auto_update_allowed !== "boolean")
            return false;
        if (metadata.product_catalog_id !== undefined && (typeof metadata.product_catalog_id !== "string" ||
            !/^[1-9]\d*$/.test(metadata.product_catalog_id)))
            return false;
    }
    return true;
}
export function creativeDestination(creative: CreativeReview): string {
    const story = record(JSON.parse(creative.story));
    const linkData = story.link_data == null ? null : record(story.link_data);
    const videoData = story.video_data == null ? null : record(story.video_data);
    const cta = videoData?.call_to_action == null ? null : record(videoData.call_to_action);
    const ctaValue = cta?.value == null ? null : record(cta.value);
    const link = linkData?.link ?? ctaValue?.link;
    if (typeof link !== "string" || (linkData !== null && videoData !== null) ||
        linkData?.child_attachments !== undefined || !supportedTextVariants(creative.assetFeed)) {
        throw new Error("The source creative has no supported base destination or has unsupported asset variants. Review its destinations manually before preparing a draft.");
    }
    const destination = new URL(link);
    if (destination.protocol !== "https:" || destination.username || destination.password || destination.port ||
        !["poshakhfabrics.com", "www.poshakhfabrics.com", "row.poshakhfabrics.com"].includes(destination.hostname) ||
        [...destination.searchParams.keys()].some(key => /token|secret|password/i.test(key))) {
        throw new Error("The source creative does not have a supported Poshakh storefront destination.");
    }
    return destination.toString();
}
export function creativeConversionDomain(creative: CreativeReview): string {
    return new URL(creativeDestination(creative)).hostname;
}
export async function sourceCampaignDraft(config: {
    token: string;
    version: string;
}, account: string, adId: string, fetcher: typeof fetch = fetch, now = new Date()): Promise<CompleteCampaign> {
    validatePauseTarget(account, adId);
    const response = await fetcher(`https://graph.facebook.com/${config.version}/${adId}?fields=id,account_id,name,creative{id},adset{promoted_object,campaign{objective}}`, {
        headers: { Authorization: `Bearer ${config.token}` }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    const ad = record(await accountResponseJson(response, account, "source ad"));
    if (text(ad.id) !== adId || text(ad.account_id) !== account)
        throw new Error("Meta did not confirm the source ad belongs to the selected account.");
    const adset = record(ad.adset);
    if (!["OUTCOME_SALES", "CONVERSIONS"].includes(text(record(adset.campaign).objective)))
        throw new Error("The source ad is not in a supported sales campaign.");
    const promoted = record(adset.promoted_object), pixelId = text(promoted.pixel_id);
    if (promoted.custom_event_type !== "PURCHASE")
        throw new Error("The source ad set is not configured for website Purchase optimisation.");
    const creativeId = text(record(ad.creative).id);
    const creative = await fetchCreativeReview(config, account, creativeId, fetcher);
    const conversionDomain = creativeConversionDomain(creative);
    const india = new Date(now.getTime() + 19800000);
    const start = new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate() + 1, 10));
    const end = new Date(start.getTime() + 7 * 86400000);
    const name = text(ad.name).slice(0, 130);
    const plan = validateCompleteCampaign({
        requestId: randomUUID(), account, campaign: `Poshakh - ${name} - sales test`, adset: "India - broad adults - 7 day test",
        ad: `${name} - existing creative test`, budget: "5000", start: `${start.toISOString().slice(0, 16)}:00+05:30`,
        end: `${end.toISOString().slice(0, 16)}:00+05:30`, pixelId, creativeId, conversionDomain,
        audience: "manual", country: "IN", minAge: 18, maxAge: 65, gender: "all"
    }, now.getTime());
    await checkCompleteAssets(config, plan, fetcher);
    return plan;
}
