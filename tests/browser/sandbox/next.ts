/** Small projects for each major version of Next.js, with both routers, served and exported as files. */
import assert from "node:assert/strict";
import type { App } from "./apps.ts";
import type { Tab } from "./visit.ts";

type Major = 14 | 15 | 16;
type Files = Record<string, string>;

const REACT_19 = { react: "19.2.0", "react-dom": "19.2.0", "@types/react": "19.2.2", "@types/react-dom": "19.2.2" };
const REACT_18 = { react: "18.3.1", "react-dom": "18.3.1", "@types/react": "18.3.12", "@types/react-dom": "18.3.1" };
const TYPES = { typescript: "5.9.3", "@types/node": "22.18.10" };
const DEPENDENCIES: Readonly<Record<Major, Readonly<Record<string, string>>>> = {
  16: { next: "16.4.3", ...REACT_19, ...TYPES },
  15: { next: "15.5.6", ...REACT_19, ...TYPES },
  14: { next: "14.2.33", "@next/swc-wasm-nodejs": "14.2.33", ...REACT_18, ...TYPES },
};
const AT = "--hostname 127.0.0.1 --port 5173";
const TITLE = "Hello from Next.js";
const COUNTER = `"use client";
import { useState } from "react";

export default function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>count is {count}</button>;
}
`;
const LAYOUT = `export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`;
const page = (counter: string): string => `import Counter from "${counter}";

export default function Page() {
  return <main><h1>${TITLE}</h1><Counter /></main>;
}
`;
const APP_PAGE: Files = { "app/layout.tsx": LAYOUT, "app/counter.tsx": COUNTER, "app/page.tsx": page("./counter") };
const PAGES_PAGE: Files = { "components/counter.tsx": COUNTER, "pages/index.tsx": page("../components/counter") };

/** Version 16 calls the same thing a proxy. */
function middleware(major: Major): Files {
  const name = major === 16 ? "proxy" : "middleware";
  return {
    [`${name}.ts`]: `import { NextResponse } from "next/server";

export function ${name}() {
  const response = NextResponse.next();
  response.headers.set("x-middleware", "seen");
  return response;
}
export const config = { matcher: ["/api/:path*"] };
`,
  };
}
function action(major: Major): Files {
  const hook = major === 14 ? "useFormState" : "useActionState";
  return {
    "app/action/actions.ts": `"use server";

export async function submit(_before: string, form: FormData) { return "the server got " + String(form.get("value")); }
`,
    "app/action/form.tsx": `"use client";
import { ${hook} } from "${major === 14 ? "react-dom" : "react"}";
import { submit } from "./actions";

export default function Form() {
  const [result, run] = ${hook}(submit, "");
  return <form action={run}><input name="value" defaultValue="a word" /><button>Submit</button><output>{result}</output></form>;
}
`,
    "app/action/page.tsx": `import Form from "./form";

export default function Page() { return <main><h1>Action</h1><Form /></main>; }
`,
  };
}
const APP_ROUTE = (isCached: boolean): Files => ({
  "app/api/value/route.ts": `${isCached ? "" : 'export const dynamic = "force-dynamic";\n\n'}export function GET(request: Request) {
  return Response.json({ value: new URL(request.url).searchParams.get("value") });
}
`,
});
const PARTIAL = (major: Major): Files => ({
  "app/partial/page.tsx": `import { Suspense } from "react";
import { connection } from "next/server";

async function Later() {
  await connection();
  await new Promise(resolve => setTimeout(resolve, 100));
  return <p>came later</p>;
}
${major === 15 ? "export const experimental_ppr = true;\n" : ""}export default function Page() {
  return <main><h1>came first</h1><Suspense fallback={<p>waits</p>}><Later /></Suspense></main>;
}
`,
});
const PAGES_ROUTES: Files = {
  "pages/request.tsx": `import type { GetServerSideProps } from "next";

export const getServerSideProps: GetServerSideProps = async ({ query }) => ({ props: { value: String(query.value) } });
export default function Page({ value }: { value: string }) { return <h1>asked for {value}</h1>; }
`,
  "pages/again.tsx": `import type { GetStaticProps } from "next";

export const getStaticProps: GetStaticProps = async () => ({ props: { made: Date.now() }, revalidate: 1 });
export default function Page({ made }: { made: number }) { return <h1>{made}</h1>; }
`,
  "pages/api/value.ts": `import type { NextApiRequest, NextApiResponse } from "next";

export default function handler({ query }: NextApiRequest, response: NextApiResponse) { response.json({ value: query.value }); }
`,
};
const EXPORTED_SERVER = `Bun.serve({
  hostname: "127.0.0.1", port: 5173,
  async fetch({ url }) {
    const { pathname } = new URL(url);
    const file = Bun.file("out" + (pathname === "/" ? "/index.html" : pathname));
    return await file.exists() ? new Response(file) : new Response(null, { status: 404 });
  },
});
`;

