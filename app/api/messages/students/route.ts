import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getMessagingStudents } from "@/lib/db";

/** قائمة الطلبة (للأدمن/مساعد لاختيار طالب للتواصل) — للمدرس: طلاب اشتركوا في كورساته */
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  const role = session.user.role as string;
  if (role !== "ADMIN" && role !== "ASSISTANT_ADMIN" && role !== "TEACHER") {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const students = await getMessagingStudents(role === "TEACHER" ? session.user.id : null);
  return NextResponse.json(students);
}
