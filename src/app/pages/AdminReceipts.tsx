import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { addDoc, collection, deleteDoc, doc, onSnapshot, serverTimestamp, updateDoc } from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Download, FileText, Image as ImageIcon, Plus, Search, Trash2, X } from "lucide-react";
import { db } from "../lib/firebase";
import { showAlert, showConfirm } from "../lib/dialog";
import { AdminSidebarLayout } from "../components/admin/AdminSidebarLayout";

// 운영자 전용 "영수증 만들기" (/admin/receipts)
// - 예약을 고르면 칸이 자동으로 채워지고, 모든 칸은 직접 고칠 수 있다. (예약 데이터는 읽기만 한다)
// - 이미지(PNG) / PDF로 저장. 저장할 때 receipts 컬렉션에 기록이 남아 나중에 다시 열 수 있다. (관리자만 읽기/쓰기)
// - 로고: public/stayon_logo_black.png (없으면 글자 STAYON으로 대신 표시)

const LOGO_SRC = "/stayon_logo_black.png";
const PAPER_W = 794;  // A4 폭 (96dpi 기준 px)
const PAPER_H = 1123; // A4 높이

interface ReceiptRow { label: string; value: string; strong?: boolean }
interface ReceiptForm {
  churchName: string;
  issueDate: string;    // YYYY-MM-DD
  amountTitle: string;  // "영수 금액 (예약금)"
  amount: string;       // 숫자만
  rows: ReceiptRow[];
  statement: string;
  issuer: string;
  footnote: string;
}
interface SavedReceipt extends ReceiptForm {
  id: string;
  bookingId?: string;
  updatedAt?: { toMillis?: () => number };
}
interface BookingLite {
  id: string;
  type?: string;
  status?: string;
  churchName?: string;
  venueName?: string;
  startDate?: string;
  endDate?: string;
  bookingKind?: string;
  totalPrice?: number;
  depositPrice?: number;
  depositPercent?: number;
  createdAt?: unknown;
}

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const won = (n: number) => `${n.toLocaleString()}원`;
const onlyDigits = (s: string) => s.replace(/[^0-9]/g, "");
const dotDate = (k: string) => { const [y, m, d] = k.split("-").map(Number); return y ? `${y}. ${m}. ${d}.` : ""; };
const korDate = (k: string) => { const [y, m, d] = k.split("-").map(Number); return y ? `${y}년 ${m}월 ${d}일` : ""; };

// 20000 → "이만", 180000 → "십팔만", 1250000 → "백이십오만"
function koreanAmount(n: number) {
  if (!n) return "영";
  const digits = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
  const small = ["", "십", "백", "천"];
  const big = ["", "만", "억", "조"];
  let out = "";
  let group = 0;
  while (n > 0) {
    const chunk = n % 10000;
    if (chunk > 0) {
      let s = "";
      let c = chunk;
      for (let i = 0; i < 4 && c > 0; i++) {
        const dgt = c % 10;
        if (dgt) s = (dgt === 1 && i > 0 ? "" : digits[dgt]) + small[i] + s;
        c = Math.floor(c / 10);
      }
      out = s + big[group] + out;
    }
    n = Math.floor(n / 10000);
    group++;
  }
  return out;
}

const STATUS_TEXT: Record<string, string> = {
  pending: "신청 대기", confirmed: "답사 승인", inspection_confirmed: "답사 확정",
  approved: "결제 대기", deposit_paid: "예약 완료", rejected: "반려", cancelled: "취소",
};

function dateText(b: BookingLite) {
  if (!b.startDate) return "";
  const s = b.startDate.split("-").map(Number);
  if (!b.endDate || b.endDate === b.startDate) return `${s[0]}년 ${s[1]}월 ${s[2]}일`;
  const e = b.endDate.split("-").map(Number);
  const nights = Math.round((new Date(e[0], e[1] - 1, e[2]).getTime() - new Date(s[0], s[1] - 1, s[2]).getTime()) / 86400000);
  const tail = e[0] !== s[0] ? `${e[0]}년 ${e[1]}월 ${e[2]}일` : e[1] !== s[1] ? `${e[1]}월 ${e[2]}일` : `${e[2]}일`;
  return `${s[0]}년 ${s[1]}월 ${s[2]}일 ~ ${tail} (${nights}박 ${nights + 1}일)`;
}

