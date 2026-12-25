// Fingerprints are embedded in the HTML so cache lookup does not add a network round trip.
export function assetBuild(name: string): string | null {
  if (!("__bunwasmBuilds" in globalThis)) return null;
  const builds: unknown = Reflect.get(globalThis, "__bunwasmBuilds");
  if (!builds || typeof builds !== "object" || !(name in builds)) return null;
  const value: unknown = Reflect.get(builds, name);
  return typeof value === "string" ? value : null;
}
