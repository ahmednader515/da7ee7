import { randomUUID } from "node:crypto";
import { sql, ensureActivationCodeScope } from "./db";

type OptionInput = { id?: string; text: string; isCorrect: boolean };
type QuestionInput = { id?: string; type: "MULTIPLE_CHOICE" | "ESSAY" | "TRUE_FALSE"; questionText: string; options?: OptionInput[] };
export type LessonInput = { id?: string; title: string; titleAr?: string; videoUrl?: string; content?: string; pdfUrl?: string; acceptsHomework?: boolean };
export type QuizInput = { id?: string; title: string; timeLimitMinutes?: number | null; questions: QuestionInput[] };
export type ContentOrderEntry = { type: "lesson" | "quiz"; index: number };
type CourseDetails = {
  title: string; description: string; shortDesc?: string; imageUrl?: string;
  price?: number; isPublished?: boolean; maxQuizAttempts?: number | null;
  categoryId?: string | null; acceptsHomework?: boolean;
};

/** Validate identities before saving, then update retained content in place. */
export async function saveCourseContent(courseId: string, lessons?: LessonInput[], quizzes?: QuizInput[], contentOrder?: ContentOrderEntry[], details?: CourseDetails) {
  await ensureActivationCodeScope();
  const [oldLessons, oldQuizzes, oldQuestions, oldOptions] = await Promise.all([
    sql`SELECT id FROM "Lesson" WHERE course_id = ${courseId}`,
    sql`SELECT id FROM "Quiz" WHERE course_id = ${courseId}`,
    sql`SELECT q.id, q.quiz_id FROM "Question" q JOIN "Quiz" z ON z.id = q.quiz_id WHERE z.course_id = ${courseId}`,
    sql`SELECT o.id, o.question_id FROM "QuestionOption" o JOIN "Question" q ON q.id = o.question_id JOIN "Quiz" z ON z.id = q.quiz_id WHERE z.course_id = ${courseId}`,
  ]);
  const validate = (items: { id?: string }[], rows: Record<string, unknown>[], parentKey?: string, parentId?: string) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (item.id !== undefined && (typeof item.id !== "string" || seen.has(item.id) || !rows.some(r => r.id === item.id && (!parentKey || r[parentKey] === parentId)))) {
        throw new Error("INVALID_CONTENT_ID");
      }
      if (item.id) seen.add(item.id);
    }
  };
  if (lessons) validate(lessons, oldLessons);
  if (quizzes) {
    validate(quizzes, oldQuizzes);
    for (const quiz of quizzes) {
      validate(quiz.questions, oldQuestions, "quiz_id", quiz.id);
      for (const question of quiz.questions) validate(question.options ?? [], oldOptions, "question_id", question.id);
    }
  }
  const queries = [
    sql`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`,
    // Keep the compatibility behavior of createLesson/createQuiz on older installs.
    sql`ALTER TABLE "Lesson" ADD COLUMN IF NOT EXISTS accepts_homework BOOLEAN NOT NULL DEFAULT false`,
    sql`ALTER TABLE "Quiz" ADD COLUMN IF NOT EXISTS time_limit_minutes INT`,
  ];
  if (details) {
    queries.push(sql`ALTER TABLE "Course" ADD COLUMN IF NOT EXISTS accepts_homework BOOLEAN NOT NULL DEFAULT false`);
    queries.push(sql`UPDATE "Course" SET
      title = ${details.title}, title_ar = ${details.title}, description = ${details.description},
      short_desc = ${details.shortDesc?.trim() || null}, image_url = ${details.imageUrl?.trim() || null},
      price = COALESCE(${details.price ?? null}, price),
      is_published = COALESCE(${details.isPublished ?? null}, is_published),
      max_quiz_attempts = CASE WHEN ${details.maxQuizAttempts !== undefined} THEN ${details.maxQuizAttempts ?? null} ELSE max_quiz_attempts END,
      category_id = CASE WHEN ${details.categoryId !== undefined} THEN ${details.categoryId ?? null} ELSE category_id END,
      accepts_homework = COALESCE(${details.acceptsHomework ?? null}, accepts_homework), updated_at = NOW()
      WHERE id = ${courseId}`);
  }
  const order = (type: "lesson" | "quiz", index: number) => {
    const position = contentOrder?.findIndex(e => e.type === type && e.index === index) ?? -1;
    return position >= 0 ? position : type === "lesson" ? index : (lessons?.length ?? oldLessons.length) + index;
  };
  if (lessons) {
    const ids = lessons.map(l => l.id ?? randomUUID());
    // Delete only explicitly removed rows. Their code scope remains partial even if empty.
    queries.push(sql`DELETE FROM "Lesson" WHERE course_id = ${courseId} AND NOT (id = ANY(${ids}::text[]))`);
    lessons.forEach((l, i) => {
      const title = l.title?.trim() || `حصة ${i + 1}`;
      if (l.id) {
        queries.push(sql`UPDATE "Lesson" SET title = ${title}, title_ar = ${l.titleAr?.trim() || null}, content = ${l.content?.trim() || null}, video_url = ${l.videoUrl?.trim() || null}, pdf_url = ${l.pdfUrl?.trim() || null}, accepts_homework = ${!!l.acceptsHomework}, "order" = ${order("lesson", i)}, updated_at = NOW() WHERE id = ${l.id} AND course_id = ${courseId}`);
      } else {
        queries.push(sql`INSERT INTO "Lesson" (id, course_id, title, title_ar, slug, content, video_url, pdf_url, accepts_homework, "order") VALUES (${ids[i]}, ${courseId}, ${title}, ${l.titleAr?.trim() || null}, ${`lesson-${ids[i]}`}, ${l.content?.trim() || null}, ${l.videoUrl?.trim() || null}, ${l.pdfUrl?.trim() || null}, ${!!l.acceptsHomework}, ${order("lesson", i)})`);
      }
    });
  }
  if (quizzes) {
    const ids = quizzes.map(q => q.id ?? randomUUID());
    queries.push(sql`DELETE FROM "Quiz" WHERE course_id = ${courseId} AND NOT (id = ANY(${ids}::text[]))`);
    quizzes.forEach((q, i) => {
      const quizId = ids[i];
      const title = q.title?.trim() || `اختبار ${i + 1}`;
      const mins = typeof q.timeLimitMinutes === "number" && Number.isFinite(q.timeLimitMinutes) && q.timeLimitMinutes >= 1 ? q.timeLimitMinutes : null;
      if (q.id) queries.push(sql`UPDATE "Quiz" SET title = ${title}, "order" = ${order("quiz", i)}, time_limit_minutes = ${mins}, updated_at = NOW() WHERE id = ${quizId} AND course_id = ${courseId}`);
      else queries.push(sql`INSERT INTO "Quiz" (id, course_id, title, "order", time_limit_minutes) VALUES (${quizId}, ${courseId}, ${title}, ${order("quiz", i)}, ${mins})`);
      const questionIds = q.questions.map(qt => qt.id ?? randomUUID());
      queries.push(sql`DELETE FROM "Question" WHERE quiz_id = ${quizId} AND NOT (id = ANY(${questionIds}::text[]))`);
      q.questions.forEach((qt, j) => {
        const questionId = questionIds[j];
        if (qt.id) queries.push(sql`UPDATE "Question" SET type = ${qt.type}, question_text = ${qt.questionText.trim()}, "order" = ${j + 1}, updated_at = NOW() WHERE id = ${questionId} AND quiz_id = ${quizId}`);
        else queries.push(sql`INSERT INTO "Question" (id, quiz_id, type, question_text, "order") VALUES (${questionId}, ${quizId}, ${qt.type}, ${qt.questionText.trim()}, ${j + 1})`);
        const options = qt.type === "ESSAY" ? [] : qt.options ?? [];
        const optionIds = options.map(o => o.id ?? randomUUID());
        queries.push(sql`DELETE FROM "QuestionOption" WHERE question_id = ${questionId} AND NOT (id = ANY(${optionIds}::text[]))`);
        options.forEach((o, k) => {
          if (o.id) queries.push(sql`UPDATE "QuestionOption" SET text = ${o.text.trim()}, is_correct = ${!!o.isCorrect}, updated_at = NOW() WHERE id = ${o.id} AND question_id = ${questionId}`);
          else queries.push(sql`INSERT INTO "QuestionOption" (id, question_id, text, is_correct) VALUES (${optionIds[k]}, ${questionId}, ${o.text.trim()}, ${!!o.isCorrect})`);
        });
      });
    });
  }
  await sql.transaction(queries);
}
