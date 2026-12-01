import { registerTools } from "./tools-register.mjs";
const { tools, workspaces } = await registerTools();
console.log(JSON.stringify({ tools: [...tools.keys()], workspaces: workspaces.map((item) => item.id) }));
