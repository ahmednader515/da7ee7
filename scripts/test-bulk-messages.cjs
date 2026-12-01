// Run with: node --test scripts/test-bulk-messages.cjs
// The route runs with mocked authentication/database; no real messages are sent.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const ts = require("typescript");

function loadRoute(role = "ADMIN", send = async (_staff, _teacher, ids) => ids.length) {
  const calls = [];
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, "../app/api/messages/bulk/route.ts"), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText;
  const mockedRequire = (name) => {
    if (name === "next/server") return { NextResponse: { json: (body, init) => Response.json(body, init) } };
    if (name === "next-auth") return { getServerSession: async () => role ? { user: { id: "staff", role } } : null };
    if (name === "@/lib/auth") return { authOptions: {} };
    if (name === "@/lib/db") return { sendBulkTextMessage: async (...args) => { calls.push(args); return send(...args); } };
    return require(name);
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: mockedRequire, console: { error() {} } });
  return {
    calls,
    post: (body) => module.exports.POST({ json: async () => body }),
    malformed: () => module.exports.POST({ json: async () => { throw new SyntaxError(); } }),
  };
}

test("requires a staff session before accessing the database", async () => {
  for (const role of [null, "STUDENT", "OTHER"]) {
    const route = loadRoute(role);
    assert.equal((await route.post({ studentIds: ["s1"], content: "Hello" })).status, 403);
    assert.equal(route.calls.length, 0);
  }
});

test("rejects malformed JSON and invalid recipients/message before sending", async () => {
  const route = loadRoute();
  assert.equal((await route.malformed()).status, 400);
  for (const body of [null, {}, { studentIds: [], content: "Hello" },
    { studentIds: [1], content: "Hello" }, { studentIds: [" "], content: "Hello" },
    { studentIds: ["s1"], content: "  " }, { studentIds: ["s1"], content: "x".repeat(10001) },
    { studentIds: Array.from({ length: 501 }, (_, i) => `s${i}`), content: "Hello" }]) {
    assert.equal((await route.post(body)).status, 400);
  }
  assert.equal(route.calls.length, 0);
});

test("deduplicates recipients and trims text for admins and assistants", async () => {
  for (const role of ["ADMIN", "ASSISTANT_ADMIN"]) {
    const route = loadRoute(role);
    const response = await route.post({ studentIds: ["s1", " s1 ", "s2"], content: " Hello " });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { sentCount: 2 });
    const [staffId, teacherId, ids, content] = route.calls[0];
    assert.equal(staffId, "staff");
    assert.equal(teacherId, null);
    assert.deepEqual(Array.from(ids), ["s1", "s2"]);
    assert.equal(content, "Hello");
  }
});

test("passes teacher scope to recipient validation", async () => {
  const route = loadRoute("TEACHER");
  assert.equal((await route.post({ studentIds: ["s1"], content: "Hello" })).status, 200);
  assert.equal(route.calls[0][1], "staff");
});

test("does not report success when recipients are unavailable", async () => {
  const route = loadRoute("TEACHER", async () => 0);
  assert.equal((await route.post({ studentIds: ["outside-course"], content: "Hello" })).status, 403);
});

test("returns a recoverable error on database failure", async () => {
  const route = loadRoute("ADMIN", async () => { throw new Error("Database unavailable"); });
  const response = await route.post({ studentIds: ["s1"], content: "Hello" });
  assert.equal(response.status, 500);
  assert.equal(typeof (await response.json()).error, "string");
});
