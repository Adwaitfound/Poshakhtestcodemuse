"use client";
import { useEffect } from "react";
export default function ErrorPage({ error, reset }: {
    error: Error & {
        digest?: string;
    };
    reset: () => void;
}) {
    useEffect(() => {
        console.error("Ads application error", { digest: error.digest });
    }, [error]);
    return <main className="login-shell"><section className="login-card">
    <h1>Unable to load Ads</h1>
    <p role="alert">An application or authentication error prevented loading. No advertising actions were taken.</p>
    <button onClick={reset}>Try again</button>
  </section></main>;
}
