// Every spectrum in an attached file. Plain JCAMP files keep using the small reader; files with several spectra, .mnova,
// .spc and NMReDATA go through the readers shared with ChemEdit's Spectra page (../spec).
import { parseJcamp, type MiniSpectrum } from "./jcamp";
import { loadDocuments } from "../spec/docio";
import { LocalSource } from "../spec/source";
import { DEFAULT_SPEC_SETTINGS, type SpecDoc } from "../spec/types";

const mini = (d: SpecDoc): MiniSpectrum => ({
  kind: d.spec.kind, title: d.spec.title, x: d.px, y: d.py, stick: !!d.spec.stick, xLabel: d.spec.xLabel, yLabel: d.spec.yLabel,
  peaksDown: !!d.spec.peaksDown, meta: d.spec.meta, sf: d.spec.sf, nucleus: d.spec.nucleus, solvent: d.spec.solvent,
});

export async function readSpectra(name: string, data: ArrayBuffer): Promise<MiniSpectrum[]> {
  const load = async () => (await loadDocuments(new LocalSource([new File([data], name)]), name, { settings: DEFAULT_SPEC_SETTINGS })).map(mini).filter((s) => s.x.length > 0);
  if (!/\.(jdx|dx|jcamp|jcm)$/i.test(name)) return load();
  const text = new TextDecoder().decode(data);
  if ((text.match(/##(XYDATA|XYPOINTS|PEAK\s*TABLE|NTUPLES|DATA\s*TABLE)=/gi) ?? []).length > 1) {
    const all = await load().catch(() => []);
    if (all.length > 1) return all;
  }
  return [parseJcamp(text)];
}
