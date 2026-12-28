"use client";
import { useEffect,useId,useRef,useState,type ReactNode } from "react";
export type GuideStep = {
    title: string;
    description: string;
    content: ReactNode;
};
export default function GuidedSteps({ label, steps, finish }: {
    label: string;
    steps: GuideStep[];
    finish?: ReactNode;
}) {
    const [active, setActive] = useState(0);
    const id = useId();
    const root = useRef<HTMLDivElement>(null);
    const picker = useRef<HTMLDetailsElement>(null);
    const moveFocus = useRef(false);
    const nextStep = steps[active + 1];
    function select(index: number) {
        if (picker.current)
            picker.current.open = false;
        moveFocus.current = true;
        setActive(index);
    }
    useEffect(() => {
        function reveal(hash: string) {
            const target = document.getElementById(hash.slice(1));
            const panels = root.current?.querySelectorAll<HTMLElement>(":scope > .guided-panel");
            if (!target || !panels)
                return;
            const index = Array.from(panels).findIndex(panel => panel.contains(target));
            if (index >= 0) {
                for (let parent: HTMLElement | null = target; parent && parent !== root.current; parent = parent.parentElement) {
                    if (parent instanceof HTMLDetailsElement)
                        parent.open = true;
                }
                setActive(index);
                requestAnimationFrame(() => target.scrollIntoView());
            }
        }
        const change = () => reveal(window.location.hash);
        const click = (event: MouseEvent) => {
            if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
                return;
            const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href^='#']") : null;
            if (link)
                reveal(link.hash);
        };
        change();
        window.addEventListener("hashchange", change);
        document.addEventListener("click", click);
        return () => { window.removeEventListener("hashchange", change); document.removeEventListener("click", click); };
    }, []);
    useEffect(() => {
        if (moveFocus.current) {
            root.current?.querySelector<HTMLElement>(`[id="${id}-${active}"]`)?.focus({ preventScroll: true });
            moveFocus.current = false;
        }
    }, [active, id]);
    return <div className="guided-workflow" ref={root}>
    <details className="step-picker" ref={picker}>
      <summary>Step {active + 1} of {steps.length}<span>Change step</span></summary>
      <nav className="guided-progress" aria-label={label}>
      {steps.map((step, index) => <button type="button" key={step.title} aria-current={active === index ? "step" : undefined} aria-controls={`${id}-panel-${index}`} onClick={() => select(index)}>
        <span>{index + 1}</span>{step.title}
      </button>)}
      </nav>
    </details>
    {steps.map((step, index) => <section key={step.title} className="guided-panel" id={`${id}-panel-${index}`} hidden={active !== index} aria-labelledby={`${id}-${index}`}>
      <header className="guided-heading">
        <h2 id={`${id}-${index}`} tabIndex={-1}>{step.title}</h2>
        <p>{step.description}</p>
      </header>
      {step.content}
    </section>)}
    <div className="guided-footer">
      <span className="fine">Back/Next does not save or submit.</span>
      <div>{active > 0 && <button type="button" className="secondary" onClick={() => select(active - 1)}>Back</button>}
        {nextStep
            ? <button type="button" onClick={() => select(active + 1)}>Next: {nextStep.title}</button>
            : finish}
      </div>
    </div>
  </div>;
}
