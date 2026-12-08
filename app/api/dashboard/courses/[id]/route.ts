import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { canManageCourse } from "@/lib/permissions";
import {
  getCourseById,
  getCourseForEdit,
  deleteCourse,
  findCategoryByNameForDashboard,
  createCategory,
  categoryIsManageableOnDashboard,
} from "@/lib/db";

import { saveCourseContent } from "@/lib/course-content";
import { z } from "zod";

const courseUpdateSchema = z.object({
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  shortDesc: z.string().optional(),
  imageUrl: z.string().optional(),
  price: z.number().finite().min(0).optional(),
  isPublished: z.boolean().optional(),
  maxQuizAttempts: z.number().int().min(1).nullable().optional(),
  categoryId: z.string().nullable().optional(),
  categoryName: z.string().optional(),
  acceptsHomework: z.boolean().optional(),
  lessons: z.array(z.object({
    id: z.string().min(1).optional(), title: z.string(), titleAr: z.string().optional(),
    videoUrl: z.string().optional(), content: z.string().optional(), pdfUrl: z.string().optional(), acceptsHomework: z.boolean().optional(),
  })).optional(),
  quizzes: z.array(z.object({
    id: z.string().min(1).optional(), title: z.string(), timeLimitMinutes: z.number().int().min(1).nullable().optional(),
    questions: z.array(z.object({
      id: z.string().min(1).optional(), type: z.enum(["MULTIPLE_CHOICE", "ESSAY", "TRUE_FALSE"]), questionText: z.string(),
      options: z.array(z.object({ id: z.string().min(1).optional(), text: z.string(), isCorrect: z.boolean() })).optional(),
    })),
  })).optional(),
  contentOrder: z.array(z.object({ type: z.enum(["lesson", "quiz"]), index: z.number().int().min(0) })).optional(),
});

/** تحديث دورة - للأدمن ومساعد الأدمن */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  let body: z.infer<typeof courseUpdateSchema>;
  try {
    const parsed = courseUpdateSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "بيانات الدورة غير صالحة" }, { status: 400 });
    body = parsed.data;
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }

  const course = await getCourseById(id);
  if (!course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const createdBy = (course as { createdById?: string | null; created_by_id?: string | null }).createdById ?? (course as { created_by_id?: string | null }).created_by_id ?? null;
  if (!canManageCourse(session.user.role, session.user.id, createdBy)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const title = body.title?.trim();
  const description = body.description?.trim();
  if (!title || !description) {
    return NextResponse.json({ error: "العنوان والوصف مطلوبان" }, { status: 400 });
  }

  const role = session.user.role;
  const currentCategoryId =
    (course as { categoryId?: string | null }).categoryId ??
    (course as { category_id?: string | null }).category_id ??
    null;

  let categoryId: string | null | undefined = body.categoryId;
  const catName = body.categoryName?.trim();
  if (catName) {
    let cat = await findCategoryByNameForDashboard(catName, session.user.id, role);
    if (!cat) {
      const slugCat = catName.toLowerCase().replace(/\s+/g, "-").replace(/[^\w\u0600-\u06FF-]+/g, "") || "cat";
      const uniqueSlug = slugCat + "-" + Date.now();
      cat = await createCategory({
        name: catName,
        name_ar: catName,
        slug: uniqueSlug,
        created_by_id: session.user.id,
      });
    }
    categoryId = cat.id;
  } else if (body.categoryId !== undefined) {
    if (body.categoryId === null || body.categoryId === "") {
      categoryId = null;
    } else {
      const incoming = String(body.categoryId).trim();
      if (incoming !== currentCategoryId) {
        const ok = await categoryIsManageableOnDashboard(incoming, session.user.id, role);
        if (!ok) {
          return NextResponse.json({ error: "القسم غير صالح أو غير مسموح" }, { status: 400 });
        }
      }
      categoryId = incoming;
    }
  }

  try {
    await saveCourseContent(id, body.lessons, body.quizzes, body.contentOrder, { ...body, categoryId });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_CONTENT_ID") {
      return NextResponse.json({ error: "معرف المحتوى غير صالح أو لا يتبع هذه الدورة" }, { status: 400 });
    }
    throw error;
  }

  return NextResponse.json({ success: true });
}

/** جلب دورة كاملة للتعديل - للأدمن ومساعد الأدمن */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  const data = await getCourseForEdit(id);
  if (!data?.course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const c0 = data.course as { createdById?: string | null; created_by_id?: string | null };
  const createdBy = c0.createdById ?? c0.created_by_id ?? null;
  if (!canManageCourse(session.user.role, session.user.id, createdBy)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const c = data.course;
  const payload = {
    id: c.id,
    title: c.title,
    titleAr: c.titleAr ?? c.title_ar,
    slug: c.slug,
    description: c.description,
    shortDesc: c.shortDesc ?? c.short_desc,
    imageUrl: c.imageUrl ?? c.image_url,
    price: Number(c.price ?? 0),
    isPublished: c.isPublished ?? c.is_published ?? true,
    maxQuizAttempts: c.maxQuizAttempts ?? c.max_quiz_attempts ?? null,
    categoryId: (c as { categoryId?: string | null }).categoryId ?? null,
    lessons: data.lessons.map((l) => ({
      id: l.id,
      title: l.title,
      titleAr: l.titleAr ?? l.title_ar,
      videoUrl: l.videoUrl ?? l.video_url,
      content: l.content,
      pdfUrl: l.pdfUrl ?? l.pdf_url,
      acceptsHomework: Boolean((l as { acceptsHomework?: boolean; accepts_homework?: boolean }).acceptsHomework ?? (l as { accepts_homework?: boolean }).accepts_homework ?? false),
    })),
    quizzes: data.quizzes.map((q) => ({
      id: q.id,
      title: q.title,
      timeLimitMinutes: (q as { timeLimitMinutes?: number | null }).timeLimitMinutes ?? null,
      questions: (q.questions ?? []).map((qt) => ({
        id: qt.id,
        type: qt.type,
        questionText: qt.questionText ?? qt.question_text,
        options: (qt.options ?? []).map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect ?? o.is_correct })),
      })),
    })),
  };
  return NextResponse.json(payload);
}

/** حذف دورة - للأدمن ومساعد الأدمن. يحذف التسجيلات والحصص والاختبارات تلقائياً (Cascade) */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;

  const course = await getCourseById(id);
  if (!course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const createdByDel = (course as { createdById?: string | null; created_by_id?: string | null }).createdById ?? (course as { created_by_id?: string | null }).created_by_id ?? null;
  if (!canManageCourse(session.user.role, session.user.id, createdByDel)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  await deleteCourse(id);

  return NextResponse.json({ success: true });
}
