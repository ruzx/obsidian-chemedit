// import source from "worker:../chem/gfn2worker" gives the text of that file, bundled and minified on its own, to start a Worker with.
import { dirname, relative, resolve } from "node:path";
import esbuild from "esbuild";

export const workerPlugin = () => ({
  name: "worker-text",
  setup(build) {
    build.onResolve({ filter: /^worker:/ }, (a) => ({
      // a short path: esbuild writes it into main.js, and the file must be the same whatever folder it is built in
      path: relative(process.cwd(), resolve(dirname(a.importer), a.path.slice(7) + ".ts")).replaceAll("\\", "/"), namespace: "worker-text" }));
    build.onLoad({ filter: /.*/, namespace: "worker-text" }, async (a) => {
      const r = await esbuild.build({ entryPoints: [a.path], bundle: true, write: false, format: "iife", target: "es2020", minify: true, charset: "utf8", legalComments: "none", metafile: true });
      return { contents: r.outputFiles[0].text, loader: "text", watchFiles: Object.keys(r.metafile.inputs).map((f) => resolve(f)) };
    });
  },
});
