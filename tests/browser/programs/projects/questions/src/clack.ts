import * as clack from "@clack/prompts";

clack.intro("A new project");
const answers = await clack.group({
  name: () => clack.text({ message: "Name?", placeholder: "my-app", validate: value => value?.includes(" ") ? "No spaces" : undefined }),
  kind: () => clack.select({ message: "Kind?", options: [{ value: "web", label: "Web" }, { value: "cli", label: "Program" }, { value: "lib", label: "Library", hint: "for others" }] }),
  tools: () => clack.multiselect({ message: "Tools?", options: ["lint", "test", "docs"].map(value => ({ value, label: value })) }),
  secret: () => clack.password({ message: "Secret?" }),
  isReady: () => clack.confirm({ message: "Go?" }),
});
clack.log.success(JSON.stringify(answers));
const again = await clack.text({ message: "Again?" });
if (clack.isCancel(again)) clack.cancel("Left");
clack.outro("Done");
