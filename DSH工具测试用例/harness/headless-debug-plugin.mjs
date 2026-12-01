import { writeFileSync } from "node:fs";

export const name = "tidywork-headless-debug";
export async function apply(ctx) {
  const startup = ctx.get("headlessStartup");
  writeFileSync(process.env.TIDYWORK_DEBUG_OUT, JSON.stringify({
    agents: Boolean(ctx.get("agents")),
    agentDefaultModel: Boolean(ctx.get("agentDefaultModel")),
    sessions: Boolean(ctx.get("sessions")),
    startup: startup ? {
      hasTask: typeof startup.task === "string",
      taskLength: typeof startup.task === "string" ? startup.task.length : null,
      json: startup.json,
      permissionMode: startup.permissionMode
    } : null,
    argv: process.argv.slice(2)
  }, null, 2), "utf8");
}
