"use client";
import { useState } from "react";
export default function CreativePreview({ url, name }: {
    url: string | null;
    name: string;
}) {
    const [failed, setFailed] = useState(false);
    if (!url || failed)
        return <div className="creative-unavailable">Media preview unavailable or expired</div>;
    return <img className="creative-thumbnail" src={url} alt={`Creative thumbnail for ${name}`} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>;
}
