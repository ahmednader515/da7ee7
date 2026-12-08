/* eslint-disable @typescript-eslint/no-require-imports -- Node test harness loads transpiled server modules. */
// node --test scripts/test-activation-codes.cjs
// Runs production SQL against an isolated PostgreSQL engine; never connects to Neon.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { PGlite } = require("@electric-sql/pglite");

function databaseModules(pg) {
  const sql = (strings, ...values) => {
    const query = { text: strings.reduce((s, part, i) => s + (i ? `$${i}` : "") + part, ""), values };
    return { ...query, then: (resolve, reject) => pg.query(query.text, values).then(r => r.rows).then(resolve, reject) };
  };
  sql.transaction = queries => pg.transaction(async tx => {
    const rows = [];
    for (const q of queries) rows.push((await tx.query(q.text, q.values)).rows);
    return rows;
  });
  const modules = {};
  function load(file, overrides = {}) {
    const loadedModule = { exports: {} };
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mockedRequire = name => {
      if (name in overrides) return overrides[name];
      if (name === "dotenv/config") return {};
      if (name === "@neondatabase/serverless") return { neon: () => sql };
      if (name === "./copyright-code") return { generateCopyrightCodeCandidate: () => "unused" };
      if (name === "./db" || name === "@/lib/db") return modules.db;
      return require(name);
    };
    vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: mockedRequire, process: { env: { DATABASE_URL: "postgres://isolated-test" } }, Error, URL, console });
    return loadedModule.exports;
  }
  modules.db = load("lib/db.ts");
  return { db: modules.db, content: load("lib/course-content.ts"), load };
}