function project(major: Major, files: Files, config: Readonly<Record<string, unknown>> = {}, start = `next start ${AT}`): Files {
  const compiler = major === 14 ? { experimental: { useWasmBinary: true } } : {};
  const webpack = major === 16 ? " --webpack" : "";
  return {
    "package.json": JSON.stringify({
      name: "next-app", private: true, dependencies: DEPENDENCIES[major],
      scripts: { dev: `next dev${webpack} ${AT}`, build: `next build${webpack}`, start },
    }, null, 2),
    "next.config.mjs": `export default ${JSON.stringify({ ...compiler, ...config }, null, 2)};\n`,
    ...files,
  };
}

async function answersValue(tab: Tab): Promise<void> {
  const answer = await tab.fetch("/api/value?value=7");
  assert.deepEqual(answer, { status: 200, header: "seen", text: '{"value":"7"}' });
}
async function runsAction(tab: Tab): Promise<void> {
  await tab.go("/action");
  await tab.app.getByRole("button", { name: "Submit" }).click();
  await tab.app.getByText("the server got a word").waitFor();
}
async function showsLater(tab: Tab): Promise<void> {
  const { text } = await tab.fetch("/partial");
  assert.ok(text.includes("came first") && text.includes("waits") && text.includes("came later"), text);
}
async function makesAgain(tab: Tab): Promise<void> {
  await tab.go("/request?value=7");
  await tab.heading.getByText("asked for 7").waitFor();
  await tab.go("/again");
  const first = await tab.heading.innerText();
  while (await tab.heading.innerText() === first) {
    // The page is made again after a second, for the visitor after the one who asks then.
    await tab.page.waitForTimeout(1100);
    await tab.go("/again");
  }
}

const EDITED_APP = { heading: TITLE, edited: "app/page.tsx" }, EDITED_PAGES = { heading: TITLE, edited: "pages/index.tsx" };
const EXPORT = { output: "export" }, SERVE_EXPORT = "bun serve.ts", SERVER = { "serve.ts": EXPORTED_SERVER };

function appsOf(major: Major): Record<string, App> {
  return {
    [`next-${major}-app`]: {
      ...EDITED_APP,
      files: () => project(major, { ...APP_PAGE, ...APP_ROUTE(false), ...middleware(major), ...action(major) }),
      check: async tab => { await answersValue(tab); await runsAction(tab); },
    },
    [`next-${major}-app-static`]: { ...EDITED_APP, files: () => project(major, { ...APP_PAGE, ...SERVER }, EXPORT, SERVE_EXPORT) },
    [`next-${major}-pages`]: {
      ...EDITED_PAGES,
      files: () => project(major, { ...PAGES_PAGE, ...PAGES_ROUTES, ...middleware(major) }),
      check: async tab => { await answersValue(tab); await makesAgain(tab); },
    },
    [`next-${major}-pages-static`]: { ...EDITED_PAGES, files: () => project(major, { ...PAGES_PAGE, ...SERVER }, EXPORT, SERVE_EXPORT) },
  };
}
function partial(major: 15 | 16, config: Readonly<Record<string, unknown>>): App {
  return {
    ...EDITED_APP,
    files: () => project(major, { ...APP_PAGE, ...APP_ROUTE(major === 16), ...middleware(major), ...PARTIAL(major) }, config),
    check: async tab => { await answersValue(tab); await showsLater(tab); },
  };
}

export const nextApps: Readonly<Record<string, App>> = {
  ...appsOf(16), "next-16-app-ppr": partial(16, { cacheComponents: true }),
  ...appsOf(15), "next-15-app-ppr": partial(15, { experimental: { ppr: true } }),
  ...appsOf(14),
};
