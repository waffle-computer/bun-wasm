# Dynamic imports in generated functions

Class **Host feature**, original adapter. `function.ts` wraps the browser's function constructors and forwards dynamic imports to the runtime resolver. The native constructors parse the arguments and create the functions. [Source preparation](0018-runtime-source-preparation.md) records their locations and referrers.
