import inquirer from "inquirer";

const answers = await inquirer.prompt([
  { type: "input", name: "name", message: "Name?", default: "my-app" },
  { type: "select", name: "kind", message: "Kind?", choices: ["web", "cli", "lib"] },
  { type: "checkbox", name: "tools", message: "Tools?", choices: ["lint", "test", "docs"] },
  { type: "password", name: "secret", message: "Secret?", mask: "*" },
  { type: "confirm", name: "isReady", message: "Go?" },
]);
console.log(JSON.stringify(answers));
await inquirer.prompt([{ type: "input", name: "again", message: "Again?" }]).catch(({ name }: Error) => console.log(name));
