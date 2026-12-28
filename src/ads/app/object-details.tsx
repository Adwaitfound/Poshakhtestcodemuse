export default function ObjectDetails({ account, campaign, adset, ad, creative, pixel, catalog, productSet }: {
    account?: string;
    campaign?: string;
    adset?: string;
    ad?: string;
    creative?: string;
    pixel?: string;
    catalog?: string;
    productSet?: string;
}) {
    return <details className="object-details"><summary>Details</summary>
    <dl>{[["Account", account], ["Campaign", campaign], ["Ad set", adset], ["Ad", ad], ["Creative", creative], ["Pixel", pixel], ["Catalog", catalog], ["Product set", productSet]].map(([label, id]) => id ? <div key={label}><dt>{label} ID</dt><dd>{id}</dd></div> : null)}</dl>
  </details>;
}
