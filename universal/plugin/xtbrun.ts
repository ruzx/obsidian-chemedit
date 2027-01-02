// Starts the xtb program that the user has on this computer (desktop app only). Nothing is downloaded and nothing is sent anywhere.
// Each calculation runs in its own temporary folder, which is removed afterwards.
import { Platform } from "obsidian";
import { readXtb, xtbArgs, xtbInput, XtbJob, xtbProblem, XtbResult } from "../chem/xtb";
import { Model3D } from "../chem/geom3d";

interface Child { kill(): void }
interface NodeParts {
  fs: { existsSync(p: string): boolean; statSync(p: string): { isFile(): boolean }; mkdtempSync(p: string): string; writeFileSync(p: string, s: string): void; readFileSync(p: string, e: string): string; rmSync(p: string, o: object): void };
  path: { join(...p: string[]): string; dirname(p: string): string; delimiter: string };
  os: { tmpdir(): string; cpus(): unknown[] };
  cp: { execFile(file: string, args: string[], o: object, done: (e: (Error & { killed?: boolean; code?: unknown }) | null, out: string, err: string) => void): Child };
  env: Record<string, string | undefined>;
}
function node(): NodeParts | null {
  if (!Platform.isDesktopApp) return null;
  try {
    const w = window as unknown as { require?: (m: string) => unknown; process?: { env: Record<string, string | undefined> } };
    if (!w.require) return null;
    return { fs: w.require("fs"), path: w.require("path"), os: w.require("os"), cp: w.require("child_process"), env: w.process?.env ?? {} } as NodeParts;
  } catch { return null; }
}

/** The full path of the program, or "". `set` may be the program or a folder that holds it. */
export function findXtb(set: string): string {
  const n = node();
  if (!n) return "";
  const join = (...p: string[]) => n.path.join(...p), delimiter = n.path.delimiter, isFile = (p: string) => { try { return n.fs.statSync(p).isFile(); } catch { return false; } };
  const within = (dir: string) => ["xtb.exe", "xtb"].flatMap((f) => [join(dir, "bin", f), join(dir, f), join(dir, "xtb", "bin", f)]).find(isFile) ?? "";
  const given = set.trim().replace(/^"|"$/g, "");
  if (given) return isFile(given) ? (/(^|[\\/])xtb(\.exe)?$/i.test(given) ? given : "") : within(given);
  for (const d of [n.env.XTB_HOME, n.env.LOCALAPPDATA && join(n.env.LOCALAPPDATA, "xtb"), ...(n.env.PATH ?? n.env.Path ?? "").split(delimiter)]) { const p = d ? within(d) : ""; if (p) return p; }
  return "";
}

/** How many calculations run side by side: half of the processor, four at the most. */
export const xtbSideBySide = () => Math.max(1, Math.min(4, Math.floor((node()?.os.cpus().length ?? 2) / 2)));

const TIME_LIMIT = 10 * 60 * 1000;
export function runXtb(program: string, m: Model3D, solvent: string, job: XtbJob, signal: AbortSignal): Promise<XtbResult | string> {
  const n = node(), why = xtbProblem(m);
  if (!n) return Promise.resolve("xtb runs in the desktop app only.");
  if (why) return Promise.resolve(why);
  if (signal.aborted) return Promise.resolve("Stopped.");
  return new Promise((done) => {
    const dir = n.fs.mkdtempSync(n.path.join(n.os.tmpdir(), "chemedit-xtb-"));
    const finish = (r: XtbResult | string) => { signal.removeEventListener("abort", stop); try { n.fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the system clears its temporary folder */ } done(r); };
    let child: Child | null = null;
    const stop = () => child?.kill();
    try {
      n.fs.writeFileSync(n.path.join(dir, "in.xyz"), xtbInput(m));
      const share = n.path.join(n.path.dirname(n.path.dirname(program)), "share", "xtb");
      const env = { ...n.env, OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", MKL_NUM_THREADS: "1", OMP_STACKSIZE: "1G", ...(n.fs.existsSync(share) ? { XTBPATH: share } : {}) };
      child = n.cp.execFile(program, xtbArgs("in.xyz", m, solvent, job), { cwd: dir, env, windowsHide: true, timeout: TIME_LIMIT, maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => {
        if (signal.aborted) { finish("Stopped."); return; }
        if (e?.killed) { finish("xtb took longer than 10 minutes and was stopped."); return; }
        if (e && typeof e.code === "string") { finish(`xtb could not be started (${e.code}).`); return; }
        const file = n.path.join(dir, "xtbopt.xyz");
        finish(readXtb(`${out}\n${err}`, n.fs.existsSync(file) ? n.fs.readFileSync(file, "utf8") : null, m.atoms.length));
      });
      signal.addEventListener("abort", stop);
    } catch (e) { finish(`xtb could not be started: ${e instanceof Error ? e.message : String(e)}`); }
  });
}

/** What the 3D view needs to offer xtb. */
export interface XtbLink {
  /** "none": vacuum, by ChemEdit's own GFN2-xTB. A solvent: by the xtb program on this computer. */
  solvent: string;
  setSolvent(s: string): void;
  /** the xtb program was found, so solvents are possible */
  solvents: boolean;
  sideBySide: number;
  run(m: Model3D, job: XtbJob, signal: AbortSignal, tell?: (text: string) => void): Promise<XtbResult | string>;
}
