/** The JavaScript engines of `?engine=`. This build has one of them. */
export const Engine = {
  Browser: "browser",
  QuickJs: "quickjs",
  Jsc: "jsc",
  SpiderMonkey: "spidermonkey",
} as const;
export type Engine = (typeof Engine)[keyof typeof Engine];

const ALL = new Set<string>(Object.values(Engine));
export const isEngine = (name: string): name is Engine => ALL.has(name);
export const isInThisBuild = (engine: Engine): boolean => engine === Engine.Browser;
