/** Builds the playground into web/dist (scripts/build-app.ts). */
import { buildApp } from "../scripts/build-app";
import { projectTemplates } from "./src/playground/project-templates";

await buildApp({ folder: import.meta.dir, templates: projectTemplates });
