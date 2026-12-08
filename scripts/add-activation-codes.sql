-- جدول أكواد التفعيل المجانية للدورات
-- تشغيله مرة واحدة من لوحة Neon: SQL Editor

CREATE TABLE IF NOT EXISTS "ActivationCode" (
  id               TEXT PRIMARY KEY,
  course_id        TEXT NOT NULL REFERENCES "Course"(id) ON DELETE CASCADE,
  code             TEXT NOT NULL UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  used_at          TIMESTAMPTZ,
  used_by_user_id  TEXT REFERENCES "User"(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS "ActivationCode_course_id_idx" ON "ActivationCode"(course_id);
CREATE INDEX IF NOT EXISTS "ActivationCode_code_idx" ON "ActivationCode"(code);
CREATE INDEX IF NOT EXISTS "ActivationCode_created_at_idx" ON "ActivationCode"(created_at);

-- ربط كود التفعيل بحصص محددة داخل الكورس (اختياري)
-- إذا كان للكود صفوف هنا => الكود يفتح الحصص المحددة فقط (بدون تسجيل كامل في الدورة)
CREATE TABLE IF NOT EXISTS "ActivationCodeLesson" (
  activation_code_id TEXT NOT NULL REFERENCES "ActivationCode"(id) ON DELETE CASCADE,
  lesson_id          TEXT NOT NULL REFERENCES "Lesson"(id) ON DELETE CASCADE,
  PRIMARY KEY (activation_code_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS "ActivationCodeLesson_code_idx" ON "ActivationCodeLesson"(activation_code_id);
CREATE INDEX IF NOT EXISTS "ActivationCodeLesson_lesson_idx" ON "ActivationCodeLesson"(lesson_id);

-- ربط كود التفعيل باختبارات محددة داخل الكورس (اختياري)
CREATE TABLE IF NOT EXISTS "ActivationCodeQuiz" (
  activation_code_id TEXT NOT NULL REFERENCES "ActivationCode"(id) ON DELETE CASCADE,
  quiz_id            TEXT NOT NULL REFERENCES "Quiz"(id) ON DELETE CASCADE,
  PRIMARY KEY (activation_code_id, quiz_id)
);

CREATE INDEX IF NOT EXISTS "ActivationCodeQuiz_code_idx" ON "ActivationCodeQuiz"(activation_code_id);
CREATE INDEX IF NOT EXISTS "ActivationCodeQuiz_quiz_idx" ON "ActivationCodeQuiz"(quiz_id);

-- Safe to rerun. Scope must survive deletion of selected lessons/quizzes.
BEGIN;
ALTER TABLE "ActivationCode" ADD COLUMN IF NOT EXISTS scope TEXT CHECK (scope IN ('full', 'partial'));
UPDATE "ActivationCode" ac
SET scope = CASE WHEN
  EXISTS (SELECT 1 FROM "ActivationCodeLesson" l WHERE l.activation_code_id = ac.id)
  OR EXISTS (SELECT 1 FROM "ActivationCodeQuiz" q WHERE q.activation_code_id = ac.id)
  THEN 'partial' ELSE 'full' END
WHERE scope IS NULL;
ALTER TABLE "ActivationCode" ALTER COLUMN scope SET DEFAULT 'full', ALTER COLUMN scope SET NOT NULL;
COMMIT;
