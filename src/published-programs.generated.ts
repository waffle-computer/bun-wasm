// Written by scripts/publish-programs.ts after a publication. Do not edit by hand.
import type { PublishedPrograms } from "./program-files.js";

export const PUBLISHED_PROGRAMS: PublishedPrograms | null = {
  "bun": {
    "url": "https://bun-artifacts.shaulavo.dev/b9420371276865e03cd028423c60dbb8a66378dd8a6e57be2e814c9110aad091/bun-browser.wasm.gz",
    "sha256": "b9420371276865e03cd028423c60dbb8a66378dd8a6e57be2e814c9110aad091",
    "bytes": 13936982,
    "prepared": {
      "revision": 8,
      "source": {
        "bytes": 13329150,
        "sha256": "f0f59c77e616004511c743775724be5b630d7cdee8b455f4eaac3e9545e9e2d1"
      },
      "output": {
        "bytes": 13936982,
        "sha256": "b9420371276865e03cd028423c60dbb8a66378dd8a6e57be2e814c9110aad091"
      },
      "profile": "ordinary",
      "fork": null,
      "functions": [
        [
          93,
          88,
          13232
        ]
      ]
    }
  },
  "packageManager": {
    "url": "https://bun-artifacts.shaulavo.dev/1cee76e6affaf0cbec677c79e3dd3cb46a3053c8fa137133b18bd63c80dc8987/bun-pm.wasm.gz",
    "sha256": "1cee76e6affaf0cbec677c79e3dd3cb46a3053c8fa137133b18bd63c80dc8987",
    "bytes": 5485765,
    "prepared": {
      "revision": 8,
      "source": {
        "bytes": 5193293,
        "sha256": "86ec598c95d2afdcc6d292e43724ba323264b7b69dab63283c12566eb0aa1d6e"
      },
      "output": {
        "bytes": 5485765,
        "sha256": "1cee76e6affaf0cbec677c79e3dd3cb46a3053c8fa137133b18bd63c80dc8987"
      },
      "profile": "ordinary",
      "fork": null,
      "functions": [
        [
          81,
          76,
          6666
        ]
      ]
    }
  },
  "tools": {
    "url": "https://bun-artifacts.shaulavo.dev/e9826b3b2e1a357a33071f681ab33b2c11c3bf6c041dfa4d36b6655cf7e7abd2/bun-tools.wasm.gz",
    "sha256": "e9826b3b2e1a357a33071f681ab33b2c11c3bf6c041dfa4d36b6655cf7e7abd2",
    "bytes": 24957283,
    "prepared": {
      "revision": 8,
      "source": {
        "bytes": 23739373,
        "sha256": "eedaa53b450c99ecd0ca8bc04f52d4ff66b018131b20a4696405d6d5659d250c"
      },
      "output": {
        "bytes": 24957283,
        "sha256": "e9826b3b2e1a357a33071f681ab33b2c11c3bf6c041dfa4d36b6655cf7e7abd2"
      },
      "profile": "ordinary",
      "fork": null,
      "functions": [
        [
          59,
          54,
          22979
        ]
      ]
    }
  }
};
