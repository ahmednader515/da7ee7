import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  listActivationCodes,
  listActivationCodesForTeacher,
  createActivationCodes,
  deleteActivationCodes,
  getCourseById,
} from "@/lib/db";
import { canManageCourse } from "@/lib/permissions";
import { z } from "zod";

/** قائمة أكواد التفعيل — للأدمن/مساعد الأدمن. اختياري: courseId */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || (session.user.role !== "ADMIN" && session.user.role !== "ASSISTANT_ADMIN" && session.user.role !== "TEACHER")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const courseId = searchParams.get("courseId") || undefined;
    const codes =
      session.user.role === "TEACHER"
        ? await listActivationCodesForTeacher(session.user.id, courseId ?? null)
        : await listActivationCodes(courseId ?? null);
    return NextResponse.json(codes);
  } catch (error) {
    console.error("Dashboard codes GET:", error);
    return NextResponse.json({ error: "فشل جلب الأكواد" }, { status: 500 });
  }
}

/** إنشاء أكواد تفعيل لدورة — للأدمن/مساعد الأدمن */
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || (session.user.role !== "ADMIN" && session.user.role !== "ASSISTANT_ADMIN" && session.user.role !== "TEACHER")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }
  const parsed = z.object({
    courseId: z.string().trim().min(1),
    count: z.number().int().min(1).max(500).default(1),
    lessonIds: z.array(z.string().trim().min(1)).max(1000).default([]),
    quizIds: z.array(z.string().trim().min(1)).max(1000).default([]),
  }).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "بيانات الأكواد غير صالحة" }, { status: 400 });
  }
  const { courseId, count, lessonIds, quizIds } = parsed.data;
  if (session.user.role === "TEACHER") {
    const course = await getCourseById(courseId);
    const createdBy = course ? ((course as { createdById?: string | null; created_by_id?: string | null }).createdById ?? (course as { created_by_id?: string | null }).created_by_id ?? null) : null;
    if (!course || !canManageCourse("TEACHER", session.user.id, createdBy)) {
      return NextResponse.json({ error: "غير مصرح بتعديل هذه الدورة" }, { status: 403 });
    }
  }
  try {
    const created = await createActivationCodes(
      courseId,
      count,
      lessonIds.length > 0 ? lessonIds : null,
      quizIds.length > 0 ? quizIds : null
    );
    return NextResponse.json({ created, count: created.length });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg === "INVALID_CODE_SCOPE" || msg === "INVALID_CODE_COUNT") {
      return NextResponse.json({ error: "المحتوى المحدد غير موجود أو لا يتبع هذه الدورة" }, { status: 400 });
    }
    console.error("Dashboard codes POST:", error);
    if (msg.includes("ActivationCode") || msg.includes("ActivationCodeLesson") || msg.includes("does not exist") || msg.includes("relation")) {
      return NextResponse.json(
        { error: "جداول أكواد التفعيل غير موجودة/ناقصة. نفّذ scripts/add-activation-codes.sql من لوحة Neon ثم أعد المحاولة." },
        { status: 500 }
      );
    }
    return NextResponse.json({ error: "فشل إنشاء الأكواد" }, { status: 500 });
  }
}

/** حذف أكواد بالمعرفات — للأدمن/مساعد الأدمن */
export async function DELETE(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || (session.user.role !== "ADMIN" && session.user.role !== "ASSISTANT_ADMIN" && session.user.role !== "TEACHER")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }
  const parsed = z.object({ ids: z.array(z.string().trim().min(1)).min(1).max(5000) }).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "لم يتم تحديد أكواد للحذف" }, { status: 400 });
  }
  let ids = [...new Set(parsed.data.ids)];
  if (session.user.role === "TEACHER") {
    const mine = await listActivationCodesForTeacher(session.user.id);
    const allowed = new Set(mine.map((x) => String((x as { id?: string }).id ?? "")));
    ids = ids.filter((id) => allowed.has(id));
    if (ids.length === 0) {
      return NextResponse.json({ error: "لا يمكن حذف أكواد غير تابعة لكورساتك" }, { status: 403 });
    }
  }
  try {
    const deleted = await deleteActivationCodes(ids);
    return NextResponse.json({ success: true, deleted });
  } catch (error) {
    console.error("Dashboard codes DELETE:", error);
    return NextResponse.json({ error: "فشل حذف الأكواد" }, { status: 500 });
  }
}
