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
