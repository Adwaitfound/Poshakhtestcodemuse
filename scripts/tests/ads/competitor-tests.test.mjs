import { test } from "node:test";
import assert from "node:assert/strict";
import { adLibraryUrl, appendCompetitorTest, canSaveCompetitorDraft, competitorBriefLimit, competitorTestBrief, competitorTestsStorageKey, loadCompetitorTests, localObservationToday, parseCompetitorTests, readCompetitorTest, readCompetitorTests, readOwnTestEvidence, removeCompetitorTest, saveCompetitorTests, updateOwnTestEvidence } from "../../../src/ads/lib/competitor-tests.ts";
const entry = (id = "entry-1") => ({
    id, savedAt: "2026-11-15T12:00:00.000Z", account: "1556543769812764",
    sourceUrl: "https://www.facebook.com/ads/library/?id=123", brand: "Example brand",
    observedHook: "Mentions everyday comfort", observedOffer: "Free delivery",
    observedFormat: "Short video", hypothesis: "A comfort angle may improve response",
    originalBrief: "Film our own garment movement in daylight", variable: "hook",
    targetCpa: 500, targetRoas: 2, minPurchases: 10
});
function memoryStorage(initial = null) {
    let raw = initial;
    return {
        getItem(key) { assert.equal(key, competitorTestsStorageKey); return raw; },
        setItem(key, value) { assert.equal(key, competitorTestsStorageKey); raw = value; }
    };
}
test("accepts only public Facebook Ad Library HTTPS links without credentials or spoofed hosts", () => {
    assert.equal(adLibraryUrl("facebook.com/ads/library/?id=1"), "https://facebook.com/ads/library/?id=1");
    assert.equal(adLibraryUrl("https://www.facebook.com/ads/library/"), "https://www.facebook.com/ads/library/");
    for (const bad of ["http://facebook.com/ads/library/", "https://evilfacebook.com/ads/library/",
        "https://facebook.com.evil.test/ads/library/", "https://facebook.com@evil.test/ads/library/",
        "https://user:pass@facebook.com/ads/library/", "https://@facebook.com/ads/library/",
        "https://facebook.com:443/ads/library/", "https://facebook.com/ads/library-other/",
        "https://facebook.com/ads/library/../../profile", "https://facebook.com\\@evil.test/ads/library/",
        "https://facebook.com/ads/library/ with space", "", 123]) {
        assert.throws(() => adLibraryUrl(bad), String(bad));
    }
});
test("strictly validates fields, account, date, single variable and our numeric criteria", () => {
    assert.equal(readCompetitorTest(entry()).brand, "Example brand");
    assert.equal(readCompetitorTest({ ...entry(), account: "3802939053359868" }).account, "3802939053359868");
    for (const patch of [
        { account: "999" }, { account: 1556543769812764 }, { id: "" }, { savedAt: "2026-02-30T00:00:00.000Z" },
        { brand: "  " }, { observedHook: null }, { observedOffer: "" }, { observedFormat: "x".repeat(501) },
        { hypothesis: "" }, { originalBrief: "" }, { variable: "audience" }, { variable: ["hook", "offer"] },
        { targetCpa: "500" }, { targetCpa: Infinity }, { targetRoas: 0 }, { minPurchases: 1.5 },
        { minPurchases: -1 }, { extra: "unexpected" }
    ])
        assert.throws(() => readCompetitorTest({ ...entry(), ...patch }));
    const { brand: _brand, ...missing } = entry();
    assert.throws(() => readCompetitorTest(missing));
    assert.throws(() => readCompetitorTest(null));
});
test("enforces 30 entries, rejects duplicate IDs and removes only existing entries", () => {
    const entries = Array.from({ length: 30 }, (_, index) => entry(`entry-${index}`));
    assert.equal(readCompetitorTests(entries).length, 30);
    assert.throws(() => appendCompetitorTest(entries, entry("another")), /full/);
    assert.throws(() => appendCompetitorTest([entry()], entry()), /Duplicate/);
    assert.throws(() => readCompetitorTests([entry(), entry()]), /Duplicate/);
    assert.throws(() => readCompetitorTests([...entries, entry("another")]), /oversized/);
    assert.deepEqual(removeCompetitorTest([entry(), entry("other")], "entry-1").map(row => row.id), ["other"]);
    assert.throws(() => removeCompetitorTest([entry()], "missing"), /not found/);
});
test("reloads explicit saves, detects stale copies and never overwrites invalid data", () => {
    const storage = memoryStorage();
    const firstTab = loadCompetitorTests(storage);
    const secondTab = loadCompetitorTests(storage);
    assert.deepEqual(firstTab.entries, []);
    const raw = saveCompetitorTests(storage, firstTab.raw, appendCompetitorTest(firstTab.entries, entry()));
    assert.equal(loadCompetitorTests(storage).entries[0]?.id, "entry-1");
    assert.throws(() => saveCompetitorTests(storage, secondTab.raw, [entry("other")]), /another tab/);
    assert.equal(storage.getItem(competitorTestsStorageKey), raw);
    const reloaded = loadCompetitorTests(storage);
    saveCompetitorTests(storage, reloaded.raw, appendCompetitorTest(reloaded.entries, entry("other")));
    assert.equal(loadCompetitorTests(storage).entries.length, 2);
    for (const bad of ["not json", "null", JSON.stringify([entry(), entry()])]) {
        const broken = memoryStorage(bad);
        assert.throws(() => loadCompetitorTests(broken));
        assert.throws(() => saveCompetitorTests(broken, bad, []));
        assert.equal(broken.getItem(competitorTestsStorageKey), bad);
    }
    assert.throws(() => parseCompetitorTests("{}"));
    const unavailable = { getItem() { throw new Error("storage denied"); }, setItem() { throw new Error("storage denied"); } };
    assert.throws(() => loadCompetitorTests(unavailable), /storage denied/);
    assert.throws(() => saveCompetitorTests(unavailable, null, []), /storage denied/);
    const full = { getItem() { return null; }, setItem() { throw new Error("quota exceeded"); } };
    assert.throws(() => saveCompetitorTests(full, null, [entry()]), /quota exceeded/);
});
test("brief transfers original ideas and our success criteria, not competitor observations", () => {
    const brief = competitorTestBrief(entry());
    assert.match(brief, /Film our own garment movement/);
    assert.match(brief, /Test only: hook/);
    assert.match(brief, /CPA ≤ 500; ROAS ≥ 2; purchases ≥ 10/);
    assert.match(brief, /Hypothesis: A comfort angle may improve response/);
    assert.doesNotMatch(brief, /Example brand|Free delivery|facebook\.com|Short video/);
    assert.throws(() => competitorTestBrief({ ...entry(), variable: "anything" }));
});
test("brief fits the plan limit exactly or fails without truncating hypothesis or creative", () => {
    const baseline = entry();
    const extra = "x".repeat(competitorBriefLimit - competitorTestBrief(baseline).length);
    const exact = { ...baseline, hypothesis: baseline.hypothesis + extra };
    const brief = competitorTestBrief(exact);
    assert.equal(brief.length, 300);
    assert.ok(brief.includes(exact.hypothesis));
    assert.ok(brief.includes(exact.originalBrief));
    assert.throws(() => competitorTestBrief({ ...exact, hypothesis: exact.hypothesis + "x" }), /300-character.*Nothing was truncated/);
    assert.throws(() => competitorTestBrief({ ...baseline, originalBrief: "x".repeat(1000) }), /Nothing was truncated/);
});
test("own results, decision and run reference persist separately and are account-scoped", () => {
    const original = entry();
    const legacy = readCompetitorTest(original);
    assert.deepEqual(legacy.ownEvidence, { result: "", decision: "", runReference: "" });
    const evidence = { result: "Our CPA 450, ROAS 2.4, 12 purchases", decision: "Continue testing", runReference: "run-123" };
    const updated = updateOwnTestEvidence([original], original.id, original.account, evidence);
    const storage = memoryStorage(JSON.stringify([original]));
    const before = loadCompetitorTests(storage);
    saveCompetitorTests(storage, before.raw, updated);
    const loaded = loadCompetitorTests(storage).entries[0];
    assert.deepEqual(loaded.ownEvidence, evidence);
    assert.equal(loaded.observedHook, original.observedHook);
    assert.equal(loaded.savedAt, original.savedAt);
    assert.doesNotMatch(competitorTestBrief(loaded), /run-123|Continue testing|Our CPA 450/);
    assert.throws(() => updateOwnTestEvidence(updated, original.id, "3802939053359868", evidence), /account/);
    assert.throws(() => updateOwnTestEvidence(updated, "missing", original.account, evidence), /not found/);
    const stale = before.raw;
    assert.throws(() => saveCompetitorTests(storage, stale, updated), /another tab/);
});
test("strict own-evidence validation rejects unknown or partial fields and bad types", () => {
    const valid = { result: "", decision: "", runReference: "" };
    for (const bad of [null, [], {}, { ...valid, extra: true }, { ...valid, result: null },
        { ...valid, decision: "x".repeat(1001) }, { ...valid, runReference: 42 }, { ...valid, runReference: "x".repeat(501) }]) {
        assert.throws(() => readOwnTestEvidence(bad));
        assert.throws(() => readCompetitorTest({ ...entry(), ownEvidence: bad }));
    }
    assert.deepEqual(readOwnTestEvidence({ result: " result ", decision: "", runReference: "" }), { result: "result", decision: "", runReference: "" });
});
test("draft remains tied to its approved original account after prop changes", () => {
    assert.equal(canSaveCompetitorDraft("1556543769812764", "1556543769812764"), true);
    assert.equal(canSaveCompetitorDraft("1556543769812764", "3802939053359868"), false);
    assert.equal(canSaveCompetitorDraft("", "1556543769812764"), false);
    assert.equal(canSaveCompetitorDraft("999", "999"), false);
    assert.equal(canSaveCompetitorDraft("3802939053359868", "3802939053359868"), true);
});
test("records original-worded CTA and valid local observation dates", () => {
    const today = localObservationToday();
    const record = readCompetitorTest({ ...entry(), observedCta: "  Encourages browsing the collection  ", observationDate: today });
    assert.equal(record.observedCta, "Encourages browsing the collection");
    assert.equal(record.observationDate, today);
    assert.equal(readCompetitorTest({ ...entry(), observedCta: "x".repeat(500), observationDate: "2020-02-29" }).observedCta.length, 500);
    for (const bad of [null, 123, "x".repeat(501)]) {
        assert.throws(() => readCompetitorTest({ ...entry(), observedCta: bad }), /CTA/);
    }
    for (const bad of [null, 123, "2023-02-29", "2020-02-30", "0000-01-01", "2020-1-01", "9999-12-31"]) {
        assert.throws(() => readCompetitorTest({ ...entry(), observationDate: bad }), /Observation date/);
    }
});
test("legacy entries retain missing observations across reload and evidence updates", () => {
    const storage = memoryStorage(JSON.stringify([entry()]));
    const loaded = loadCompetitorTests(storage);
    assert.equal(loaded.entries[0]?.observedCta, "");
    assert.equal(loaded.entries[0]?.observationDate, "");
    const updated = updateOwnTestEvidence(loaded.entries, "entry-1", entry().account, { result: "Our result", decision: "", runReference: "" });
    saveCompetitorTests(storage, loaded.raw, updated);
    const again = loadCompetitorTests(storage).entries[0];
    assert.equal(again.observedCta, "");
    assert.equal(again.observationDate, "");
    assert.equal(again.ownEvidence.result, "Our result");
    assert.equal(readCompetitorTest({ ...entry(), observationDate: "2020-01-01" }).observedCta, "");
    assert.equal(readCompetitorTest({ ...entry(), observedCta: "A prompt to browse" }).observationDate, "");
});
