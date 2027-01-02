import enquirer from "enquirer";

const answers = await enquirer.prompt([
  { type: "input", name: "name", message: "Name?", initial: "my-app" },
  { type: "select", name: "kind", message: "Kind?", choices: ["web", "cli", "lib"] },
  { type: "multiselect", name: "tools", message: "Tools?", choices: ["lint", "test", "docs"] },
  { type: "password", name: "secret", message: "Secret?" },
  { type: "confirm", name: "isReady", message: "Go?" },
]);
console.log(JSON.stringify(answers));
await enquirer.prompt({ type: "input", name: "again", message: "Again?" }).catch(() => console.log("left"));