test("activation code lifecycle and course editing", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(fs.readFileSync(path.join(__dirname, "init-neon-database.sql"), "utf8"));
  await pg.exec('ALTER TABLE "Lesson" ADD COLUMN accepts_homework BOOLEAN NOT NULL DEFAULT false; ALTER TABLE "ActivationCode" DROP COLUMN scope;');
  const { db, content, load } = databaseModules(pg);
  const query = async (sql, args = []) => (await pg.query(sql, args)).rows;
  async function seed() {
    await pg.exec(`TRUNCATE "User", "Course" CASCADE;
      INSERT INTO "User" (id, email, password_hash, name) VALUES ('s1','s1@test','hash','Student 1'), ('s2','s2@test','hash','Student 2');
      INSERT INTO "Course" (id,title,slug,description,is_published,price) VALUES ('c1','Course','course','Description',true,100),('c2','Other','other','Description',true,100);
      INSERT INTO "Lesson" (id,course_id,title,slug) VALUES ('l1','c1','Lesson 1','lesson-1'),('l2','c1','Lesson 2','lesson-2'),('other','c2','Other','other');
      INSERT INTO "Quiz" (id,course_id,title) VALUES ('q1','c1','Quiz 1'),('other-q','c2','Other quiz');
      INSERT INTO "Question" (id,quiz_id,type,question_text) VALUES ('qt1','q1','MULTIPLE_CHOICE','Question');
      INSERT INTO "QuestionOption" (id,question_id,text,is_correct) VALUES ('o1','qt1','Answer',true);`);
  }
  const lessons = [{ id: "l1", title: "Updated lesson", content: "New content" }, { id: "l2", title: "Lesson 2" }];
  const quizzes = [{ id: "q1", title: "Updated quiz", questions: [{ id: "qt1", type: "MULTIPLE_CHOICE", questionText: "Updated question", options: [{ id: "o1", text: "Updated answer", isCorrect: true }] }] }];

  await t.test("legacy scope migration preserves full, lesson-only and quiz-only codes and is idempotent", async () => {
    await seed();
    await pg.exec(`INSERT INTO "ActivationCode" (id,course_id,code) VALUES ('full','c1','FULL'),('lesson','c1','LESSON'),('quiz','c1','QUIZ');
      INSERT INTO "ActivationCodeLesson" VALUES ('lesson','l1'); INSERT INTO "ActivationCodeQuiz" VALUES ('quiz','q1');`);
    await db.ensureActivationCodeScope();
    assert.deepEqual(await query('SELECT id,scope FROM "ActivationCode" ORDER BY id'), [{ id: "full", scope: "full" }, { id: "lesson", scope: "partial" }, { id: "quiz", scope: "partial" }]);
    await pg.exec(fs.readFileSync(path.join(__dirname, "add-activation-code-scope.sql"), "utf8"));
    assert.equal((await query('SELECT scope FROM "ActivationCode" WHERE id=\'lesson\''))[0].scope, "partial");
  });

  await t.test("full code keeps enrollment and sees added content after repeated edits", async () => {
    await seed();
    const [code] = await db.createActivationCodes("c1", 1);
    const found = await db.getActivationCodeByCode(`  ${code.code.toLowerCase()}  `);
    assert.equal(found.id, code.id);
    assert.equal((await db.redeemActivationCode(code.id, "s1")).scope, "full");
    await content.saveCourseContent("c1", [...lessons, { title: "New lesson" }], [...quizzes, { title: "New quiz", questions: [] }]);
    assert.ok(await db.getEnrollment("s1", "c1"));
    assert.equal(await db.hasFullCourseAccessAsStudent("s1", "c1"), true);
    assert.equal((await query('SELECT id FROM "Lesson" WHERE course_id=\'c1\'' )).length, 3);
    assert.equal((await query('SELECT id FROM "Quiz" WHERE course_id=\'c1\'' )).length, 2);
    await content.saveCourseContent("c1", undefined, undefined);
    assert.equal((await query('SELECT content FROM "Lesson" WHERE id=\'l1\''))[0].content, "New content");
    assert.equal((await db.getAccessibleCoursesForUser("s1"))[0].id, "c1");
  });

  for (const [label, lessonIds, quizIds] of [["lesson", ["l1"], []], ["quiz", [], ["q1"]], ["mixed", ["l1"], ["q1"]]]) {
    await t.test(`${label} scope survives editing, reordering, additions, and unused-code redemption`, async () => {
      await seed();
      const codes = await db.createActivationCodes("c1", 2, lessonIds, quizIds);
      await db.redeemActivationCode(codes[0].id, "s1");
      await content.saveCourseContent("c1", [...lessons].reverse().concat({ title: "New lesson" }), quizzes, [{ type: "quiz", index: 0 }, { type: "lesson", index: 0 }]);
      assert.equal((await db.redeemActivationCode(codes[1].id, "s2")).scope, "partial");
      for (const student of ["s1", "s2"]) {
        assert.deepEqual(Array.from(await db.getAllowedLessonIdsForUserCourse(student, "c1")), lessonIds);
        assert.deepEqual(Array.from(await db.getAllowedQuizIdsForUserCourse(student, "c1")), quizIds);
        assert.equal(await db.getEnrollment(student, "c1"), null);
        assert.equal((await db.getAccessibleCoursesForUser(student))[0].id, "c1");
      }
      assert.equal((await query('SELECT id FROM "Question"'))[0].id, "qt1");
      assert.equal((await query('SELECT id FROM "QuestionOption"'))[0].id, "o1");
    });
  }

  await t.test("restricted grants accumulate and can upgrade to full access", async () => {
    await seed();
    const [lesson] = await db.createActivationCodes("c1", 1, ["l1"]);
    const [quiz] = await db.createActivationCodes("c1", 1, [], ["q1"]);
    await db.redeemActivationCode(lesson.id, "s1");
    await db.redeemActivationCode(quiz.id, "s1");
    assert.equal(await db.hasPartialCourseAccess("s1", "c1"), true);
    const [full] = await db.createActivationCodes("c1", 1);
    await db.redeemActivationCode(full.id, "s1");
    assert.ok(await db.getEnrollment("s1", "c1"));
    const [spare] = await db.createActivationCodes("c1", 1);
    assert.equal(await db.redeemActivationCode(spare.id, "s1"), null);
    assert.ok(await db.getActivationCodeByCode(spare.code));
  });

  await t.test("deleting all scoped content never upgrades a restricted code or removes its redeemed course", async () => {
    await seed();
    const codes = await db.createActivationCodes("c1", 2, ["l1"], ["q1"]);
    await db.redeemActivationCode(codes[0].id, "s1");
    await content.saveCourseContent("c1", [], []);
    assert.equal(await db.redeemActivationCode(codes[1].id, "s2"), null);
    assert.ok(await db.getActivationCodeByCode(codes[1].code));
    assert.equal(await db.getEnrollment("s1", "c1"), null);
    assert.equal((await db.getAccessibleCoursesForUser("s1"))[0].id, "c1");
    assert.ok((await db.listActivationCodes()).every(c => c.scope === "partial"));
  });

  await t.test("duplicate/concurrent redemption has one winner", async () => {
    await seed();
    const [code] = await db.createActivationCodes("c1", 1);
    const results = await Promise.all([db.redeemActivationCode(code.id, "s1"), db.redeemActivationCode(code.id, "s2")]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await query('SELECT * FROM "Enrollment"')).length, 1);
    assert.equal(await db.getActivationCodeByCode(code.code), null);
    assert.equal(await db.redeemActivationCode(code.id, "s1"), null);
    assert.equal(await db.getActivationCodeByCode("INVALID"), null);
  });

  await t.test("concurrent full codes for one student consume only one code", async () => {
    await seed();
    const codes = await db.createActivationCodes("c1", 2);
    const results = await Promise.all(codes.map(c => db.redeemActivationCode(c.id, "s1")));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await db.listActivationCodes()).filter(c => c.usedAt).length, 1);
  });

  await t.test("enrollment failure rolls back code claim", async () => {
    await seed();
    const [code] = await db.createActivationCodes("c1", 1);
    await pg.exec(`ALTER TABLE "Enrollment" ADD CONSTRAINT test_failure CHECK (user_id <> 's1');`);
    try { await assert.rejects(() => db.redeemActivationCode(code.id, "s1")); }
    finally { await pg.exec('ALTER TABLE "Enrollment" DROP CONSTRAINT test_failure'); }
    assert.ok(await db.getActivationCodeByCode(code.code));
    assert.ok(await db.redeemActivationCode(code.id, "s2"));
  });

  await t.test("rejects foreign/missing content and invalid batch counts without creating codes", async () => {
    await seed();
    for (const args of [["c1", 1, ["other"]], ["c1", 1, [], ["other-q"]], ["c1", 1, ["missing"]], ["missing", 1], ["c1", 1.5], ["c1", 0], ["c1", 501]]) {
      await assert.rejects(() => db.createActivationCodes(...args));
    }
    assert.equal((await db.listActivationCodes()).length, 0);
    const codes = await db.createActivationCodes("c1", 3, ["l1", "l1"], ["q1", "q1"]);
    assert.equal(new Set(codes.map(c => c.code)).size, 3);
    assert.ok((await db.listActivationCodes()).every(c => c.lessonCount === 1 && c.quizCount === 1));
  });

  await t.test("invalid content identities and failed edits preserve existing access and content", async () => {
    await seed();
    const [code] = await db.createActivationCodes("c1", 1, ["l1"]);
    await db.redeemActivationCode(code.id, "s1");
    await assert.rejects(() => content.saveCourseContent("c1", [{ id: "other", title: "Hijack" }], []));
    await assert.rejects(() => content.saveCourseContent("c1", [lessons[0], lessons[0]], []));
    await pg.exec(`ALTER TABLE "Lesson" ADD CONSTRAINT test_edit_failure CHECK (title <> 'fail');`);
    try { await assert.rejects(() => content.saveCourseContent("c1", [{ id: "l1", title: "fail" }], [], undefined, { title: "Should roll back", description: "Changed" })); }
    finally { await pg.exec('ALTER TABLE "Lesson" DROP CONSTRAINT test_edit_failure'); }
    assert.deepEqual(Array.from(await db.getAllowedLessonIdsForUserCourse("s1", "c1")), ["l1"]);
    assert.equal((await query('SELECT title FROM "Lesson" WHERE id=\'l1\''))[0].title, "Lesson 1");
    assert.equal((await query('SELECT id FROM "Lesson" WHERE course_id=\'c1\'' )).length, 2);
    assert.equal((await query('SELECT title FROM "Course" WHERE id=\'c1\''))[0].title, "Course");
  });

  await t.test("failed scoped-code creation rolls back the entire batch", async () => {
    await seed();
    await pg.exec(`ALTER TABLE "ActivationCodeQuiz" ADD CONSTRAINT test_scope_failure CHECK (quiz_id <> 'q1');`);
    try { await assert.rejects(() => db.createActivationCodes("c1", 3, ["l1"], ["q1"])); }
    finally { await pg.exec('ALTER TABLE "ActivationCodeQuiz" DROP CONSTRAINT test_scope_failure'); }
    assert.equal((await db.listActivationCodes()).length, 0);
    assert.equal((await query('SELECT * FROM "ActivationCodeLesson"')).length, 0);
  });

  await t.test("retries a generated code collision without leaving a partial batch", async () => {
    await seed();
    await pg.exec(`INSERT INTO "ActivationCode" (id,course_id,code,scope) VALUES ('existing','c1','AAAAAAAAAA','full');`);
    let draws = 0;
    const collisionDb = load("lib/db.ts", { "node:crypto": { randomInt: () => draws++ < 10 ? 0 : 1 } });
    const codes = await collisionDb.createActivationCodes("c1", 1, ["l1"]);
    assert.equal(codes[0].code, "BBBBBBBBBB");
    assert.equal((await db.listActivationCodes()).length, 2);
    assert.equal((await query('SELECT * FROM "ActivationCodeLesson"')).length, 1);
  });

  await t.test("dashboard APIs enforce teacher ownership and return stable IDs for course edits", async () => {
    await seed();
    await pg.exec(`UPDATE "Course" SET created_by_id = CASE WHEN id = 'c1' THEN 's1' ELSE 's2' END;`);
    const overrides = role => ({
      "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
      "next-auth": { getServerSession: async () => role ? { user: { id: "s1", role } } : null },
      "@/lib/auth": { authOptions: {} },
      "@/lib/permissions": load("lib/permissions.ts"),
      "@/lib/course-content": content,
    });
    const route = role => load("app/api/dashboard/codes/route.ts", overrides(role));
    const request = body => ({ json: async () => body });
    for (const role of [null, "STUDENT"]) {
      assert.equal((await route(role).POST(request({ courseId: "c1" }))).status, 403);
      assert.equal((await route(role).DELETE(request({ ids: ["x"] }))).status, 403);
      assert.equal((await route(role).GET({ url: "https://test/api" })).status, 403);
    }
    for (const body of [null, {}, { courseId: 1 }, { courseId: "c1", count: 1.5 }, { courseId: "c1", lessonIds: [123] }]) {
      assert.equal((await route("ADMIN").POST(request(body))).status, 400);
    }
    assert.equal((await route("TEACHER").POST(request({ courseId: "c2" }))).status, 403);
    assert.equal((await route("ADMIN").POST(request({ courseId: "c1", lessonIds: ["other"] }))).status, 400);
    const created = await route("TEACHER").POST(request({ courseId: "c1", count: 2, quizIds: ["q1"] }));
    assert.equal(created.status, 200);
    const own = (await created.json()).created;
    const [foreign] = await db.createActivationCodes("c2", 1);
    assert.equal((await route("TEACHER").DELETE(request({ ids: [foreign.id] }))).status, 403);
    const listed = await (await route("TEACHER").GET({ url: "https://test/api" })).json();
    assert.ok(listed.every(c => c.courseId === "c1"));
    await db.redeemActivationCode(own[0].id, "s2");
    const deleted = await route("ADMIN").DELETE(request({ ids: own.map(c => c.id) }));
    assert.equal((await deleted.json()).deleted, 1);
    const courseRoute = load("app/api/dashboard/courses/[id]/route.ts", overrides("ADMIN"));
    const params = { params: Promise.resolve({ id: "c1" }) };
    const edit = await (await courseRoute.GET({}, params)).json();
    assert.equal(edit.lessons[0].id, "l1");
    assert.equal(edit.quizzes[0].id, "q1");
    assert.equal(edit.quizzes[0].questions[0].id, "qt1");
    assert.equal(edit.quizzes[0].questions[0].options[0].id, "o1");
    assert.equal((await courseRoute.PUT(request({ title: "Updated", description: "Updated", lessons, quizzes }), params)).status, 200);
    assert.deepEqual(Array.from(await db.getAllowedQuizIdsForUserCourse("s2", "c1")), ["q1"]);
    assert.equal((await courseRoute.PUT(request({ title: "Invalid", description: "Updated", lessons: [{ id: "other", title: "Hijack" }] }), params)).status, 400);
    assert.equal((await query('SELECT title FROM "Course" WHERE id=\'c1\''))[0].title, "Updated");
  });

  await t.test("cleanup deletes unused codes while preserving redeemed access", async () => {
    await seed();
    const codes = await db.createActivationCodes("c1", 2, ["l1"]);
    await db.redeemActivationCode(codes[0].id, "s1");
    assert.equal(await db.deleteActivationCodes(codes.map(c => c.id)), 1);
    assert.deepEqual(Array.from(await db.getAllowedLessonIdsForUserCourse("s1", "c1")), ["l1"]);
    assert.equal((await db.listActivationCodes()).length, 1);
  });

  await t.test("redemption API rejects invalid input and nonstudents, reports full/partial scope", async () => {
    await seed();
    function route(role) {
      return load("app/api/activate-code/route.ts", {
        "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
        "next-auth": { getServerSession: async () => role ? { user: { id: "s1", role } } : null },
        "@/lib/auth": { authOptions: {} },
      }).POST;
    }
    for (const role of [null, "ADMIN", "TEACHER"]) assert.equal((await route(role)({ json: async () => ({ code: "x" }) })).status, 403);
    const post = route("STUDENT");
    for (const body of [null, [], {}, { code: 123 }, { code: " " }]) assert.equal((await post({ json: async () => body })).status, 400);
    assert.equal((await post({ json: async () => { throw new SyntaxError(); } })).status, 400);
    assert.equal((await post({ json: async () => ({ code: "INVALID" }) })).status, 404);
    const [code] = await db.createActivationCodes("c1", 1, ["l1"]);
    assert.equal((await (await post({ json: async () => ({ code: code.code }) })).json()).scope, "partial");
    const [full] = await db.createActivationCodes("c1", 1);
    assert.equal((await (await post({ json: async () => ({ code: full.code }) })).json()).scope, "full");
  });
});
