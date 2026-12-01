import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { sendBulkTextMessage } from "@/lib/db";
import { z } from "zod";

const payloadSchema = z.object({
  studentIds: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
  content: z.string().trim().min(1).max(10000),
});

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const role = session?.user?.role;
  if (!session?.user?.id || !["ADMIN", "ASSISTANT_ADMIN", "TEACHER"].includes(role ?? "")) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  const payload = payloadSchema.safeParse(await request.json().catch(() => null));
  if (!payload.success) {
    return NextResponse.json({ error: "اختر من ١ إلى ٥٠٠ طالب واكتب رسالة لا تتجاوز ١٠٠٠٠ حرف" }, { status: 400 });
  }
  try {
    const studentIds = [...new Set(payload.data.studentIds)];
    const sentCount = await sendBulkTextMessage(session.user.id, role === "TEACHER" ? session.user.id : null, studentIds, payload.data.content);
    if (sentCount !== studentIds.length) {
      return NextResponse.json({ error: "بعض الطلبة غير متاحين للمراسلة. حدّث الصفحة وأعد الاختيار." }, { status: 403 });
    }
    return NextResponse.json({ sentCount });
  } catch (error) {
    console.error("Bulk messaging failed", error);
    return NextResponse.json({ error: "تعذر إرسال الرسائل. حاول مرة أخرى." }, { status: 500 });
  }
}
