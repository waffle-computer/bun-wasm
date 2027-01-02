/** How an import reads its module: by the name of the file, or as the loader that its attribute names. */
export type ImportMode = "inferred" | "js" | "jsx" | "ts" | "tsx" | "json" | "jsonc" | "json5" | "toml" | "yaml" | "text" | "file";
