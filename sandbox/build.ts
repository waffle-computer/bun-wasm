/** Builds the sandbox into sandbox/dist (scripts/build-app.ts). */
import { buildApp } from "../scripts/build-app";
import { templates } from "./src/template-catalog";

await buildApp({ folder: import.meta.dir, templates });
