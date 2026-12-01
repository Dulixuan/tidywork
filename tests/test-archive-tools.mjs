import assert from "node:assert/strict";
import { createArchiveTools, handleArchiveApi } from "../dsh-plugin/plugin/lib/archive.js";

const calls = [];
const drafts = [];
const runEngine = async (cmd) => {
  calls.push(cmd);
  const command = cmd[0];
  const payload = command === "archive-preview"
    ? { success: true, preview_token: "preview-test", markdown: "预览 2 封" }
    : command === "archive-detail"
      ? { success: true, item: { id: "mail-1" }, markdown: "邮件详情" }
      : { success: true, markdown: "OK" };
  return { ok: true, text: JSON.stringify(payload) };
};
const writeDraft = async (kind, raw) => { drafts.push({ kind, raw }); return {}; };
const tools = createArchiveTools({ runEngine, writeDraft });
assert.equal(tools.length, 8);
assert.deepEqual(tools.map((x) => x.name), [
  "tidywork_open_archive_panel",
  "tidywork_archive_preview",
  "tidywork_archive_run",
  "tidywork_archive_job",
  "tidywork_archive_list_spaces",
  "tidywork_archive_search",
  "tidywork_archive_detail",
  "tidywork_archive_open_item"
]);
const preview = tools.find((x) => x.name === "tidywork_archive_preview");
const result = await preview.execute({ raw_text: "把近7天邮件归档到「年度·2026」" });
assert.equal(result.ok, true);
assert.equal(result.data.preview_token, "preview-test");
assert.ok(calls[0].includes("archive-preview"));
const run = tools.find((x) => x.name === "tidywork_archive_run");
const before = calls.length;
const rejected = await run.execute({ preview_token: "preview-test", confirmed: false });
assert.equal(rejected.ok, false);
assert.equal(calls.length, before);
const accepted = await run.execute({ preview_token: "preview-test", confirmed: true, space: "客户·乙" });
assert.equal(accepted.ok, true);
assert.ok(calls.at(-1).includes("preview-test"));
assert.ok(calls.at(-1).includes("--space"));
assert.ok(calls.at(-1).includes("客户·乙"));
const open = tools.find((x) => x.name === "tidywork_archive_open_item");
await open.execute({ item_id: "mail-1" });
assert.deepEqual(drafts.at(-1), { kind: "archive", raw: "mail-1" });

const apiCallsBeforeReject = calls.length;
let httpStatus = 0;
let httpPayload = null;
const apiDeps = {
  runEngine,
  readBody: async () => JSON.stringify({ preview_token: "preview-test", confirmed: false }),
  sendJson: (_res, status, payload) => { httpStatus = status; httpPayload = payload; }
};
const handled = await handleArchiveApi(
  { method: "POST" }, {}, new URL("http://localhost/tidywork-api/archive/run"), apiDeps
);
assert.equal(handled, true);
assert.equal(httpStatus, 400);
assert.equal(httpPayload.ok, false);
assert.equal(calls.length, apiCallsBeforeReject);

const apiCallsBeforeSpace = calls.length;
let spaceStatus = 0;
let spacePayload = null;
const spaceDeps = {
  runEngine,
  readBody: async () => JSON.stringify({ preview_token: "preview-test", confirmed: true }),
  sendJson: (_res, status, payload) => { spaceStatus = status; spacePayload = payload; }
};
const handledSpace = await handleArchiveApi(
  { method: "POST" }, {}, new URL("http://localhost/tidywork-api/archive/run"), spaceDeps
);
assert.equal(handledSpace, true);
assert.equal(spaceStatus, 400);
assert.equal(spacePayload.ok, false);
assert.equal(calls.length, apiCallsBeforeSpace);

const apiCallsBeforeCancel = calls.length;
let cancelStatus = 0;
const cancelDeps = {
  runEngine,
  readBody: async () => JSON.stringify({ preview_token: "preview-test" }),
  sendJson: (_res, status) => { cancelStatus = status; }
};
const handledCancel = await handleArchiveApi(
  { method: "POST" }, {}, new URL("http://localhost/tidywork-api/archive/preview/cancel"), cancelDeps
);
assert.equal(handledCancel, true);
assert.equal(cancelStatus, 200);
assert.equal(calls.length, apiCallsBeforeCancel + 1);
assert.ok(calls.at(-1).includes("archive-preview-cancel"));
assert.ok(calls.at(-1).includes("preview-test"));

const apiCallsBeforeCancelMissing = calls.length;
let cancelMissingStatus = 0;
const cancelMissingDeps = {
  runEngine,
  readBody: async () => JSON.stringify({}),
  sendJson: (_res, status) => { cancelMissingStatus = status; }
};
const handledCancelMissing = await handleArchiveApi(
  { method: "POST" }, {}, new URL("http://localhost/tidywork-api/archive/preview/cancel"), cancelMissingDeps
);
assert.equal(handledCancelMissing, true);
assert.equal(cancelMissingStatus, 400);
assert.equal(calls.length, apiCallsBeforeCancelMissing);

console.log("archive tool contract: 8 tools, confirmation gate, final space passthrough/400, preview cancel, preview and navigation OK");
