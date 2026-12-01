"use client";

import { useState, useEffect, useRef } from "react";

type ConversationItem = {
  id: string;
  staffUserId?: string;
  studentUserId?: string;
  studentName?: string;
  staffName?: string;
  staffRole?: string;
  updatedAt?: string;
};

type StaffItem = { id: string; role: string };

function staffRoleToLabel(role: string): string {
  if (role === "ADMIN") return "أدمن";
  if (role === "TEACHER") return "مدرس";
  return "مساعد الأدمن";
}

type MessageItem = {
  id: string;
  conversationId: string;
  senderId: string;
  messageType: string;
  content: string | null;
  fileUrl: string | null;
  fileName: string | null;
  createdAt: string;
};

type StudentItem = { id: string; name: string; email: string; courses: { id: string; title: string }[] };

export function MessagesView({
  isStaff,
  userId,
  userName,
}: {
  isStaff: boolean;
  userId: string;
  userName: string;
}) {
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [students, setStudents] = useState<StudentItem[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [fileUploading, setFileUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [studentSearch, setStudentSearch] = useState("");
  const [staffList, setStaffList] = useState<StaffItem[]>([]);
  const [courseFilter, setCourseFilter] = useState("");
  const [enrollmentFilter, setEnrollmentFilter] = useState("");
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionCount, setSelectionCount] = useState("10");
  const [bulkText, setBulkText] = useState("");
  const [bulkSending, setBulkSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [studentsLoading, setStudentsLoading] = useState(isStaff);
  const [studentsError, setStudentsError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);

  const courseOptions = Array.from(new Map(students.flatMap((s) => s.courses).map((c) => [c.id, c])).values())
    .sort((a, b) => a.title.localeCompare(b.title, "ar"));
  const filteredStudents = students.filter((s) => {
    const query = studentSearch.trim().toLowerCase();
    return (!query || s.name.toLowerCase().includes(query) || s.email.toLowerCase().includes(query))
      && (!courseFilter || s.courses.some((c) => c.id === courseFilter))
      && (!enrollmentFilter || (enrollmentFilter === "enrolled" ? s.courses.length > 0 : s.courses.length === 0));
  });
  const allFilteredSelected = filteredStudents.length > 0 && filteredStudents.every((s) => selectedIds.includes(s.id));

  function toggleStudent(id: string) {
    setNotice("");
    setSelectedIds((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]);
  }

  async function sendBulk() {
    if (!bulkText.trim() || !selectedIds.length || bulkSending) return;
    setBulkSending(true);
    setNotice("");
    try {
      const res = await fetch("/api/messages/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentIds: selectedIds, content: bulkText.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "تعذر إرسال الرسائل");
      setBulkText("");
      setNotice(`تم إرسال الرسالة إلى ${data.sentCount} طالب بنجاح`);
      // Refresh separately: a refresh failure must not suggest retrying a successful send.
      fetch("/api/messages/conversations").then((r) => r.json()).then((list) => {
        if (Array.isArray(list)) setConversations(list);
      }).catch(() => {});
      setSelectedConversationId(null);
      setSelectedStudentId(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر إرسال الرسائل");
    } finally {
      setBulkSending(false);
    }
  }

  useEffect(() => {
    fetch("/api/messages/conversations")
      .then((r) => r.json())
      .then((data) => setConversations(Array.isArray(data) ? data : []))
      .catch(() => setConversations([]))
      .finally(() => setLoading(false));
    if (isStaff) {
      fetch("/api/messages/students")
        .then((r) => { if (!r.ok) throw new Error(); return r.json(); })
        .then((data) => setStudents(Array.isArray(data) ? data : []))
        .catch(() => setStudentsError("تعذر تحميل الطلبة. حدّث الصفحة للمحاولة مرة أخرى."))
        .finally(() => setStudentsLoading(false));
    } else {
      fetch("/api/messages/staff")
        .then((r) => r.json())
        .then((data) => setStaffList(Array.isArray(data) ? data : []))
        .catch(() => setStaffList([]));
    }
  }, [isStaff]);

  useEffect(() => {
    if (!selectedConversationId || bulkMode) {
      setMessages([]);
      return;
    }
    const controller = new AbortController();
    setMessagesLoading(true);
    fetch(`/api/messages/conversations/${selectedConversationId}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((data) => setMessages(Array.isArray(data.messages) ? data.messages : []))
      .catch(() => { if (!controller.signal.aborted) setMessages([]); })
      .finally(() => { if (!controller.signal.aborted) setMessagesLoading(false); });
    return () => controller.abort();
  }, [selectedConversationId, bulkMode]);

  useEffect(() => {
    const container = messagesScrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [messages, messagesLoading]);

  async function openChatWithStudent(studentId: string) {
    setSelectedStudentId(studentId);
    const existing = conversations.find((c) => (c as { studentUserId?: string }).studentUserId === studentId);
    if (existing) {
      setSelectedConversationId(existing.id);
      return;
    }
    setSending(true);
    try {
      const res = await fetch("/api/messages/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId }),
      });
      const conv = await res.json();
      if (conv.id) {
        setSelectedConversationId(conv.id);
        setConversations((prev) => {
          const has = prev.some((c) => c.id === conv.id);
          if (has) return prev;
          const name = students.find((s) => s.id === studentId)?.name ?? "طالب";
          return [{ id: conv.id, studentName: name, ...conv }, ...prev];
        });
      }
    } finally {
      setSending(false);
    }
  }

  function selectConversation(convId: string) {
    setSelectedConversationId(convId);
    setSelectedStudentId(null);
  }

  async function deleteMessage(msgId: string) {
    if (deletingId) return;
    setDeletingId(msgId);
    try {
      const res = await fetch(`/api/messages/${msgId}`, { method: "DELETE" });
      if (res.ok) {
        setMessages((prev) => prev.filter((m) => m.id !== msgId));
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function openChatWithStaff(staffId: string) {
    const existing = conversations.find((c) => c.staffUserId === staffId);
    if (existing) {
      setSelectedConversationId(existing.id);
      return;
    }
    setSending(true);
    try {
      const res = await fetch("/api/messages/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ staffId }),
      });
      const conv = await res.json();
      if (conv.id) {
        setSelectedConversationId(conv.id);
        const staff = staffList.find((s) => s.id === staffId);
        setConversations((prev) => {
          if (prev.some((c) => c.id === conv.id)) return prev;
          return [{ id: conv.id, staffUserId: staffId, staffRole: staff?.role, ...conv }, ...prev];
        });
      }
    } finally {
      setSending(false);
    }
  }

  async function sendText() {
    const trimmed = text.trim();
    if (!trimmed || !selectedConversationId || sending) return;
    setSending(true);
    setText("");
    try {
      const res = await fetch("/api/messages/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: selectedConversationId, messageType: "text", content: trimmed }),
      });
      const msg = await res.json();
      if (msg.id) setMessages((prev) => [...prev, msg]);
    } finally {
      setSending(false);
    }
  }

  async function sendFile(type: "image" | "file") {
    if (!selectedConversationId || sending || fileUploading) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = type === "image" ? "image/*" : "image/*,.pdf,.doc,.docx,.xls,.xlsx";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setFileUploading(true);
      try {
        const formData = new FormData();
        formData.append("file", file);
        const up = await fetch("/api/upload/message", { method: "POST", body: formData });
        const upData = await up.json();
        if (!up.ok || !upData.url) {
          setFileUploading(false);
          return;
        }
        setSending(true);
        const res = await fetch("/api/messages/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: selectedConversationId,
            messageType: upData.messageType || type,
            fileUrl: upData.url,
            fileName: upData.fileName || file.name,
          }),
        });
        const msg = await res.json();
        if (msg.id) setMessages((prev) => [...prev, msg]);
      } finally {
        setSending(false);
        setFileUploading(false);
      }
    };
    input.click();
  }

  const currentTitle = selectedConversationId
    ? isStaff
      ? conversations.find((c) => c.id === selectedConversationId)?.studentName ?? students.find((s) => s.id === selectedStudentId)?.name ?? "طالب"
      : (() => {
          const conv = conversations.find((c) => c.id === selectedConversationId);
          if (conv?.staffRole) return staffRoleToLabel(conv.staffRole);
          return conv?.staffName ?? "الإدارة";
        })()
    : null;

  return (
    <div className="grid gap-4 md:grid-cols-[320px_minmax(0,1fr)]">
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
        {isStaff ? (
          <>
            <h3 className="mb-3 font-medium text-[var(--color-foreground)]">الطلبة</h3>
            <div className="mb-3 flex gap-2" aria-label="طريقة المراسلة">
              <button type="button" disabled={bulkSending} aria-pressed={!bulkMode} onClick={() => setBulkMode(false)} className={`flex-1 rounded-[var(--radius-btn)] border border-[var(--color-border)] px-2 py-2 text-sm ${!bulkMode ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]" : ""}`}>محادثة فردية</button>
              <button type="button" disabled={bulkSending} aria-pressed={bulkMode} onClick={() => setBulkMode(true)} className={`flex-1 rounded-[var(--radius-btn)] border border-[var(--color-border)] px-2 py-2 text-sm ${bulkMode ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]" : ""}`}>رسالة جماعية</button>
            </div>
            <input
              type="search"
              aria-label="البحث عن طالب بالاسم أو البريد"
              value={studentSearch}
              onChange={(e) => setStudentSearch(e.target.value)}
              placeholder="بحث بالاسم أو البريد..."
              className="mb-3 w-full rounded-[var(--radius-btn)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm placeholder:text-[var(--color-muted)]"
            />
            <label className="mb-3 block text-sm">الكورس
              <select value={courseFilter} onChange={(e) => setCourseFilter(e.target.value)} className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2">
                <option value="">كل الكورسات</option>
                {courseOptions.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </label>
            <label className="mb-3 block text-sm">حالة التسجيل
              <select value={enrollmentFilter} onChange={(e) => setEnrollmentFilter(e.target.value)} className="mt-1 w-full rounded-[var(--radius-btn)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2">
                <option value="">كل الطلبة</option>
                <option value="enrolled">مسجلون في كورسات</option>
                <option value="none">غير مسجلين في كورسات</option>
              </select>
            </label>
            <p className="mb-2 text-xs text-[var(--color-muted)]">النتائج: {filteredStudents.length} من {students.length}</p>
            {bulkMode && (
              <fieldset disabled={bulkSending} className="mb-3 space-y-2 border-b border-[var(--color-border)] pb-3 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={allFilteredSelected} onChange={() => setSelectedIds((prev) => allFilteredSelected ? prev.filter((id) => !filteredStudents.some((s) => s.id === id)) : [...new Set([...prev, ...filteredStudents.map((s) => s.id)])])} />
                  تحديد كل النتائج ({filteredStudents.length})
                </label>
                <div className="flex items-center gap-2">
                  <input type="number" aria-label="عدد الطلبة المراد تحديدهم" min="1" max={Math.min(filteredStudents.length, 500)} value={selectionCount} onChange={(e) => setSelectionCount(e.target.value)} className="w-20 rounded border border-[var(--color-border)] bg-[var(--color-background)] px-2 py-1" />
                  <button type="button" disabled={!Number.isInteger(Number(selectionCount)) || Number(selectionCount) < 1 || !filteredStudents.length} onClick={() => setSelectedIds(filteredStudents.slice(0, Math.min(Number(selectionCount), 500)).map((s) => s.id))} className="text-[var(--color-primary)] disabled:opacity-50">تحديد أول عدد من النتائج</button>
                </div>
                <p className="text-xs text-[var(--color-muted)]">اختيار العدد يستبدل التحديد الحالي. تغيير الفلاتر يحتفظ بالتحديد.</p>
                <div className="flex justify-between"><span>المحددون: {selectedIds.length} (خارج النتائج: {selectedIds.filter((id) => !filteredStudents.some((s) => s.id === id)).length})</span><button type="button" onClick={() => setSelectedIds([])} className="text-[var(--color-primary)]">إلغاء الكل</button></div>
              </fieldset>
            )}
            <ul className="max-h-[420px] space-y-1 overflow-y-auto">
              {filteredStudents.map((s) => (
                <li key={s.id}>
                  {bulkMode ? (
                    <label className={`flex cursor-pointer items-start gap-2 rounded-[var(--radius-btn)] px-3 py-2 text-sm ${selectedIds.includes(s.id) ? "bg-[var(--color-primary)]/20" : "hover:bg-[var(--color-background)]"}`}>
                      <input type="checkbox" className="mt-1" checked={selectedIds.includes(s.id)} disabled={bulkSending} onChange={() => toggleStudent(s.id)} />
                      <span className="min-w-0"><span className="block">{s.name || s.email}</span><span className="block text-xs text-[var(--color-muted)]">{s.courses.map((c) => c.title).join("، ") || "غير مسجل في كورسات"}</span></span>
                    </label>
                  ) : (
                  <button
                    type="button"
                    onClick={() => openChatWithStudent(s.id)}
                    disabled={sending}
                    className={`w-full rounded-[var(--radius-btn)] px-3 py-2 text-right text-sm ${selectedStudentId === s.id || conversations.find((c) => c.id === selectedConversationId)?.studentUserId === s.id ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]" : "hover:bg-[var(--color-background)]"}`}
                  >
                    {s.name || s.email}
                    <span className="mt-1 block text-xs text-[var(--color-muted)]">{s.courses.map((c) => c.title).join("، ") || "غير مسجل في كورسات"}</span>
                  </button>
                  )}
                </li>
              ))}
              {studentsLoading && <li className="text-sm text-[var(--color-muted)]">جاري تحميل الطلبة...</li>}
              {studentsError && <li role="alert" className="text-sm text-red-500">{studentsError}</li>}
              {students.length === 0 && !studentsLoading && !studentsError && <li className="text-sm text-[var(--color-muted)]">لا يوجد طلبة</li>}
              {students.length > 0 && filteredStudents.length === 0 && <p className="text-sm text-[var(--color-muted)]">لا توجد نتائج للبحث</p>}
            </ul>
          </>
        ) : (
          <>
            <h3 className="mb-3 font-medium text-[var(--color-foreground)]">مراسلة الإدارة</h3>
            {loading ? (
              <p className="text-sm text-[var(--color-muted)]">جاري التحميل...</p>
            ) : (
              <ul className="space-y-1">
                {staffList.map((s) => {
                  const conv = conversations.find((c) => c.staffUserId === s.id);
                  const label = staffRoleToLabel(s.role);
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        onClick={() => (conv ? selectConversation(conv.id) : openChatWithStaff(s.id))}
                        disabled={sending}
                        className={`w-full rounded-[var(--radius-btn)] px-3 py-2 text-right text-sm ${selectedConversationId === conv?.id ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]" : "hover:bg-[var(--color-background)]"}`}
                      >
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {!loading && staffList.length === 0 && <p className="text-sm text-[var(--color-muted)]">لا يوجد جهة اتصال</p>}
          </>
        )}
      </div>

      <div className="flex min-h-[400px] flex-col rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]">
        {isStaff && bulkMode ? (
          <div className="flex flex-1 flex-col gap-4 p-5">
            <div><h3 className="font-medium">إرسال رسالة جماعية</h3><p className="mt-2 text-sm text-[var(--color-muted)]">ستصل الرسالة لكل طالب في محادثة خاصة منفصلة. اختر الطلبة من القائمة ثم اكتب رسالتك.</p></div>
            <p className="text-sm">عدد المستلمين: {selectedIds.length}</p>
            {selectedIds.length > 0 && <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto">{students.filter((s) => selectedIds.includes(s.id)).map((s) => <button key={s.id} type="button" disabled={bulkSending} onClick={() => toggleStudent(s.id)} aria-label={`إزالة ${s.name || s.email} من المستلمين`} className="rounded-full border border-[var(--color-border)] px-3 py-1 text-xs">{s.name || s.email} ×</button>)}</div>}
            <label htmlFor="bulk-message" className="text-sm">نص الرسالة</label>
            <textarea id="bulk-message" rows={7} maxLength={10000} disabled={bulkSending} value={bulkText} onChange={(e) => setBulkText(e.target.value)} placeholder="اكتب رسالة لكل الطلبة المحددين..." className="w-full flex-1 rounded-[var(--radius-btn)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm" />
            <p className="text-xs text-[var(--color-muted)]">{bulkText.length} / 10000 حرف • بحد أقصى 500 طالب في الإرسال الواحد</p>
            <button type="button" onClick={sendBulk} disabled={bulkSending || !bulkText.trim() || !selectedIds.length || selectedIds.length > 500} className="self-start rounded-[var(--radius-btn)] bg-[var(--color-primary)] px-5 py-3 text-sm font-medium text-white disabled:opacity-50">{bulkSending ? "جاري الإرسال..." : `إرسال إلى ${selectedIds.length} طالب`}</button>
            {notice && <p role="status" className="text-sm">{notice}</p>}
          </div>
        ) : !selectedConversationId ? (
          <div className="flex flex-1 items-center justify-center text-[var(--color-muted)]">
            {isStaff ? "اختر طالباً لبدء المحادثة" : "اختر محادثة لعرض الرسائل"}
          </div>
        ) : (
          <>
            <div className="border-b border-[var(--color-border)] px-4 py-2 font-medium text-[var(--color-foreground)]">
              {currentTitle}
            </div>
            <div ref={messagesScrollRef} className="flex-1 overflow-y-auto p-4">
              {messagesLoading ? (
                <p className="text-sm text-[var(--color-muted)]">جاري تحميل الرسائل...</p>
              ) : (
                <div className="space-y-3">
                  {messages.map((m) => {
                    const isMe = m.senderId === userId;
                    return (
                      <div key={m.id} className={`flex ${isMe ? "justify-start" : "justify-end"}`}>
                        <div className={`relative max-w-[85%] rounded-[var(--radius-btn)] px-3 py-2 ${isMe ? "bg-[var(--color-primary)]/15 text-[var(--color-foreground)]" : "bg-[var(--color-background)]"}`}>
                          {m.messageType === "text" && <p className="whitespace-pre-wrap text-sm">{m.content}</p>}
                          {(m.messageType === "image" || m.messageType === "file") && m.fileUrl && (
                            <div>
                              <a href={m.fileUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-[var(--color-primary)] underline">
                                {m.fileName ?? "فتح الملف"}
                              </a>
                              {m.messageType === "image" && (
                                <img src={m.fileUrl} alt="" className="mt-2 max-h-48 rounded-[var(--radius-btn)] object-cover" />
                              )}
                            </div>
                          )}
                          <div className="mt-1 flex items-center gap-2">
                            <p className="text-xs text-[var(--color-muted)]">
                              {new Date(m.createdAt).toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" })}
                            </p>
                            {isMe && (
                              <button
                                type="button"
                                onClick={() => deleteMessage(m.id)}
                                disabled={deletingId === m.id}
                                title="حذف الرسالة"
                                className="rounded p-1 text-[var(--color-muted)] hover:bg-[var(--color-background)] hover:text-red-500 disabled:opacity-50"
                              >
                                {deletingId === m.id ? (
                                  <span className="text-xs">...</span>
                                ) : (
                                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>
            <div className="border-t border-[var(--color-border)] p-3">
              <div className="flex flex-wrap items-end gap-2">
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), sendText())}
                  placeholder="اكتب رسالة..."
                  rows={2}
                  className="min-w-[200px] flex-1 rounded-[var(--radius-btn)] border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => sendFile("image")}
                    disabled={fileUploading || sending}
                    title="صورة"
                    className="rounded-[var(--radius-btn)] border border-[var(--color-border)] px-3 py-2 text-sm disabled:opacity-50"
                  >
                    📷
                  </button>
                  <button
                    type="button"
                    onClick={() => sendFile("file")}
                    disabled={fileUploading || sending}
                    title="ملف"
                    className="rounded-[var(--radius-btn)] border border-[var(--color-border)] px-3 py-2 text-sm disabled:opacity-50"
                  >
                    📎
                  </button>
                  <button
                    type="button"
                    onClick={sendText}
                    disabled={sending || !text.trim()}
                    className="rounded-[var(--radius-btn)] bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    إرسال
                  </button>
                </div>
              </div>
              {fileUploading && <p className="mt-1 text-xs text-[var(--color-muted)]">جاري رفع الملف...</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
