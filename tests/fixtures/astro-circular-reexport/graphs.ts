import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const graphs = new Map<string, Record<string, string>>();
function writeModules(name: string, modules: Record<string, string>) {
  graphs.set(name, modules);
}

const concrete = 'let Fragment = Symbol.for("astro:fragment");\nfunction setFragment(value) { Fragment = value; }\nexport { Fragment, setFragment };\n';
const indirect = 'import { Fragment } from "./common.mjs";\nexport { Fragment };\n';
const server = 'import { isVNode } from "./jsx-runtime.mjs";\nimport { Fragment } from "./render.mjs";\nexport { Fragment, isVNode };\n';
const jsxRuntime = (parent: string) => `import { Fragment } from "./${parent}.mjs";\nconst AstroJSX = "astro:jsx";\nfunction isVNode(value) { return value && typeof value === "object" && value[AstroJSX]; }\nexport { Fragment, isVNode };\n`;
const validEntries: Record<string, string[]> = {
  deep: ["server", "jsx-runtime", "render", "common"],
  deeper: ["server", "jsx-runtime", "render", "common", "concrete"],
  astro: ["server", "jsx", "jsx-runtime", "render", "common"],
  duplicate: ["server", "jsx-runtime", "render", "common"],
};
const adjacentEntries: Record<string, string[]> = {
  minimal: ["server", "jsx-runtime", "render"],
  direct: ["server", "jsx-runtime", "render", "common"],
  local: ["server", "jsx-runtime"],
  acyclic: ["server", "jsx-runtime", "render", "common"],
};
const allValidEntries = { ...validEntries, ...adjacentEntries };
const concreteModules: Record<string, string> = { deeper: "concrete", minimal: "render", local: "server" };

function writeValidGraphs() {
  const cycle = { "server.mjs": server, "jsx-runtime.mjs": jsxRuntime("server"), "render.mjs": indirect, "common.mjs": concrete };
  writeModules("deep", cycle);
  writeModules("deeper", {
    "server.mjs": server,
    "jsx-runtime.mjs": jsxRuntime("server"),
    "render.mjs": indirect,
    "common.mjs": 'import { Fragment } from "./concrete.mjs";\nexport { Fragment };\n',
    "concrete.mjs": concrete,
  });
  writeModules("astro", {
    "server.mjs": 'import { renderJSX } from "./jsx.mjs";\nimport { Fragment } from "./render.mjs";\nexport { Fragment, renderJSX };\n',
    "jsx.mjs": 'import { isVNode } from "./jsx-runtime.mjs";\nfunction renderJSX(value) { return isVNode(value); }\nexport { renderJSX };\n',
    "jsx-runtime.mjs": jsxRuntime("server"),
    "render.mjs": indirect,
    "common.mjs": concrete,
  });
  writeModules("duplicate", {
    "server.mjs": server,
    "jsx-runtime.mjs": 'import { Fragment, Fragment as Fragment2 } from "./server.mjs";\nconst AstroJSX = "astro:jsx";\nfunction isVNode(value) { return value && typeof value === "object" && value[AstroJSX]; }\nexport { Fragment, Fragment2, isVNode };\n',
    "render.mjs": indirect,
    "common.mjs": concrete,
  });
}

function writeAdjacentGraphs() {
  writeModules("minimal", { "server.mjs": server, "jsx-runtime.mjs": jsxRuntime("server"), "render.mjs": concrete });
  writeModules("direct", {
    "server.mjs": 'import { isVNode } from "./jsx-runtime.mjs";\nexport { Fragment } from "./render.mjs";\nexport { isVNode };\n',
    "jsx-runtime.mjs": jsxRuntime("server"), "render.mjs": indirect, "common.mjs": concrete,
  });
  writeModules("local", {
    "server.mjs": 'import { isVNode } from "./jsx-runtime.mjs";\nlet Fragment = Symbol.for("astro:fragment");\nfunction setFragment(value) { Fragment = value; }\nexport { Fragment, setFragment, isVNode };\n',
    "jsx-runtime.mjs": jsxRuntime("server"),
  });
  writeModules("acyclic", { "server.mjs": server, "jsx-runtime.mjs": jsxRuntime("render"), "render.mjs": indirect, "common.mjs": concrete });
}

function writeNegativeGraphs() {
  writeModules("unresolved", {
    "a.mjs": 'import { Fragment } from "./b.mjs";\nexport { Fragment };\n',
    "b.mjs": 'import { Fragment } from "./a.mjs";\nexport { Fragment };\n',
  });
  writeModules("tdz", {
    "server.mjs": 'import { value } from "./jsx-runtime.mjs";\nexport const Fragment = "server";\nexport const result = value;\n',
    "jsx-runtime.mjs": 'import { Fragment } from "./server.mjs";\nexport const value = Fragment;\n',
  });
}

function wrapperSource(graph: string, entry: string) {
  const concrete = concreteModules[graph] ?? "common";
  const duplicate = graph === "duplicate"
    ? 'import * as duplicate from "./jsx-runtime.mjs";\nif (duplicate.Fragment2 !== Fragment) throw new Error("duplicate alias mismatch");\n'
    : "";
  const duplicateUpdate = graph === "duplicate"
    ? 'if (duplicate.Fragment2 !== updated) throw new Error("duplicate alias is not live");\n'
    : "";
  return `import * as selected from "./${entry}.mjs";\nimport * as server from "./server.mjs";\nimport { Fragment, setFragment } from "./${concrete}.mjs";\nif (server.Fragment !== Fragment) throw new Error("Fragment namespace mismatch");\nif (Fragment !== Symbol.for("astro:fragment")) throw new Error("Fragment concrete identity mismatch");\n${duplicate}if (typeof selected.isVNode === "function" && selected.isVNode({ ["astro:jsx"]: true }) !== true) throw new Error("isVNode import mismatch");\nif (typeof selected.renderJSX === "function" && selected.renderJSX({ ["astro:jsx"]: true }) !== true) throw new Error("renderJSX import mismatch");\nconst updated = { live: true };\nsetFragment(updated);\nif (server.Fragment !== updated || Fragment !== updated) throw new Error("Fragment binding is not live");\n${duplicateUpdate}`;
}


writeValidGraphs();
writeAdjacentGraphs();
writeNegativeGraphs();

export function cases(root: string) {
  const results: { file: string; graph: string; valid: boolean }[] = [];
  for (const [graph, files] of graphs) {
    const valid = Object.hasOwn(allValidEntries, graph);
    const entries = allValidEntries[graph] ?? Object.keys(files).map(file => file.slice(0, -4));
    for (const entry of entries) {
      // Isolate each entry so mutation of one live binding cannot leak into the next graph.
      const directory = join(root, graph + "-" + entry);
      mkdirSync(directory);
      for (const [file, source] of Object.entries(files)) writeFileSync(join(directory, file), source);
      const file = join(directory, valid ? "check.mjs" : entry + ".mjs");
      if (valid) writeFileSync(file, wrapperSource(graph, entry));
      results.push({ file, graph, valid });
    }
  }
  return results;
}
