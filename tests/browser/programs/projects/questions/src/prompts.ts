import prompts from "prompts";

const answers = await prompts([
  { type: "text", name: "name", message: "Name?", initial: "my-app" },
  { type: "select", name: "kind", message: "Kind?", choices: ["web", "cli", "lib"].map(title => ({ title, value: title })) },
  { type: "multiselect", name: "tools", message: "Tools?", choices: ["lint", "test", "docs"].map(title => ({ title, value: title })), instructions: false },
  { type: "password", name: "secret", message: "Secret?" },
  { type: "toggle", name: "isReady", message: "Go?", initial: false, active: "yes", inactive: "no" },
]);
console.log(JSON.stringify(answers));
console.log(JSON.stringify(await prompts({ type: "text", name: "again", message: "Again?" })));
