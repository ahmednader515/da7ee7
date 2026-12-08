import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getActivationCodeByCode, redeemActivationCode, getEnrollment } from "@/lib/db";
import { z } from "zod";

/** تفعيل كود مجاني لدورة — للطالب فقط */
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "STUDENT") {
    return NextResponse.json({ error: "يجب تسجيل الدخول كطالب" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }
  const parsed = z.object({ code: z.string().trim().min(1).max(100) }).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "كود التفعيل مطلوب" }, { status: 400 });
  }
  const code = parsed.data.code;

  const row = await getActivationCodeByCode(code);
  if (!row) {
    return NextResponse.json({ error: "كود غير صالح أو مستخدم مسبقاً" }, { status: 404 });
  }
  const courseId = row.courseId;

  const alreadyEnrolled = await getEnrollment(session.user.id, courseId);
  if (alreadyEnrolled) {
    return NextResponse.json({ error: "أنت مسجّل أصلاً في هذه الدورة" }, { status: 400 });
  }

  const result = await redeemActivationCode(row.id, session.user.id);
  if (!result) {
    return NextResponse.json({ error: "كود غير صالح أو مستخدم مسبقاً" }, { status: 404 });
  }

  const isPartial = result.scope === "partial";
  return NextResponse.json({
    success: true,
    message: isPartial
      ? "تم تفعيل الكود وإتاحة حصص محددة داخل الدورة بنجاح"
      : "تم تفعيل الكود والتسجيل في الدورة بنجاح",
    courseId: result.courseId,
    scope: isPartial ? "partial" : "full",
  });
}
