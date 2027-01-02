// Ketcher and its chemistry engine are about half of main.js. They start with the first drawing window or the first
// picture that needs them, not with Obsidian: nothing else may import ketcher-* or ./KetcherReact.
import React, { useEffect, useState } from "react";
import type KetcherReact from "./KetcherReact";

let loaded: typeof KetcherReact | null = null;
let loading: Promise<typeof KetcherReact> | null = null;
const load = () => (loading ??= import("./KetcherReact").then((m) => (loaded = m.default), (e: unknown) => { loading = null; throw e; }));

const KetcherLazy = (props: React.ComponentProps<typeof KetcherReact>) => {
    const [Ketcher, setKetcher] = useState<typeof KetcherReact | null>(() => loaded);
    const [problem, setProblem] = useState("");
    useEffect(() => {
        let here = true;
        // the window paints first, then the engine starts
        if (!Ketcher) window.setTimeout(() => { load().then((k) => { if (here) setKetcher(() => k); }, (e: unknown) => { console.error("ChemEdit: Ketcher did not start", e); if (here) setProblem(e instanceof Error ? e.message : String(e)); }); }, 0);
        return () => { here = false; };
    }, []);
    if (Ketcher) return <Ketcher {...props} />;
    return <div className="chemedit-ketcher-wait">{problem ? `Ketcher did not start: ${problem}` : "Opening Ketcher…"}</div>;
};

export default KetcherLazy;
