import type { Plugin } from "vite";

// The Worker unwraps this template for direct visits to /training only.
// Use the build graph so hashed names and shared chunks stay in sync with Vite.
export const trainingPreload: Plugin = {
  name: "training-preload",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(_, { bundle }) {
      if (!bundle) return;
      const training = Object.values(bundle).find(file => file.type === "chunk"
        && file.facadeModuleId?.endsWith("/src/client/training/TrainingPage.tsx"));
      if (!training) return;
      const files = new Set<string>();
      function include(path: string) {
        const chunk = bundle?.[path];
        if (chunk?.type !== "chunk" || chunk.isEntry || files.has(path)) return;
        files.add(path);
        chunk.imports.forEach(include);
      }
      include(training.fileName);
      return [{
        tag: "template",
        attrs: { id: "training-preload" },
        injectTo: "head",
        children: Array.from(files, path => ({
          tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: "/" + path },
        })),
      }];
    },
  },
};
