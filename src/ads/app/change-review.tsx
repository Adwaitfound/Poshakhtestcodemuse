import type { ReactNode } from "react";
export default function ChangeReview({ title, rows, consequence, children, planning = false }: {
    title: string;
    rows: {
        label: string;
        value: ReactNode;
    }[];
    consequence: string;
    children?: ReactNode;
    planning?: boolean;
}) {
    return <section className="change-review" aria-label={title}>
    <p className="eyebrow">{planning ? "LOCAL PLAN / NOT SUBMITTED" : "REVIEW ONLY / SEPARATE APPROVAL REQUIRED"}</p>
    <h3>{title}</h3>
    <dl>{rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
    <p className="change-consequence"><strong>{planning ? "What changes locally?" : "What happens if approved?"}</strong> {consequence}</p>
    {children}
    <p className="fine">{planning ? "Reading or saving this plan is not creation or spending approval. Any future live change requires its own verified setup and separate approval." : "Reading this summary is not approval. Use the separate confirmation and action below; an unknown outcome requires checking the ledger and Ads Manager, not blind resubmission."}</p>
  </section>;
}
