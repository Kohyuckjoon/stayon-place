import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  ChevronLeft, ChevronRight, ChevronDown, Search, X, Phone, Lightbulb, StickyNote,
  CalendarDays, ExternalLink, Check, MapPin,
} from "lucide-react";
import { collection, doc, onSnapshot, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { db } from "../lib/firebase";
import { AdminSidebarLayout } from "../components/admin/AdminSidebarLayout";

// 운영자 전용 "전체 예약 현황" (/admin/reservations)
// - 모든 장소의 예약을 한 달력 + 한 목록에서 본다 (장소 관리자 화면과 별개).
// - 상태는 보기만 한다. 상태 변경(승인·반려 등)은 기존 "예약 · 답사" 화면(/admin/bookings)에서.
//   그래서 예약·결제 데이터(bookings)는 읽기만 하고 절대 쓰지 않는다.
// - 문의: 예약·답사 신청 대기 / 장소 등록 전화 요청(phoneRequests) / 장소 추천 제보(venueSuggestions)
// - 메모: adminNotes/{종류_id} 에 따로 저장 (bookings 문서는 건드리지 않음). DB 규칙상 관리자만 읽고 쓴다.

// ───────── 날짜 도우미 ─────────
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const pad = (n: number) => String(n).padStart(2, "0");
const toKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDate = (k: string) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const todayKey = () => toKey(new Date());
const md = (k: string) => { const d = parseDate(k); return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`; };
const nightsOf = (s: string, e: string) => Math.round((parseDate(e).getTime() - parseDate(s).getTime()) / 86400000);
// 기간 문구: 숙박 "1/21 ~ 1/23 · 2박 3일" / 당일 "1/21 · 당일 10:00~18:00"
const periodText = (b: { startDate?: string; endDate?: string; dayStartTime?: string; dayEndTime?: string }) => {
  if (!b.startDate || !b.endDate) return "-";
  const n = nightsOf(b.startDate, b.endDate);
  if (n <= 0) return `${md(b.startDate)} · 당일${b.dayStartTime && b.dayEndTime ? ` ${b.dayStartTime}~${b.dayEndTime}` : ""}`;
  return `${md(b.startDate)} ~ ${md(b.endDate)} · ${n}박 ${n + 1}일`;
};
const won = (n: number) => `${(Number(n) || 0).toLocaleString()}원`;
const isDateKey = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const toMillis = (v: any): number => {
  if (!v) return 0;
  if (typeof v?.toMillis === "function") return v.toMillis();
  const t = new Date(v).getTime();
  return isNaN(t) ? 0 : t;
};
const fmtTime = (v: any) => {
  const ms = toMillis(v);
  return ms ? new Date(ms).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
};

// ───────── 상태 ─────────
type Group = "pending" | "inspection" | "payment" | "done" | "past" | "closed";
const GROUPS: { id: Group | "all"; label: string; color: string; bg: string }[] = [
  { id: "all", label: "전체", color: "#191F28", bg: "#F2F4F6" },
  { id: "pending", label: "신청 대기", color: "#E67700", bg: "#FFF4E5" },
  { id: "inspection", label: "사전답사 진행중", color: "#7048E8", bg: "#F3F0FF" },
  { id: "payment", label: "결제 대기", color: "#F04452", bg: "#FFF0F0" },
  { id: "done", label: "예약 완료", color: "#3182F6", bg: "#E8F3FF" },
  { id: "past", label: "지난 수련회", color: "#4E5968", bg: "#F2F4F6" },
  { id: "closed", label: "취소 · 반려", color: "#8B95A1", bg: "#F2F4F6" },
];
const groupStyle = (g: Group) => GROUPS.find((x) => x.id === g)!;

const STATUS_TEXT: Record<string, string> = {
  pending: "신청 대기",
  confirmed: "답사 승인 · 날짜 조율중",
  inspection_confirmed: "사전답사 날짜 확정",
  approved: "결제 대기",
  deposit_paid: "예약 완료",
  rejected: "반려",
  cancelled: "취소",
};
// 기존 "예약 · 답사" 화면의 탭 (상태 변경은 그쪽에서)
const ADMIN_TAB: Record<string, string> = {
  pending: "pending", confirmed: "confirmed", inspection_confirmed: "inspection_confirmed",
  approved: "approved", deposit_paid: "deposit_paid",
};

interface Booking {
  id: string;
  status?: string;
  type?: string;
  venueId?: string;
  venueName?: string;
  churchName?: string;
  denomination?: string;
  department?: string;
  departmentDetail?: string;
  pastorName?: string;
  contactName?: string;
  contactRole?: string;
  contactDepartment?: string;
  phone?: string;
  email?: string;
  attendees?: string | number;
  additionalAttendees?: string | number;
  startDate?: string;
  endDate?: string;
  bookingKind?: string;    // "dayTrip" = 당일 수련회
  dayStartTime?: string;   // "HH:MM"
  dayEndTime?: string;
  inspectionDate?: string[];
  inspectionTimes?: Record<string, string>; // 답사 날짜별 희망 시간 (없으면 시간 무관)
  confirmedInspectionDate?: string;
  confirmedInspectionTime?: string;
  totalPrice?: number;
  depositPrice?: number;
  balancePrice?: number;
  specialRequests?: string;
  manualPayment?: boolean;
  createdAt?: any;
}

const groupOf = (b: Booking): Group => {
  switch (b.status) {
    case "pending": return "pending";
    case "confirmed":
    case "inspection_confirmed": return "inspection";
    case "approved": return "payment";
    case "deposit_paid": return b.endDate && b.endDate < todayKey() ? "past" : "done";
    default: return "closed";
  }
};
const peopleOf = (b: Booking) => Number(b.additionalAttendees || b.attendees || 0);
const churchLine = (b: Booking) => [
  b.denomination,
  b.department ? (b.departmentDetail ? `${b.department} - ${b.departmentDetail}` : b.department) : "",
  peopleOf(b) ? `${peopleOf(b)}명` : "",
].filter(Boolean).join(" · ");

// ───────── 메모 (자동 저장) ─────────
function NoteBox({ noteKey, initial, compact }: { noteKey: string; initial: string; compact?: boolean }) {
  const [text, setText] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  // 다른 곳에서 바뀐 메모 반영 (입력 중일 때는 덮어쓰지 않음)
  useEffect(() => { if (!dirty.current) setText(initial); }, [initial]);

  const save = async (v: string) => {
    setState("saving");
    try {
      await setDoc(doc(db, "adminNotes", noteKey), {
        text: v,
        updatedAt: serverTimestamp(),
        updatedBy: getAuth().currentUser?.email || "",
      }, { merge: true });
      dirty.current = false;
      setState("saved");
    } catch {
      setState("error");
    }
  };

  const onChange = (v: string) => {
    setText(v);
    dirty.current = true;
    setState("idle");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(v), 700);
  };

  // 입력 직후(0.7초 안) 창을 닫아도 마지막 내용이 저장되게
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (dirty.current) {
      setDoc(doc(db, "adminNotes", noteKey), {
        text: latest.current,
        updatedAt: serverTimestamp(),
        updatedBy: getAuth().currentUser?.email || "",
      }, { merge: true }).catch(() => {});
    }
  }, [noteKey]);

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <p className="text-[13px] font-bold text-[#4E5968] flex items-center gap-1"><StickyNote className="w-3.5 h-3.5" /> 운영자 메모</p>
        <span className={`text-[12px] font-medium ${state === "error" ? "text-[#F04452]" : "text-[#8B95A1]"}`}>
          {state === "saving" ? "저장 중…" : state === "saved" ? "저장됨" : state === "error" ? "저장 실패 · 다시 입력해주세요" : "입력하면 자동 저장돼요"}
        </span>
      </div>
      <textarea
        value={text}
        onChange={(e) => onChange(e.target.value)}
        rows={compact ? 2 : 4}
        placeholder="예: 12/12 답사 때 담당 목사님 동행 예정, 잔금 현장 카드결제 문의함"
        className="w-full px-3.5 py-3 bg-[#F9FAFB] rounded-xl text-[16px] md:text-[14px] font-medium leading-relaxed text-[#191F28] placeholder:text-[#B0B8C1] outline-none border border-[#F2F4F6] focus:border-[#3182F6] focus:bg-white resize-none"
      />
    </div>
  );
}

// ───────── 장소 고르기 (기본 select 대신) ─────────
function VenuePicker({ venues, value, onChange }: { venues: { id: string; name: string; count: number }[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  const selected = venues.find((v) => v.id === value);
  const list = venues.filter((v) => !q.trim() || v.name.includes(q.trim()));
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className="h-10 pl-3.5 pr-3 bg-white border border-[#E5E8EB] rounded-xl text-[14px] font-bold text-[#333D4B] flex items-center gap-1.5 hover:bg-[#F9FAFB] max-w-[240px]">
        <MapPin className="w-4 h-4 text-[#8B95A1] shrink-0" />
        <span className="truncate">{selected ? selected.name : "모든 장소"}</span>
        <ChevronDown className="w-4 h-4 text-[#8B95A1] shrink-0" />
      </button>
      {open && (
        <div className="absolute z-30 left-0 mt-1.5 w-[260px] bg-white rounded-2xl shadow-[0_8px_30px_rgba(0,0,0,0.12)] border border-[#F2F4F6] p-2">
          <div className="relative mb-1.5">
            <Search className="w-4 h-4 text-[#B0B8C1] absolute left-3 top-1/2 -translate-y-1/2" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="장소 이름 검색" className="w-full h-10 pl-9 pr-3 bg-[#F2F4F6] rounded-xl text-[16px] md:text-[14px] font-medium outline-none" />
          </div>
          <div className="max-h-[280px] overflow-y-auto">
            {[{ id: "", name: "모든 장소", count: venues.reduce((s, v) => s + v.count, 0) }, ...list].map((v) => (
              <button key={v.id || "all"} type="button" onClick={() => { onChange(v.id); setOpen(false); setQ(""); }}
                className={`w-full flex items-center justify-between gap-2 px-3 h-10 rounded-lg text-[14px] text-left ${v.id === value ? "bg-[#E8F3FF] text-[#3182F6] font-bold" : "text-[#333D4B] font-semibold hover:bg-[#F9FAFB]"}`}>
                <span className="truncate">{v.name}</span>
                <span className="text-[12px] font-medium text-[#8B95A1] shrink-0">{v.count}건</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────── 예약 카드 ─────────
function BookingRow({ b, note, onOpen }: { b: Booking; note?: string; onOpen: () => void }) {
  const g = groupStyle(groupOf(b));
  return (
    <button type="button" onClick={onOpen} className="w-full text-left bg-white rounded-2xl px-4 py-3.5 border border-[#F2F4F6] hover:border-[#D1D6DB] transition-colors">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="px-2 py-0.5 rounded-md text-[12px] font-bold shrink-0" style={{ color: g.color, background: g.bg }}>{STATUS_TEXT[b.status || ""] || b.status}</span>
        <span className="text-[13px] font-bold text-[#4E5968] truncate">{b.venueName || "장소 미확인"}</span>
        {note && <StickyNote className="w-3.5 h-3.5 text-[#E67700] shrink-0" aria-label="메모 있음" />}
      </div>
      <p className="mt-1 text-[16px] font-bold text-[#191F28] truncate">{b.churchName || "교회명 없음"}</p>
      <p className="text-[13px] font-medium text-[#6B7684] truncate">{churchLine(b) || "-"}</p>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[13px] font-semibold text-[#333D4B]">
        {b.startDate && b.endDate && (
          <span className="flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5 text-[#8B95A1]" />{periodText(b)}</span>
        )}
        {(b.status === "confirmed" || b.status === "inspection_confirmed") && b.confirmedInspectionDate && (
          <span className="text-[#7048E8]">답사 {md(b.confirmedInspectionDate)} {b.confirmedInspectionTime || ""}</span>
        )}
      </div>
      {note && <p className="mt-2 px-2.5 py-1.5 bg-[#FFF9E6] rounded-lg text-[13px] font-medium text-[#8A6100] line-clamp-2 whitespace-pre-line">{note}</p>}
    </button>
  );
}

// ───────── 예약 상세 (오른쪽 패널) ─────────
function BookingDetail({ b, note, onClose }: { b: Booking; note: string; onClose: () => void }) {
  const g = groupStyle(groupOf(b));
  const rows: [string, ReactNode][] = [
    ["장소", b.venueName || "-"],
    ["수련회 날짜", periodText(b)],
    ["인원", peopleOf(b) ? `${peopleOf(b)}명` : "-"],
    ["교단 · 부서", [b.denomination, b.department ? (b.departmentDetail ? `${b.department} - ${b.departmentDetail}` : b.department) : ""].filter(Boolean).join(" · ") || "-"],
    ["담임목사", b.pastorName || "-"],
    ["담당자", [b.contactName, b.contactRole, b.contactDepartment].filter(Boolean).join(" · ") || "-"],
    ["연락처", b.phone ? <a href={`tel:${b.phone}`} className="text-[#3182F6] font-bold">{b.phone}</a> : "-"],
    ["이메일", b.email || "-"],
    ["답사 희망일", (b.inspectionDate || []).filter(isDateKey).map((d) => `${md(d)} ${b.inspectionTimes?.[d] || "시간 무관"}`).join(", ") || "-"],
    ["확정된 답사", b.confirmedInspectionDate ? `${md(b.confirmedInspectionDate)} ${b.confirmedInspectionTime || ""}` : "-"],
    ["총 금액", b.totalPrice ? won(b.totalPrice) : "-"],
    ["예약금", b.depositPrice ? `${won(b.depositPrice)}${b.status === "deposit_paid" ? " · 결제 완료" : ""}` : "-"],
    ["잔금 (현장)", b.balancePrice ? won(b.balancePrice) : "-"],
    ["요청사항", b.specialRequests || "-"],
    ["신청 시간", fmtTime(b.createdAt)],
  ];
  return (
    <div className="fixed inset-0 z-[300] flex justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-full max-w-[460px] h-full bg-white shadow-2xl overflow-y-auto">
        <div className="sticky top-0 bg-white px-5 pt-5 pb-3 border-b border-[#F2F4F6] flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <span className="px-2 py-0.5 rounded-md text-[12px] font-bold" style={{ color: g.color, background: g.bg }}>{STATUS_TEXT[b.status || ""] || b.status}</span>
            <h2 className="mt-1.5 text-[20px] font-bold text-[#191F28] break-keep">{b.churchName || "교회명 없음"}</h2>
          </div>
          <button type="button" onClick={onClose} className="w-9 h-9 rounded-full flex items-center justify-center text-[#8B95A1] hover:bg-[#F2F4F6]" aria-label="닫기"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 py-4 space-y-5">
          <NoteBox noteKey={`booking_${b.id}`} initial={note} />
          <dl className="divide-y divide-[#F2F4F6]">
            {rows.map(([k, v]) => (
              <div key={k} className="py-2.5 flex gap-3">
                <dt className="w-[88px] shrink-0 text-[14px] font-medium text-[#8B95A1]">{k}</dt>
                <dd className="flex-1 min-w-0 text-[14px] font-semibold text-[#191F28] break-words whitespace-pre-line">{v}</dd>
              </div>
            ))}
          </dl>
          {b.status && ADMIN_TAB[b.status] && (
            <Link to={`/admin/bookings?tab=${ADMIN_TAB[b.status]}`} className="w-full h-12 bg-[#F2F4F6] hover:bg-[#E5E8EB] rounded-xl text-[15px] font-bold text-[#333D4B] flex items-center justify-center gap-1.5">
              상태 바꾸기 · 예약 · 답사 화면에서 열기 <ExternalLink className="w-4 h-4" />
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

// ───────── 화면 ─────────
export function AdminReservations() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [venues, setVenues] = useState<{ id: string; name: string }[]>([]);
  const [phoneReqs, setPhoneReqs] = useState<any[]>([]);
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [view, setView] = useState<"bookings" | "inquiries">("bookings");
  const [group, setGroup] = useState<Group | "all">("all");
  const [venueId, setVenueId] = useState("");
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [pickedDay, setPickedDay] = useState("");
  const [openId, setOpenId] = useState("");

  useEffect(() => {
    const fail = () => setLoadError("일부 정보를 불러오지 못했어요. 새로고침 해주세요.");
    const u1 = onSnapshot(collection(db, "bookings"), (s) => {
      setBookings(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Booking, "id">) })));
      setLoading(false);
    }, () => { fail(); setLoading(false); });
    const u2 = onSnapshot(collection(db, "venues"), (s) => {
      setVenues(s.docs.map((d) => ({ id: d.id, name: String(d.data().venueName || "이름 없음") })));
    }, fail);
    const u3 = onSnapshot(collection(db, "phoneRequests"), (s) => setPhoneReqs(s.docs.map((d) => ({ id: d.id, ...d.data() }))), fail);
    const u4 = onSnapshot(collection(db, "venueSuggestions"), (s) => setSuggestions(s.docs.map((d) => ({ id: d.id, ...d.data() }))), fail);
    const u5 = onSnapshot(collection(db, "adminNotes"), (s) => {
      const m: Record<string, string> = {};
      s.docs.forEach((d) => { m[d.id] = String(d.data().text || ""); });
      setNotes(m);
    }, fail);
    return () => { u1(); u2(); u3(); u4(); u5(); };
  }, []);

  const today = todayKey();
  const validBookings = useMemo(() => bookings.filter((b) => isDateKey(b.startDate) && isDateKey(b.endDate)), [bookings]);

  // 장소 목록 (예약이 있는 장소만, 예약 많은 순)
  const venueOptions = useMemo(() => {
    const cnt = new Map<string, number>();
    validBookings.forEach((b) => { if (b.venueId) cnt.set(b.venueId, (cnt.get(b.venueId) || 0) + 1); });
    return Array.from(cnt.entries())
      .map(([id, count]) => ({ id, count, name: venues.find((v) => v.id === id)?.name || validBookings.find((b) => b.venueId === id)?.venueName || "이름 없음" }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [validBookings, venues]);

  const byVenue = useMemo(() => validBookings.filter((b) => !venueId || b.venueId === venueId), [validBookings, venueId]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, pending: 0, inspection: 0, payment: 0, done: 0, past: 0, closed: 0 };
    byVenue.forEach((b) => { const g = groupOf(b); c[g]++; if (g !== "closed") c.all++; });
    return c;
  }, [byVenue]);

  const runningToday = byVenue.filter((b) => b.status === "deposit_paid" && b.startDate! <= today && b.endDate! >= today);
  const newPhone = phoneReqs.filter((p) => p.status !== "done");
  const newSuggest = suggestions.filter((s) => s.status !== "reviewed");
  const inquiryCount = counts.pending + newPhone.length + newSuggest.length;

  // 목록·달력에 보일 예약 ("전체"는 취소·반려 제외)
  const shown = useMemo(() => byVenue.filter((b) => {
    const g = groupOf(b);
    return group === "all" ? g !== "closed" : g === group;
  }), [byVenue, group]);

  const listed = useMemo(() => {
    const arr = pickedDay
      ? shown.filter((b) => (b.startDate! <= pickedDay && b.endDate! >= pickedDay) || b.confirmedInspectionDate === pickedDay)
      : shown;
    // 다가오는 순 → 지난 건은 최근 순
    return [...arr].sort((a, b) => {
      const ap = a.endDate! < today, bp = b.endDate! < today;
      if (ap !== bp) return ap ? 1 : -1;
      return ap ? b.startDate!.localeCompare(a.startDate!) : a.startDate!.localeCompare(b.startDate!);
    });
  }, [shown, pickedDay, today]);

  // 달력: 주 단위로 나누고 막대를 겹치지 않는 줄(lane)에 배치.
  // 막대는 3줄까지 그리고, 4건 이상 겹치면 나머지는 "+N건 더보기"(누르면 오른쪽 목록에 그 날짜만)
  const MAX_LANES = 3;
  const weeks = useMemo(() => {
    const start = addDays(month, -month.getDay());
    const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
    const end = addDays(last, 6 - last.getDay());
    const out: { days: Date[]; bars: { b: Booking; s: number; e: number; lane: number }[]; hidden: number[] }[] = [];
    for (let ws = start; ws <= end; ws = addDays(ws, 7)) {
      const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
      const wsKey = toKey(days[0]);
      const weKey = toKey(days[6]);
      const segs = shown
        .filter((b) => b.startDate! <= weKey && b.endDate! >= wsKey)
        .map((b) => ({
          b,
          s: b.startDate! < wsKey ? 0 : parseDate(b.startDate!).getDay(),
          e: b.endDate! > weKey ? 6 : parseDate(b.endDate!).getDay(),
        }))
        .sort((x, y) => x.s - y.s || y.e - x.e);
      const laneEnds: number[] = [];
      const placed = segs.map((it) => {
        let lane = laneEnds.findIndex((le) => le < it.s);
        if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.e); } else laneEnds[lane] = it.e;
        return { ...it, lane };
      });
      const hidden = Array(7).fill(0);
      placed.filter((p) => p.lane >= MAX_LANES).forEach((p) => { for (let i = p.s; i <= p.e; i++) hidden[i]++; });
      out.push({ days, bars: placed.filter((p) => p.lane < MAX_LANES), hidden });
    }
    return out;
  }, [month, shown]);

  // 날짜별 확정 답사 (보라색 표시)
  const inspectionsOn = useMemo(() => {
    const m = new Map<string, Booking[]>();
    shown.forEach((b) => {
      if ((b.status === "confirmed" || b.status === "inspection_confirmed") && isDateKey(b.confirmedInspectionDate)) {
        m.set(b.confirmedInspectionDate, [...(m.get(b.confirmedInspectionDate) || []), b]);
      }
    });
    return m;
  }, [shown]);

  // "+N건 더보기": 오른쪽 목록을 그 날짜만 보이게. 목록이 달력 아래로 내려가는 좁은 화면이면 목록까지 스크롤
  const listRef = useRef<HTMLElement>(null);
  const showDay = (key: string) => {
    setPickedDay(key);
    if (window.matchMedia("(max-width: 1279px)").matches) {
      setTimeout(() => listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    }
  };

  const opened = bookings.find((b) => b.id === openId);
  const adminEmail = getAuth().currentUser?.email || "";

  const SummaryCard = ({ label, value, sub, color, onClick, active }: { label: string; value: number; sub: string; color: string; onClick: () => void; active: boolean }) => (
    <button type="button" onClick={onClick} className={`text-left bg-white rounded-2xl px-4 py-3.5 border-2 transition-colors ${active ? "border-[#3182F6]" : "border-transparent hover:border-[#E5E8EB]"}`}>
      <p className="text-[13px] font-bold text-[#6B7684]">{label}</p>
      <p className="text-[24px] font-bold leading-tight mt-0.5" style={{ color }}>{value}<span className="text-[15px] ml-0.5">건</span></p>
      <p className="text-[12px] font-medium text-[#8B95A1] truncate">{sub}</p>
    </button>
  );

  const togglePhoneDone = async (p: any) => {
    try { await updateDoc(doc(db, "phoneRequests", p.id), { status: p.status === "done" ? "new" : "done" }); }
    catch { alert("처리 상태를 바꾸지 못했어요."); }
  };

  return (
    <AdminSidebarLayout sections={[]} activeId="reservations" onSelect={() => { /* 로컬 탭 없음 */ }} adminEmail={adminEmail}>
      <main className="px-4 md:px-8 pt-6 md:pt-8 pb-20 max-w-[1400px]">
        <div className="mb-5">
          <p className="text-[14px] font-bold text-[#3182F6]">운영자 전용</p>
          <h1 className="text-[24px] md:text-[28px] font-bold text-[#191F28] tracking-tight">전체 예약 현황</h1>
          <p className="text-[14px] md:text-[15px] font-medium text-[#6B7684] mt-0.5 break-keep">모든 장소의 예약과 문의를 한 화면에서 봐요. 상태 변경은 "예약 · 답사" 메뉴에서 해요.</p>
        </div>

        {loadError && <div className="mb-4 px-4 py-3 bg-[#FFF0F0] rounded-xl text-[14px] font-bold text-[#F04452]">{loadError}</div>}

        {/* 요약 - 누르면 그 상태만 보기 */}
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5 mb-5">
          <SummaryCard label="오늘 수련회 진행중" value={runningToday.length} sub={runningToday.map((b) => b.venueName).join(", ") || "없음"} color="#00A661"
            active={false} onClick={() => { setView("bookings"); setGroup("done"); setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); setPickedDay(today); }} />
          <SummaryCard label="신청 대기" value={counts.pending} sub="승인 전 예약 · 답사 신청" color="#E67700" active={view === "bookings" && group === "pending"} onClick={() => { setView("bookings"); setGroup("pending"); setPickedDay(""); }} />
          <SummaryCard label="사전답사 진행중" value={counts.inspection} sub="답사 승인 · 날짜 확정" color="#7048E8" active={view === "bookings" && group === "inspection"} onClick={() => { setView("bookings"); setGroup("inspection"); setPickedDay(""); }} />
          <SummaryCard label="결제 대기" value={counts.payment} sub="예약금 결제 전" color="#F04452" active={view === "bookings" && group === "payment"} onClick={() => { setView("bookings"); setGroup("payment"); setPickedDay(""); }} />
          <SummaryCard label="예약 완료" value={counts.done} sub="다가오는 수련회" color="#3182F6" active={view === "bookings" && group === "done"} onClick={() => { setView("bookings"); setGroup("done"); setPickedDay(""); }} />
          <SummaryCard label="확인할 문의" value={inquiryCount} sub="신청 대기 · 전화 요청 · 제보" color="#191F28" active={view === "inquiries"} onClick={() => { setView("inquiries"); setPickedDay(""); }} />
        </div>

        {/* 보기 전환 + 필터 */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="flex bg-[#E5E8EB] p-1 rounded-xl">
            {([["bookings", "예약"], ["inquiries", `문의 ${inquiryCount}`]] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setView(id)} className={`h-8 px-4 rounded-lg text-[14px] font-bold transition-colors ${view === id ? "bg-white text-[#191F28] shadow-sm" : "text-[#6B7684]"}`}>{label}</button>
            ))}
          </div>
          {view === "bookings" && <VenuePicker venues={venueOptions} value={venueId} onChange={(id) => { setVenueId(id); setPickedDay(""); }} />}
        </div>

        {view === "bookings" && (
          <>
            <div className="flex gap-1.5 overflow-x-auto pb-1 mb-4">
              {GROUPS.map((g) => (
                <button key={g.id} type="button" onClick={() => { setGroup(g.id); setPickedDay(""); }}
                  className={`shrink-0 h-9 px-3.5 rounded-full text-[14px] font-bold border transition-colors ${group === g.id ? "bg-[#191F28] text-white border-[#191F28]" : "bg-white text-[#4E5968] border-[#E5E8EB] hover:bg-[#F9FAFB]"}`}>
                  {g.label} <span className={group === g.id ? "text-white/70" : "text-[#8B95A1]"}>{counts[g.id]}</span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[1.7fr_1fr] gap-5 items-start">
              {/* 달력 */}
              <section className="bg-white rounded-[24px] p-3 md:p-5">
                <div className="flex items-center justify-between mb-3">
                  <button type="button" onClick={() => { setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1)); setPickedDay(""); }} className="w-10 h-10 rounded-full hover:bg-[#F2F4F6] flex items-center justify-center" aria-label="이전 달"><ChevronLeft className="w-5 h-5 text-[#4E5968]" /></button>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[20px] font-bold text-[#191F28]"><span className="font-medium text-[#6B7684]">{month.getFullYear()}년 </span>{month.getMonth() + 1}월</h2>
                    <button type="button" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); setPickedDay(""); }} className="h-7 px-2.5 rounded-lg bg-[#F2F4F6] text-[12px] font-bold text-[#4E5968]">오늘</button>
                  </div>
                  <button type="button" onClick={() => { setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1)); setPickedDay(""); }} className="w-10 h-10 rounded-full hover:bg-[#F2F4F6] flex items-center justify-center" aria-label="다음 달"><ChevronRight className="w-5 h-5 text-[#4E5968]" /></button>
                </div>
                <div className="grid grid-cols-7 mb-1">
                  {WEEKDAYS.map((w, i) => (
                    <div key={w} className={`text-center text-[13px] font-bold py-1 ${i === 0 ? "text-[#F04452]" : i === 6 ? "text-[#3182F6]" : "text-[#8B95A1]"}`}>{w}</div>
                  ))}
                </div>
                {loading ? (
                  <div className="py-24 flex justify-center"><div className="w-8 h-8 border-[3px] border-[#E5E8EB] border-t-[#3182F6] rounded-full animate-spin" /></div>
                ) : (
                  <div className="space-y-1.5">
                    {weeks.map((week, wi) => {
                      // 칸 높이: 날짜(34px) + 막대 줄 수 × 28px + ("+N건"이 있으면 26px)
                      const lanes = week.bars.reduce((m, b) => Math.max(m, b.lane + 1), 0);
                      const anyHidden = week.hidden.some((n) => n > 0);
                      const cellH = Math.max(72, 34 + lanes * 28 + (anyHidden ? 26 : 8));
                      return (
                        <div key={wi} className="relative">
                          <div className="grid grid-cols-7 gap-1">
                            {week.days.map((d, di) => {
                              const key = toKey(d);
                              const inMonth = d.getMonth() === month.getMonth();
                              const insp = inspectionsOn.get(key);
                              const picked = pickedDay === key;
                              return (
                                <div key={key} role="button" tabIndex={0}
                                  onClick={() => setPickedDay(picked ? "" : key)}
                                  onKeyDown={(e) => { if (e.key === "Enter") setPickedDay(picked ? "" : key); }}
                                  className={`relative rounded-xl px-2 pt-1.5 cursor-pointer transition-colors ${inMonth ? "" : "opacity-30"} ${picked ? "bg-[#E8F3FF] ring-2 ring-[#3182F6]" : "hover:bg-[#F9FAFB]"}`}
                                  style={{ height: cellH }}>
                                  {/* 날짜 숫자는 항상 칸 맨 위 (예전엔 버튼이라 칸이 커지면 가운데로 내려와 막대와 겹쳤음) */}
                                  <span className={`text-[14px] font-bold leading-6 ${key === today ? "inline-flex w-6 h-6 items-center justify-center rounded-full bg-[#191F28] text-white" : di === 0 ? "text-[#F04452]" : di === 6 ? "text-[#3182F6]" : "text-[#333D4B]"}`}>{d.getDate()}</span>
                                  {insp && <span className="absolute top-1.5 right-1.5 px-1.5 rounded-md bg-[#F3F0FF] text-[11px] font-bold leading-5 text-[#7048E8]">답사 {insp.length}</span>}
                                  {week.hidden[di] > 0 && (
                                    <button type="button"
                                      onClick={(e) => { e.stopPropagation(); showDay(key); }}
                                      className="absolute left-1 right-1 h-[22px] rounded-md bg-[#F2F4F6] hover:bg-[#E5E8EB] text-[12px] font-bold text-[#4E5968] truncate"
                                      style={{ top: 34 + lanes * 28 }}>
                                      +{week.hidden[di]}건 더보기
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          <div className="absolute left-0 right-0 top-[34px] grid grid-cols-7 gap-1 pointer-events-none" style={{ gridAutoRows: "24px", rowGap: 4 }}>
                            {week.bars.map(({ b, s, e, lane }) => {
                              const g = groupStyle(groupOf(b));
                              const solid = b.status === "deposit_paid";
                              return (
                                <button type="button" key={b.id + wi} onClick={() => setOpenId(b.id)}
                                  className={`pointer-events-auto rounded-md text-[12px] md:text-[13px] font-bold px-2 flex items-center text-left truncate hover:brightness-95 ${solid ? "text-white" : "border border-dashed"}`}
                                  style={{ gridColumn: `${s + 1} / ${e + 2}`, gridRow: lane + 1, background: solid ? (groupOf(b) === "past" ? "#8B95A1" : g.color) : g.bg, color: solid ? undefined : g.color, borderColor: solid ? undefined : g.color }}
                                  title={`${b.venueName} · ${b.churchName || "예약"} (${STATUS_TEXT[b.status || ""] || b.status})`}>
                                  <span className="truncate">{b.venueName} · {b.churchName || "예약"}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-4 text-[12px] md:text-[13px] font-medium text-[#6B7684]">
                  <span className="flex items-center gap-1.5"><span className="w-4 h-3 rounded bg-[#3182F6]" /> 예약 완료 (확정)</span>
                  <span className="flex items-center gap-1.5"><span className="w-4 h-3 rounded border border-dashed border-[#E67700] bg-[#FFF4E5]" /> 진행중 (희망 날짜)</span>
                  <span className="flex items-center gap-1.5"><span className="px-1 rounded bg-[#F3F0FF] text-[11px] font-bold text-[#7048E8]">답사</span> 확정된 사전답사</span>
                  <span>막대를 누르면 상세 · 날짜나 "+N건 더보기"를 누르면 그날 일정만 보여요</span>
                </div>
              </section>

              {/* 목록 */}
              <section ref={listRef} className="scroll-mt-4">
                <div className="flex items-center justify-between mb-2.5">
                  <h2 className="text-[18px] font-bold text-[#191F28]">
                    {pickedDay ? `${md(pickedDay)} 일정` : "예약 목록"} <span className="text-[#8B95A1] font-medium">{listed.length}건</span>
                  </h2>
                  {pickedDay && <button type="button" onClick={() => setPickedDay("")} className="text-[13px] font-bold text-[#3182F6]">전체 보기</button>}
                </div>
                {listed.length === 0 ? (
                  <div className="py-14 text-center bg-white rounded-2xl text-[15px] font-medium text-[#8B95A1]">{loading ? "불러오는 중…" : "해당하는 예약이 없어요"}</div>
                ) : (
                  <div className="space-y-2">
                    {listed.map((b) => <BookingRow key={b.id} b={b} note={notes[`booking_${b.id}`]} onOpen={() => setOpenId(b.id)} />)}
                  </div>
                )}
              </section>
            </div>
          </>
        )}

        {view === "inquiries" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
            {/* 예약·답사 신청 대기 */}
            <section>
              <h2 className="text-[17px] font-bold text-[#191F28] mb-1">예약 · 답사 신청 대기 <span className="text-[#E67700]">{counts.pending}</span></h2>
              <p className="text-[13px] font-medium text-[#8B95A1] mb-2.5">교회가 장소 상세에서 신청하고 아직 승인 전인 건</p>
              <div className="space-y-2">
                {byVenue.filter((b) => b.status === "pending").sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)).map((b) => (
                  <BookingRow key={b.id} b={b} note={notes[`booking_${b.id}`]} onOpen={() => setOpenId(b.id)} />
                ))}
                {counts.pending === 0 && <div className="py-10 text-center bg-white rounded-2xl text-[14px] font-medium text-[#8B95A1]">대기 중인 신청이 없어요</div>}
              </div>
            </section>

            {/* 장소 등록 전화 요청 */}
            <section>
              <h2 className="text-[17px] font-bold text-[#191F28] mb-1">장소 등록 전화 요청 <span className="text-[#E67700]">{newPhone.length}</span></h2>
              <p className="text-[13px] font-medium text-[#8B95A1] mb-2.5">/register "전화 요청 번호 남기기" (이번 업데이트 이후 들어온 요청부터 보여요)</p>
              <div className="space-y-2">
                {[...phoneReqs].sort((a, b) => (a.status === "done" ? 1 : 0) - (b.status === "done" ? 1 : 0) || toMillis(b.createdAt) - toMillis(a.createdAt)).map((p) => (
                  <div key={p.id} className={`bg-white rounded-2xl px-4 py-3.5 border border-[#F2F4F6] ${p.status === "done" ? "opacity-60" : ""}`}>
                    <div className="flex items-start gap-2">
                      <div className="w-9 h-9 rounded-xl bg-[#E8F3FF] flex items-center justify-center shrink-0"><Phone className="w-4 h-4 text-[#3182F6]" /></div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[16px] font-bold text-[#191F28] truncate">{p.name || "이름 없음"}</p>
                        <a href={`tel:${p.phone}`} className="text-[15px] font-bold text-[#3182F6]">{p.phone || "번호 없음"}</a>
                        <p className="text-[13px] font-medium text-[#6B7684]">통화 편한 시간: {p.time || "-"}</p>
                        <p className="text-[12px] font-medium text-[#8B95A1]">{fmtTime(p.createdAt)}{p.email ? ` · ${p.email}` : ""}</p>
                      </div>
                      <button type="button" onClick={() => togglePhoneDone(p)} className={`shrink-0 h-8 px-2.5 rounded-lg text-[13px] font-bold flex items-center gap-1 ${p.status === "done" ? "bg-[#F2F4F6] text-[#6B7684]" : "bg-[#3182F6] text-white"}`}>
                        {p.status === "done" ? "처리됨" : <><Check className="w-3.5 h-3.5" />처리 완료</>}
                      </button>
                    </div>
                    <div className="mt-3"><NoteBox noteKey={`phone_${p.id}`} initial={notes[`phone_${p.id}`] || ""} compact /></div>
                  </div>
                ))}
                {phoneReqs.length === 0 && <div className="py-10 text-center bg-white rounded-2xl text-[14px] font-medium text-[#8B95A1]">아직 들어온 전화 요청이 없어요</div>}
              </div>
            </section>

            {/* 장소 추천 제보 */}
            <section>
              <h2 className="text-[17px] font-bold text-[#191F28] mb-1">장소 추천 제보 <span className="text-[#E67700]">{newSuggest.length}</span></h2>
              <p className="text-[13px] font-medium text-[#8B95A1] mb-2.5">확인 표시는 <Link to="/admin/venue-suggestions" className="text-[#3182F6] font-bold">장소 추천 제보</Link> 메뉴에서 해요</p>
              <div className="space-y-2">
                {[...suggestions].sort((a, b) => (a.status === "reviewed" ? 1 : 0) - (b.status === "reviewed" ? 1 : 0) || toMillis(b.createdAt) - toMillis(a.createdAt)).map((s) => (
                  <div key={s.id} className={`bg-white rounded-2xl px-4 py-3.5 border border-[#F2F4F6] ${s.status === "reviewed" ? "opacity-60" : ""}`}>
                    <div className="flex items-start gap-2">
                      <div className="w-9 h-9 rounded-xl bg-[#FFF4E5] flex items-center justify-center shrink-0"><Lightbulb className="w-4 h-4 text-[#E67700]" /></div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[16px] font-bold text-[#191F28] truncate">{s.venueName || "이름 없음"}</p>
                        {s.location && <p className="text-[13px] font-medium text-[#6B7684]">{s.location}</p>}
                        {s.contact && <p className="text-[13px] font-semibold text-[#333D4B]">연락처: {s.contact}</p>}
                        <p className="text-[12px] font-medium text-[#8B95A1]">{fmtTime(s.createdAt)} · {s.status === "reviewed" ? "확인함" : "새 제보"}</p>
                      </div>
                    </div>
                    <div className="mt-3"><NoteBox noteKey={`suggestion_${s.id}`} initial={notes[`suggestion_${s.id}`] || ""} compact /></div>
                  </div>
                ))}
                {suggestions.length === 0 && <div className="py-10 text-center bg-white rounded-2xl text-[14px] font-medium text-[#8B95A1]">제보가 없어요</div>}
              </div>
            </section>
          </div>
        )}
      </main>

      {opened && <BookingDetail b={opened} note={notes[`booking_${opened.id}`] || ""} onClose={() => setOpenId("")} />}
    </AdminSidebarLayout>
  );
}
