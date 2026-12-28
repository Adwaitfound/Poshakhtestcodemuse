import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { withoutPrivateFinancials } from "./operations-data";

let _supabase: SupabaseClient | null = null;
let operationsDataAccess = false;

export function setOperationsDataAccess(enabled: boolean): void {
  operationsDataAccess = enabled;
}

async function appDataFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!operationsDataAccess || !url.pathname.startsWith("/rest/v1/")) return fetch(input, init);
  const body = typeof init?.body === "string" ? JSON.stringify(withoutPrivateFinancials(JSON.parse(init.body))) : init?.body;
  return fetch(`/api/operations/data?${new URLSearchParams({ path: url.pathname.slice("/rest/v1/".length), query: url.search })}`, {
    ...init, body, credentials: "include",
    headers: {
      "Content-Type": "application/json",
      Accept: new Headers(init?.headers).get("Accept") || "application/json",
      Prefer: new Headers(init?.headers).get("Prefer") || "",
      Range: new Headers(init?.headers).get("Range") || "",
    },
  });
}

function cleanEnvValue(value?: string): string {
  // Vercel pulls can occasionally leave literal "\\n" in values.
  return (value || "").replace(/\\n/g, "").trim();
}

export function getSupabase(): SupabaseClient {
  if (!_supabase) {
    const url = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL);
    const key = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    if (!url || url.startsWith("your-") || !key || key.startsWith("your-")) {
      console.warn("Supabase not configured — using placeholder env vars");
      // Return a dummy client that won't crash; real calls will fail gracefully
      _supabase = createClient("https://placeholder.supabase.co", "placeholder");
    } else {
      _supabase = createClient(url, key, { global: { fetch: appDataFetch } });
    }
  }
  return _supabase;
}

// Lazy proxy — always call getSupabase() so env vars are read at first use, not at import time
export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, prop, receiver) {
    return Reflect.get(getSupabase(), prop, receiver);
  },
});
