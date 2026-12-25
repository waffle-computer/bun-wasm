/** The projects of the sandbox: one folder for each template that the visitor has opened, all in one file tree. */
import type { Runtime } from "waffle";
import { HOME } from "../../web/src/examples";
import { fetchTemplateSources, type TemplateSources } from "./template";
import type { Template } from "./template-catalog";

type Files = Pick<Runtime["filesystem"], "lookup" | "mkdirp" | "readFile" | "remove" | "sync" | "writeFile">;

/** Says that a project has all of its first files, and by its time when it was opened last. */
const MARKER = ".sandbox-project";
/** What the addresses of its previews come from. */
const IDENTITY = ".sandbox-preview";
const PACKAGES = "node_modules";
/** What each framework writes beside the sources, and writes again when it is gone. */
const OUTPUTS: Readonly<Record<string, readonly string[]>> = {
  next: [".next"],
  "next-app": [".next"],
  nuxt: [".nuxt", ".output"],
  sveltekit: [".svelte-kit"],
  astro: [".astro"],
  angular: [".angular"],
  solidstart: [".vinxi", ".output"],
  "tanstack-start": [".tanstack"],
  "react-router": [".react-router"],
};
type Project = Pick<Template, "id">;

export const folderOf = ({ id }: Project): string => `${HOME}/${id}`;
/** What of a project can be made again without the visitor. */
const madeAgain = ({ id }: Project): readonly string[] => [PACKAGES].concat(OUTPUTS[id] ?? []);
/** Names in a project that are no sources. */
export const hiddenIn = (project: Project): ReadonlySet<string> => new Set(madeAgain(project).concat(MARKER, IDENTITY));

export class Projects {
  constructor(private readonly files: Files) {}

  /** Writes the first files of a project that isn't there yet, or was left half written. */
  async open(template: Template, signal?: AbortSignal): Promise<void> {
    if (await this.openedAt(template) === undefined) await this.write(template, await fetchTemplateSources(template.file, { signal }));
    await this.mark(template);
  }

  /** Puts the template in the place of what the visitor has made of it. */
  async reset(template: Template, signal?: AbortSignal): Promise<void> {
    const sources = await fetchTemplateSources(template.file, { signal });
    await this.files.remove(`${folderOf(template)}/${MARKER}`);
    // Whoever finds it without the marker starts over.
    await this.files.sync();
    await this.write(template, sources);
    await this.mark(template);
  }

  /**
   * Each project's previews have addresses of their own, so that its cookies and storage are there
   * after a reload and no other project sees them. A project that starts over gets new ones.
   */
  async previewIdentity(project: Project): Promise<string> {
    return new TextDecoder().decode(await this.files.readFile(`${folderOf(project)}/${IDENTITY}`));
  }

  /** Deletes what can be made again of the project that nobody has opened for the longest time. Answers whether there was any. */
  async makeRoom(current: Project, all: readonly Project[]): Promise<boolean> {
    const others = await Promise.all(all.filter(({ id }) => id !== current.id).map(async project => ({ project, at: await this.openedAt(project) ?? 0 })));
    for (const { project } of others.toSorted((a, b) => a.at - b.at)) {
      if (await this.clean(project)) return true;
    }
    return false;
  }

  private async clean(project: Project): Promise<boolean> {
    const removed = await Promise.all(madeAgain(project).map(name => this.files.remove(`${folderOf(project)}/${name}`)));
    if (!removed.includes(true)) return false;
    await this.files.sync();
    return true;
  }

  private async openedAt(project: Project): Promise<number | undefined> {
    return (await this.files.lookup(`${folderOf(project)}/${MARKER}`))?.mtime;
  }

  private async write(template: Project, sources: TemplateSources): Promise<void> {
    const folder = folderOf(template);
    await this.files.remove(folder);
    await this.files.mkdirp(folder);
    for (const [path, text] of Object.entries(sources)) await this.files.writeFile(`${folder}/${path}`, text);
    await this.files.writeFile(`${folder}/${IDENTITY}`, crypto.randomUUID());
    // The marker may only be kept when all of these are.
    await this.files.sync();
  }

  private async mark(template: Project): Promise<void> {
    await this.files.writeFile(`${folderOf(template)}/${MARKER}`, "");
    await this.files.sync();
  }
}