const emptyForm = (): ReceiptForm => ({
  churchName: "",
  issueDate: todayKey(),
  amountTitle: "영수 금액 (예약금)",
  amount: "",
  rows: [
    { label: "이용 장소", value: "" },
    { label: "이용 목적", value: "수련회 장소 대여" },
    { label: "이용 일자", value: "" },
    { label: "총 이용 금액", value: "" },
    { label: "예약금", value: "", strong: true },
    { label: "결제 방법", value: "계좌이체" },
    { label: "잔금", value: "" },
  ],
  statement: "위 금액을 예약금으로 정히 영수합니다.",
  issuer: "교회 수련회 플랫폼 스테이온(STAYON)",
  footnote: "본 영수증은 예약금 입금 확인용으로 발행되었으며, 세금계산서·현금영수증을 대신하지 않습니다.",
});

function formFromBooking(b: BookingLite): ReceiptForm {
  const total = Number(b.totalPrice || 0);
  const deposit = Number(b.depositPrice || 0);
  const pct = Number(b.depositPercent || 0);
  const base = emptyForm();
  return {
    ...base,
    churchName: b.churchName || "",
    amount: deposit ? String(deposit) : "",
    rows: [
      { label: "이용 장소", value: b.venueName || "" },
      { label: "이용 목적", value: b.bookingKind === "dayTrip" ? "당일 수련회 장소 대여" : "수련회 장소 대여" },
      { label: "이용 일자", value: dateText(b) },
      { label: "총 이용 금액", value: total ? won(total) : "" },
      { label: pct > 0 ? `예약금 (${pct}%)` : "예약금", value: deposit ? `${won(deposit)}${b.status === "deposit_paid" ? " · 입금 완료" : ""}` : "", strong: true },
      { label: "결제 방법", value: "계좌이체" },
      { label: "잔금", value: total ? won(Math.max(0, total - deposit)) : "" },
    ],
  };
}

// ── 영수증 종이 (미리보기 = 저장되는 그림) ──
function ReceiptPaper({ f, paperRef }: { f: ReceiptForm; paperRef: RefObject<HTMLDivElement | null> }) {
  const [logoOk, setLogoOk] = useState(true);
  const amount = Number(f.amount || 0);
  return (
    <div ref={paperRef} style={{ width: PAPER_W, minHeight: PAPER_H }} className="bg-white text-[#191F28] px-[64px] pt-[56px] pb-[48px] flex flex-col">
      <div className="flex items-end justify-between">
        {logoOk
          ? <img src={LOGO_SRC} alt="STAYON" onError={() => setLogoOk(false)} className="h-[68px] w-auto object-contain" />
          : <span className="text-[52px] font-medium tracking-[0.04em] leading-none">STAYON</span>}
        <div className="text-right">
          <p className="text-[46px] font-black tracking-[0.3em] leading-none mr-[-0.3em]">영수증</p>
          <p className="text-[13px] tracking-[0.45em] text-[#4E5968] mt-3 mr-[-0.45em]">RECEIPT</p>
        </div>
      </div>
      <div className="h-[2px] bg-[#191F28] mt-6" />

      <div className="flex items-end justify-between mt-9">
        <p className="text-[24px] font-bold break-keep">{f.churchName || "교회명"} <span className="text-[19px] font-normal text-[#333D4B]">귀하</span></p>
        <p className="text-[14px] text-[#4E5968] shrink-0 ml-4">발행일 {dotDate(f.issueDate)}</p>
      </div>

      <div className="mt-7 bg-[#F4F4F3] rounded-[14px] px-9 py-7 flex items-center justify-between">
        <div>
          <p className="text-[15px] text-[#4E5968]">{f.amountTitle}</p>
          <p className="text-[16px] text-[#333D4B] mt-2">금 {koreanAmount(amount)} 원정</p>
        </div>
        <p className="text-[46px] font-black tracking-tight">₩{amount.toLocaleString()}</p>
      </div>

      <p className="text-[16px] font-bold mt-9 pb-3 border-b border-[#191F28]">거래 내역</p>
      <div>
        {f.rows.filter((r) => r.label || r.value).map((r, i, arr) => (
          <div key={i} className={`flex items-center justify-between gap-6 py-[22px] ${i < arr.length - 1 ? "border-b border-[#E5E8EB]" : ""}`}>
            <span className={`text-[17px] shrink-0 ${r.strong ? "font-bold text-[#191F28]" : "text-[#4E5968]"}`}>{r.label}</span>
            <span className={`text-[17px] text-right break-keep ${r.strong ? "font-bold" : ""}`}>{r.value}</span>
          </div>
        ))}
      </div>
      <div className="h-px bg-[#191F28]" />

      <div className="mt-auto pt-14 text-center">
        <p className="text-[19px] text-[#333D4B]">{f.statement}</p>
        <p className="text-[16px] text-[#4E5968] mt-5">{korDate(f.issueDate)}</p>
        <p className="text-[20px] font-bold mt-5">{f.issuer}</p>
        <p className="text-[12.5px] text-[#6B7684] mt-6 break-keep">{f.footnote}</p>
      </div>
    </div>
  );
}

// ── 입력칸 (모바일 16px: 아이폰 확대 방지) ──
function Field({ label, value, onChange, placeholder, suffix, inputMode }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; suffix?: string; inputMode?: "numeric";
}) {
  return (
    <label className="block">
      <span className="text-[13px] font-bold text-[#6B7684]">{label}</span>
      <div className="relative mt-1.5">
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} inputMode={inputMode}
          className={`w-full h-12 px-4 ${suffix ? "pr-10" : ""} bg-[#F9FAFB] border-2 border-transparent focus:border-[#3182F6] focus:bg-white rounded-xl text-[16px] md:text-[15px] font-bold text-[#191F28] outline-none transition-colors`} />
        {suffix && <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[14px] font-bold text-[#8B95A1]">{suffix}</span>}
      </div>
    </label>
  );
}

// 발행일 선택 - 브라우저 기본 날짜칸 대신 간단한 달력
function DatePickerField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  const [y0, m0] = value.split("-").map(Number);
  const [view, setView] = useState(new Date(y0 || new Date().getFullYear(), (m0 || new Date().getMonth() + 1) - 1, 1));
  const first = view.getDay();
  const total = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(first).fill(null), ...Array.from({ length: total }, (_, i) => i + 1)];
  return (
    <div className="relative">
      <span className="text-[13px] font-bold text-[#6B7684]">{label}</span>
      <button type="button" onClick={() => setOpen(!open)}
        className={`mt-1.5 w-full h-12 px-4 flex items-center justify-between rounded-xl border-2 text-[16px] md:text-[15px] font-bold transition-colors ${open ? "border-[#3182F6] bg-white" : "border-transparent bg-[#F9FAFB]"}`}>
        {korDate(value) || "날짜 선택"}
        <ChevronDown className={`w-4 h-4 text-[#8B95A1] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={{ duration: 0.15 }}
              className="absolute z-50 mt-2 w-full sm:w-[320px] bg-white rounded-2xl p-4 border border-[#F2F4F6] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)]">
              <div className="flex items-center justify-between mb-2">
                <button type="button" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))} className="w-9 h-9 rounded-full hover:bg-[#F2F4F6] font-bold text-[#4E5968]">‹</button>
                <span className="text-[15px] font-bold">{view.getFullYear()}년 {view.getMonth() + 1}월</span>
                <button type="button" onClick={() => setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))} className="w-9 h-9 rounded-full hover:bg-[#F2F4F6] font-bold text-[#4E5968]">›</button>
              </div>
              <div className="grid grid-cols-7 text-center text-[12px] font-bold text-[#B0B8C1] mb-1">{["일", "월", "화", "수", "목", "금", "토"].map((w) => <span key={w} className="py-1">{w}</span>)}</div>
              <div className="grid grid-cols-7 gap-1">
                {cells.map((d, i) => {
                  if (!d) return <span key={i} />;
                  const k = `${view.getFullYear()}-${String(view.getMonth() + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
                  return (
                    <button key={i} type="button" onClick={() => { onChange(k); setOpen(false); }}
                      className={`aspect-square rounded-xl text-[14px] font-bold ${k === value ? "bg-[#3182F6] text-white" : "text-[#333D4B] hover:bg-[#F2F8FF]"}`}>{d}</button>
                  );
                })}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// 예약 고르기 - 검색되는 드롭다운
function BookingPicker({ bookings, selectedId, onPick }: { bookings: BookingLite[]; selectedId: string; onPick: (b: BookingLite) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const picked = bookings.find((b) => b.id === selectedId);
  const list = bookings.filter((b) => !q || `${b.churchName} ${b.venueName}`.includes(q)).slice(0, 80);
  const label = (b: BookingLite) => `${b.churchName || "교회명 없음"} · ${b.venueName || "-"}`;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)}
        className={`w-full min-h-14 px-4 py-2.5 flex items-center justify-between gap-3 rounded-xl border-2 text-left transition-colors ${open ? "border-[#3182F6] bg-white" : "border-transparent bg-[#F9FAFB]"}`}>
        {picked ? (
          <span className="min-w-0">
            <span className="block text-[15px] font-bold text-[#191F28] truncate">{label(picked)}</span>
            <span className="block text-[13px] font-medium text-[#6B7684] truncate">{dateText(picked)} · {STATUS_TEXT[picked.status || ""] || picked.status}</span>
          </span>
        ) : <span className="text-[15px] font-bold text-[#B0B8C1]">예약을 골라주세요 (안 골라도 직접 입력 가능)</span>}
        <ChevronDown className={`w-4 h-4 shrink-0 text-[#8B95A1] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
            <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={{ duration: 0.15 }}
              className="absolute z-50 mt-2 w-full bg-white rounded-2xl p-2 border border-[#F2F4F6] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.2)]">
              <div className="relative mb-1.5">
                <Search className="w-4 h-4 text-[#B0B8C1] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="교회명 또는 장소명으로 찾기"
                  className="w-full h-11 pl-10 pr-3 bg-[#F9FAFB] rounded-xl text-[16px] md:text-[14px] font-bold outline-none" />
              </div>
              <div className="max-h-[320px] overflow-y-auto">
                {list.length === 0 && <p className="py-8 text-center text-[14px] font-bold text-[#8B95A1]">찾는 예약이 없어요</p>}
                {list.map((b) => (
                  <button key={b.id} type="button" onClick={() => { onPick(b); setOpen(false); setQ(""); }}
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors ${b.id === selectedId ? "bg-[#F2F8FF]" : "hover:bg-[#F2F4F6]"}`}>
                    <span className="min-w-0">
                      <span className="block text-[14px] font-bold text-[#191F28] truncate">{label(b)}</span>
                      <span className="block text-[12px] font-medium text-[#6B7684] truncate">{dateText(b)} · {STATUS_TEXT[b.status || ""] || b.status}</span>
                    </span>
                    {b.id === selectedId && <Check className="w-4 h-4 text-[#3182F6] shrink-0" strokeWidth={3} />}
                  </button>
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

const millis = (v: unknown) => {
  if (!v) return 0;
  if (typeof v === "string") return new Date(v).getTime() || 0;
  const t = v as { toMillis?: () => number };
  return t.toMillis ? t.toMillis() : 0;
};

export function AdminReceipts() {
  const [tab, setTab] = useState<"make" | "history">("make");
  const [form, setForm] = useState<ReceiptForm>(emptyForm);
  const [bookingId, setBookingId] = useState("");
  const [currentId, setCurrentId] = useState(""); // 지금 고치는 영수증 기록 id (새 영수증이면 "")
  const [bookings, setBookings] = useState<BookingLite[]>([]);
  const [receipts, setReceipts] = useState<SavedReceipt[]>([]);
  const [busy, setBusy] = useState<"" | "png" | "pdf" | "save">("");
  const paperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const u1 = onSnapshot(collection(db, "bookings"), (s) => {
      setBookings(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<BookingLite, "id">) }))
        .filter((b) => b.type !== "inspection")
        .sort((a, b) => millis(b.createdAt) - millis(a.createdAt)));
    });
    const u2 = onSnapshot(collection(db, "receipts"), (s) => {
      setReceipts(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SavedReceipt, "id">) }))
        .sort((a, b) => millis(b.updatedAt) - millis(a.updatedAt)));
    });
    return () => { u1(); u2(); };
  }, []);

  // 미리보기 축소: 화면 폭에 맞게 종이를 줄여서 보여준다 (저장은 원래 크기)
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.6);
  const [paperH, setPaperH] = useState(PAPER_H);
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (boxRef.current) setScale(Math.min(1, boxRef.current.clientWidth / PAPER_W));
      if (paperRef.current) setPaperH(paperRef.current.offsetHeight);
    });
    if (boxRef.current) ro.observe(boxRef.current);
    if (paperRef.current) ro.observe(paperRef.current);
    return () => ro.disconnect();
  }, [tab]);

  const set = <K extends keyof ReceiptForm>(k: K, v: ReceiptForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const setRow = (i: number, patch: Partial<ReceiptRow>) => setForm((f) => ({ ...f, rows: f.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  const startNew = () => { setForm(emptyForm()); setBookingId(""); setCurrentId(""); setTab("make"); };

  const saveRecord = async () => {
    const data = { ...form, bookingId, updatedAt: serverTimestamp(), updatedBy: getAuth().currentUser?.email || "" };
    if (currentId) {
      await updateDoc(doc(db, "receipts", currentId), data);
    } else {
      const ref = await addDoc(collection(db, "receipts"), { ...data, createdAt: serverTimestamp() });
      setCurrentId(ref.id);
    }
  };

  const fileBase = `영수증_${(form.churchName || "교회").replace(/[\\/:*?"<>|\s]/g, "")}_${form.issueDate}`;

  const exportImage = async (kind: "png" | "pdf") => {
    if (!paperRef.current) return;
    if (!form.churchName.trim() || !Number(form.amount)) {
      await showAlert("교회명과 영수 금액을 먼저 입력해주세요.");
      return;
    }
    setBusy(kind);
    try {
      await saveRecord();
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(paperRef.current, { pixelRatio: 3, backgroundColor: "#ffffff", cacheBust: true });
      if (kind === "png") {
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `${fileBase}.png`;
        a.click();
      } else {
        const { jsPDF } = await import("jspdf");
        const w = paperRef.current.offsetWidth;
        const h = paperRef.current.offsetHeight;
        const pdfH = Math.max(297, (210 * h) / w); // 내용이 길면 A4보다 길게
        const pdf = new jsPDF({ unit: "mm", format: [210, pdfH] });
        pdf.addImage(dataUrl, "PNG", 0, 0, 210, (210 * h) / w);
        pdf.save(`${fileBase}.pdf`);
      }
    } catch (e) {
      console.error(e);
      await showAlert("저장 중 오류가 났어요. 다시 시도해주세요.");
    } finally {
      setBusy("");
    }
  };

  const saveOnly = async () => {
    setBusy("save");
    try { await saveRecord(); await showAlert("기록을 저장했어요."); }
    catch (e) { console.error(e); await showAlert("기록 저장 중 오류가 났어요."); }
    finally { setBusy(""); }
  };

  const openSaved = (r: SavedReceipt) => {
    const base = emptyForm();
    setForm({
      churchName: r.churchName ?? base.churchName,
      issueDate: r.issueDate ?? base.issueDate,
      amountTitle: r.amountTitle ?? base.amountTitle,
      amount: r.amount ?? "",
      rows: Array.isArray(r.rows) ? r.rows : base.rows,
      statement: r.statement ?? base.statement,
      issuer: r.issuer ?? base.issuer,
      footnote: r.footnote ?? base.footnote,
    });
    setBookingId(r.bookingId || "");
    setCurrentId(r.id);
    setTab("make");
  };

  const removeSaved = async (r: SavedReceipt) => {
    if (!(await showConfirm(`${r.churchName || "이"} 영수증 기록을 삭제할까요?`))) return;
    await deleteDoc(doc(db, "receipts", r.id));
    if (currentId === r.id) setCurrentId("");
  };

  const amountNum = Number(form.amount || 0);
  const adminEmail = getAuth().currentUser?.email || "";
  const historyCount = useMemo(() => receipts.length, [receipts]);

  return (
    <AdminSidebarLayout sections={[]} activeId="receipts" onSelect={() => { /* 로컬 탭 없음 */ }} adminEmail={adminEmail}>
      <main className="px-4 md:px-8 pt-6 md:pt-8 pb-20 max-w-[1400px]">
        <div className="mb-5">
          <p className="text-[14px] font-bold text-[#3182F6]">운영자 전용</p>
          <h1 className="text-[26px] md:text-[30px] font-bold text-[#191F28] mt-1">영수증 만들기</h1>
          <p className="text-[15px] font-medium text-[#6B7684] mt-1 break-keep">예약을 고르면 내용이 자동으로 채워져요. 칸은 모두 고칠 수 있고, 이미지나 PDF로 저장하면 기록이 남아요.</p>
        </div>

        <div className="inline-flex p-1 bg-[#F2F4F6] rounded-xl mb-5">
          {([["make", "영수증 만들기"], ["history", `발행한 영수증 ${historyCount}`]] as const).map(([k, t]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`h-10 px-4 rounded-lg text-[15px] font-bold transition-colors ${tab === k ? "bg-white text-[#191F28] shadow-sm" : "text-[#6B7684]"}`}>{t}</button>
          ))}
        </div>

        {tab === "history" ? (
          <section className="bg-white rounded-[24px] p-4 md:p-6">
            {receipts.length === 0 ? (
              <div className="py-16 text-center">
                <p className="text-[16px] font-bold text-[#4E5968]">아직 발행한 영수증이 없어요</p>
                <button type="button" onClick={startNew} className="mt-4 h-11 px-5 rounded-xl bg-[#3182F6] text-white text-[15px] font-bold">영수증 만들기</button>
              </div>
            ) : (
              <div className="divide-y divide-[#F2F4F6]">
                {receipts.map((r) => (
                  <div key={r.id} className="py-3.5 flex items-center gap-3">
                    <button type="button" onClick={() => openSaved(r)} className="flex-1 min-w-0 text-left">
                      <p className="text-[16px] font-bold text-[#191F28] truncate">{r.churchName || "교회명 없음"} <span className="font-medium text-[#6B7684]">· {r.rows?.[0]?.value || "-"}</span></p>
                      <p className="text-[13px] font-medium text-[#8B95A1] mt-0.5">발행일 {dotDate(r.issueDate || "")} · ₩{Number(r.amount || 0).toLocaleString()}</p>
                    </button>
                    <button type="button" onClick={() => openSaved(r)} className="h-9 px-3.5 rounded-lg bg-[#F2F4F6] text-[14px] font-bold text-[#4E5968] shrink-0">열기</button>
                    <button type="button" onClick={() => removeSaved(r)} className="w-9 h-9 rounded-lg hover:bg-[#FFF0F0] flex items-center justify-center shrink-0" aria-label="삭제">
                      <Trash2 className="w-4 h-4 text-[#F04452]" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-5 items-start">
            {/* 입력 */}
            <section className="bg-white rounded-[24px] p-4 md:p-6 space-y-6">
              <div className="flex items-center justify-between">
                <p className="text-[14px] font-bold text-[#8B95A1]">{currentId ? "저장된 영수증을 고치는 중이에요" : "새 영수증"}</p>
                {currentId && <button type="button" onClick={startNew} className="h-9 px-3 rounded-lg bg-[#F2F4F6] text-[13px] font-bold text-[#4E5968] flex items-center gap-1"><Plus className="w-4 h-4" />새로 만들기</button>}
              </div>

              <div>
                <p className="text-[17px] font-bold text-[#191F28] mb-2.5">1. 예약 고르기</p>
                <BookingPicker bookings={bookings} selectedId={bookingId}
                  onPick={(b) => { setBookingId(b.id); setForm((f) => ({ ...formFromBooking(b), issueDate: f.issueDate })); }} />
              </div>

              <div className="space-y-4">
                <p className="text-[17px] font-bold text-[#191F28]">2. 내용 확인 · 수정</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="받는 교회 (귀하)" value={form.churchName} onChange={(v) => set("churchName", v)} placeholder="예: 하나드림교회(수지)" />
                  <DatePickerField label="발행일" value={form.issueDate} onChange={(v) => set("issueDate", v)} />
                  <Field label="금액 제목" value={form.amountTitle} onChange={(v) => set("amountTitle", v)} />
                  <Field label="영수 금액" value={form.amount ? Number(form.amount).toLocaleString() : ""} onChange={(v) => set("amount", onlyDigits(v))} placeholder="0" suffix="원" inputMode="numeric" />
                </div>
                {amountNum > 0 && <p className="text-[13px] font-bold text-[#6B7684] -mt-1">영수증에는 "금 {koreanAmount(amountNum)} 원정"으로 적혀요</p>}
              </div>

              <div>
                <p className="text-[15px] font-bold text-[#4E5968] mb-2">거래 내역</p>
                <div className="space-y-2">
                  {form.rows.map((r, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} placeholder="항목"
                        className="w-[34%] h-11 px-3 bg-[#F9FAFB] border-2 border-transparent focus:border-[#3182F6] focus:bg-white rounded-xl text-[16px] md:text-[14px] font-bold text-[#4E5968] outline-none" />
                      <input value={r.value} onChange={(e) => setRow(i, { value: e.target.value })} placeholder="내용"
                        className="flex-1 min-w-0 h-11 px-3 bg-[#F9FAFB] border-2 border-transparent focus:border-[#3182F6] focus:bg-white rounded-xl text-[16px] md:text-[14px] font-bold text-[#191F28] outline-none" />
                      <button type="button" onClick={() => setForm((f) => ({ ...f, rows: f.rows.filter((_, j) => j !== i) }))}
                        className="w-9 h-9 rounded-lg hover:bg-[#F2F4F6] flex items-center justify-center shrink-0" aria-label="이 줄 삭제">
                        <X className="w-4 h-4 text-[#8B95A1]" />
                      </button>
                    </div>
                  ))}
                </div>
                <button type="button" onClick={() => setForm((f) => ({ ...f, rows: [...f.rows, { label: "", value: "" }] }))}
                  className="mt-2 h-10 px-3 rounded-lg text-[14px] font-bold text-[#3182F6] hover:bg-[#F2F8FF] flex items-center gap-1"><Plus className="w-4 h-4" />줄 추가</button>
              </div>

              <div className="space-y-3">
                <p className="text-[15px] font-bold text-[#4E5968]">아래 문구</p>
                <Field label="영수 문구" value={form.statement} onChange={(v) => set("statement", v)} />
                <Field label="발행처" value={form.issuer} onChange={(v) => set("issuer", v)} />
                <Field label="안내 문구 (작은 글씨)" value={form.footnote} onChange={(v) => set("footnote", v)} />
              </div>
            </section>

            {/* 미리보기 + 저장 */}
            <section className="xl:sticky xl:top-6 space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <button type="button" disabled={!!busy} onClick={() => exportImage("png")}
                  className="h-12 rounded-xl bg-[#3182F6] hover:bg-[#1B64DA] text-white text-[15px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">
                  {busy === "png" ? <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" /> : <ImageIcon className="w-4 h-4" />}이미지 저장
                </button>
                <button type="button" disabled={!!busy} onClick={() => exportImage("pdf")}
                  className="h-12 rounded-xl bg-[#191F28] hover:bg-[#333D4B] text-white text-[15px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">
                  {busy === "pdf" ? <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" /> : <FileText className="w-4 h-4" />}PDF 저장
                </button>
                <button type="button" disabled={!!busy} onClick={saveOnly}
                  className="h-12 rounded-xl bg-white border border-[#E5E8EB] hover:bg-[#F9FAFB] text-[#4E5968] text-[15px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-50">
                  <Download className="w-4 h-4" />기록만 저장
                </button>
              </div>
              <div ref={boxRef} className="bg-[#E5E8EB] rounded-[20px] p-0 overflow-hidden">
                <div style={{ height: paperH * scale }}>
                  <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", width: PAPER_W }}>
                    <ReceiptPaper f={form} paperRef={paperRef} />
                  </div>
                </div>
              </div>
              <p className="text-[13px] font-medium text-[#8B95A1] break-keep">미리보기는 화면에 맞게 줄여서 보여줘요. 저장하면 A4 크기로 선명하게 저장돼요.</p>
            </section>
          </div>
        )}
      </main>
    </AdminSidebarLayout>
  );
}

export default AdminReceipts;
