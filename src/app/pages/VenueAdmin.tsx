import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../lib/firebase";
import { collection, doc, onSnapshot, query, where } from "firebase/firestore";
import { useAuth } from "../lib/AuthContext";
import { loginWithGoogle } from "../lib/auth";
import { VenueBlockRequestModal } from "../components/VenueBlockRequestModal";
import { MyVenueCoreManagerTab } from "../components/MyVenueCoreManagerTab";
import { AdminSidebarLayout, type AdminNavSection } from "../components/admin/AdminSidebarLayout";
import { ChevronLeft, ChevronRight, Lock, KeyRound, CalendarX2, Loader2, Info, Check, CalendarDays, Pencil, Building2 } from "lucide-react";

// 장소 관리자 화면 (/venue-admin) - 각 교회 장소 담당자 목사님께 전달하는 화면.
// 예약이 많아져도 한눈에 보이도록 "달력 + 예약 상세 + 금액 합계"로 보여준다.
// - 들어갈 때마다 장소 관리자 전용 비밀번호를 확인한다 (입장권은 이 화면 메모리에만, 새로고침하면 다시 입력).
// - 예약금 결제 완료 예약만, 신청자 연락처는 보여주지 않는다 (연락은 스테이온을 통해서).
// - 날짜 막기는 기존 "사유 작성 → 스테이온 승인" 신청(VenueBlockRequestModal)을 그대로 쓴다.
// 데이터는 모두 서버 함수(functions/src/venueAdmin.ts)를 거쳐서만 읽는다.

type VenueLite = { id: string; venueName: string };
type AdminVenue = { id: string; venueName: string; location: string; capacity: number; blockedDates: string[] };
type AdminBooking = {
  id: string;
  churchName: string;
  denomination: string;
  department: string;
  departmentDetail: string;
  contactName: string;
  attendees: number;
  startDate: string;
  endDate: string;
  depositPrice: number;
  balancePrice: number;
  totalPrice: number;
};

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
// 예약(교회)마다 돌아가며 쓰는 색 - [진한 색, 연한 배경]
const COLORS: [string, string][] = [
  ["#3182F6", "#E8F3FF"], ["#00A661", "#E3F7EC"], ["#FF8A00", "#FFF1E0"], ["#8B5CF6", "#F1ECFF"],
  ["#F04452", "#FFECEE"], ["#0EA5E9", "#E3F5FD"], ["#EC4899", "#FDEAF4"], ["#14B8A6", "#E0F7F4"],
];

const parseDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
const toKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const nightsOf = (b: AdminBooking) =>
  Math.round((parseDate(b.endDate).getTime() - parseDate(b.startDate).getTime()) / 86400000);
const shortDate = (s: string) => {
  const d = parseDate(s);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
};
const won = (n: number) => `${(Number(n) || 0).toLocaleString()}원`;
const todayKey = () => toKey(new Date());

export function VenueAdmin() {
  const { user, loading: authLoading } = useAuth() as any;
  const [searchParams] = useSearchParams();

  // 입장 단계
  const [statusLoading, setStatusLoading] = useState(true);
  const [hasPassword, setHasPassword] = useState(false);
  const [venues, setVenues] = useState<VenueLite[]>([]);
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [gateError, setGateError] = useState("");
  const [gateBusy, setGateBusy] = useState(false);

  // 화면 데이터
  const [venueId, setVenueId] = useState("");
  const [venue, setVenue] = useState<AdminVenue | null>(null);
  const [bookings, setBookings] = useState<AdminBooking[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState("");
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [showPast, setShowPast] = useState(false);
  const [isBlockOpen, setIsBlockOpen] = useState(false);
  // 왼쪽 메뉴: 예약 달력 / 장소 정보·사진 수정
  const [view, setView] = useState<"calendar" | "info">("calendar");
  // 장소 정보·사진 수정 화면용 전체 장소 문서 (venues는 원래 공개 읽기)
  const [fullVenue, setFullVenue] = useState<any>(null);

  useEffect(() => {
    if (!token || !venueId) { setFullVenue(null); return; }
    return onSnapshot(doc(db, "venues", venueId), (snap) => setFullVenue(snap.exists() ? { id: snap.id, ...snap.data() } : null));
  }, [token, venueId]);

  // 실시간 반영: 예약 원본(bookings)은 개인정보 때문에 잠겨 있어서 직접 못 읽는다.
  // 대신 날짜만 담긴 공개용 목록(bookingCalendar)을 "신호"로 지켜보다가, 이 장소 예약이 생기거나
  // 바뀌면 서버(getVenueAdminData)에서 다시 받아온다. 교회가 예약금 결제를 마치는 순간
  // 새로고침 없이 달력·상세·합계에 바로 나타난다. (첫 신호는 이미 loadData로 받았으니 건너뜀)
  useEffect(() => {
    if (!token || !venue || venue.id !== venueId) return;
    let first = true;
    return onSnapshot(query(collection(db, "bookingCalendar"), where("venueId", "==", venueId)), () => {
      if (first) { first = false; return; }
      httpsCallable(functions, "getVenueAdminData")({ token, venueId })
        .then((res: any) => {
          const r = res.data || {};
          if (r.success) setBookings(r.bookings || []);
          else if (r.expired) { setToken(""); setGateError(r.error); }
        })
        .catch(() => { /* 다음 신호 때 다시 받아온다 */ });
    });
  }, [token, venue?.id, venueId]);

  // 막힌 날짜도 실시간 (스테이온이 차단 신청을 승인하면 바로 회색으로)
  useEffect(() => {
    if (!fullVenue) return;
    setVenue((v) => (v && v.id === fullVenue.id ? { ...v, blockedDates: Array.isArray(fullVenue.blockedDates) ? fullVenue.blockedDates : [] } : v));
  }, [fullVenue]);

  useEffect(() => {
    if (!user) { setStatusLoading(false); return; }
    setStatusLoading(true);
    httpsCallable(functions, "venueAdminStatus")({})
      .then((res: any) => {
        const r = res.data || {};
        if (!r.success) { setGateError(r.error || "처리 중 오류가 발생했습니다."); return; }
        setHasPassword(!!r.hasPassword);
        const list: VenueLite[] = r.venues || [];
        setVenues(list);
        const wanted = searchParams.get("venue");
        setVenueId(list.find((v) => v.id === wanted)?.id || list[0]?.id || "");
      })
      .catch(() => setGateError("처리 중 오류가 발생했습니다."))
      .finally(() => setStatusLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const loadData = async (t = token, id = venueId) => {
    if (!t || !id) return;
    setDataLoading(true);
    setDataError("");
    try {
      const res: any = await httpsCallable(functions, "getVenueAdminData")({ token: t, venueId: id });
      const r = res.data || {};
      if (!r.success) {
        if (r.expired) { setToken(""); setGateError(r.error); return; }
        setDataError(r.error || "불러오지 못했어요.");
        return;
      }
      setVenue(r.venue);
      setBookings(r.bookings || []);
      // 첫 화면은 다가오는 첫 예약이 있는 달로
      const next = (r.bookings || []).find((b: AdminBooking) => b.endDate >= todayKey());
      if (next && id !== venue?.id) { const d = parseDate(next.startDate); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }
    } catch {
      setDataError("불러오지 못했어요.");
    } finally {
      setDataLoading(false);
    }
  };

  useEffect(() => { if (token && venueId) loadData(token, venueId); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, venueId]);

  const handleGate = async () => {
    setGateError("");
    if (!hasPassword) {
      if (password.length < 6) { setGateError("비밀번호는 6자 이상으로 정해주세요."); return; }
      if (password !== passwordConfirm) { setGateError("두 비밀번호가 서로 달라요."); return; }
    } else if (!password) { setGateError("비밀번호를 입력해주세요."); return; }
    setGateBusy(true);
    try {
      const fn = httpsCallable(functions, hasPassword ? "verifyVenueAdminPassword" : "setVenueAdminPassword");
      const res: any = await fn({ password });
      const r = res.data || {};
      if (!r.success) { setGateError(r.error || "처리 중 오류가 발생했습니다."); return; }
      setHasPassword(true);
      setPassword("");
      setPasswordConfirm("");
      setToken(r.token);
    } catch {
      setGateError("처리 중 오류가 발생했습니다.");
    } finally {
      setGateBusy(false);
    }
  };

  const handleUnblock = async (dateStr: string) => {
    if (!venue) return;
    try {
      const res: any = await httpsCallable(functions, "manageMyVenueCore")({ venueId: venue.id, action: "toggleBlockedDate", dateStr, isCurrentlyBlocked: true });
      if (res.data?.success) setVenue((v) => (v ? { ...v, blockedDates: v.blockedDates.filter((d) => d !== dateStr) } : v));
    } catch { /* 모달 안에서 다시 시도할 수 있음 */ }
  };

  // 예약마다 색 (시작일 순서대로)
  const colorOf = useMemo(() => {
    const m = new Map<string, [string, string]>();
    bookings.forEach((b, i) => m.set(b.id, COLORS[i % COLORS.length]));
    return m;
  }, [bookings]);

  const upcoming = bookings.filter((b) => b.endDate >= todayKey());
  const past = bookings.filter((b) => b.endDate < todayKey());
  const sum = (list: AdminBooking[], k: "depositPrice" | "balancePrice" | "totalPrice") => list.reduce((a, b) => a + (b[k] || 0), 0);

  // 달력: 그 달을 주 단위로 나누고, 주마다 예약 막대를 겹치지 않는 줄(lane)에 넣는다.
  const weeks = useMemo(() => {
    const first = month;
    const start = addDays(first, -first.getDay());
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const end = addDays(last, 6 - last.getDay());
    const out: { days: Date[]; bars: { b: AdminBooking; s: number; e: number; lane: number }[] }[] = [];
    for (let ws = start; ws <= end; ws = addDays(ws, 7)) {
      const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
      const wsKey = toKey(days[0]);
      const weKey = toKey(days[6]);
      const segs = bookings
        .filter((b) => b.startDate <= weKey && b.endDate >= wsKey)
        .map((b) => ({
          b,
          s: b.startDate < wsKey ? 0 : parseDate(b.startDate).getDay(),
          e: b.endDate > weKey ? 6 : parseDate(b.endDate).getDay(),
        }))
        .sort((x, y) => x.s - y.s || y.e - x.e);
      const laneEnds: number[] = [];
      const bars = segs.map((it) => {
        let lane = laneEnds.findIndex((le) => le < it.s);
        if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.e); } else laneEnds[lane] = it.e;
        return { ...it, lane };
      });
      out.push({ days, bars });
    }
    return out;
  }, [month, bookings]);

  const bookedOn = (key: string) => bookings.find((b) => key >= b.startDate && key <= b.endDate);

  // ───────── 입장 전 화면들 ─────────
  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-[#F2F4F6] flex flex-col items-center justify-center px-4 py-12">
      <p className="mb-4 text-[15px] font-bold text-[#191F28]">STAYON <span className="text-[#3182F6]">장소 관리자</span></p>
      <div className="w-full max-w-[400px] bg-white rounded-[24px] p-6 md:p-7">{children}</div>
    </div>
  );

  if (authLoading || statusLoading) {
    return shell(<div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-[#3182F6]" /></div>);
  }

  if (!user) {
    return shell(
      <>
        <h1 className="text-[22px] font-bold text-[#191F28]">장소 관리자 화면</h1>
        <p className="text-[15px] font-medium text-[#4E5968] mt-1.5 mb-5 break-keep">스테이온에 로그인한 뒤 이용할 수 있어요.</p>
        <button type="button" onClick={loginWithGoogle} className="w-full h-[52px] bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-xl font-bold text-[16px] transition-colors">로그인하기</button>
      </>
    );
  }

  // 서버 연결 실패 - "장소가 없어요"와 헷갈리지 않게 따로 안내
  if (venues.length === 0 && gateError) {
    return shell(
      <>
        <h1 className="text-[22px] font-bold text-[#191F28]">잠시 연결이 안 돼요</h1>
        <p className="text-[15px] font-medium text-[#4E5968] mt-1.5 mb-5 break-keep">
          잠시 후 다시 시도해주세요. 계속 안 되면 스테이온 고객센터(0502-1937-0615)로 연락주세요.
        </p>
        <button type="button" onClick={() => window.location.reload()} className="w-full h-12 bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-xl font-bold text-[15px] transition-colors">다시 시도</button>
      </>
    );
  }

  if (venues.length === 0) {
    return shell(
      <>
        <h1 className="text-[22px] font-bold text-[#191F28]">관리하는 장소가 없어요</h1>
        <p className="text-[15px] font-medium text-[#4E5968] mt-1.5 mb-5 break-keep">
          장소 등록이 승인된 계정으로 로그인해주세요. 계정이 다르다면 스테이온에 문의해주세요.
        </p>
        <Link to="/" className="w-full h-12 bg-[#F2F4F6] text-[#4E5968] rounded-xl font-bold text-[15px] flex items-center justify-center">스테이온으로</Link>
      </>
    );
  }

  if (!token) {
    return shell(
      <form onSubmit={(e) => { e.preventDefault(); handleGate(); }}>
        <div className="w-12 h-12 rounded-2xl bg-[#E8F3FF] flex items-center justify-center mb-4">
          {hasPassword ? <Lock className="w-6 h-6 text-[#3182F6]" /> : <KeyRound className="w-6 h-6 text-[#3182F6]" />}
        </div>
        <h1 className="text-[22px] font-bold text-[#191F28]">{hasPassword ? "장소 관리자 비밀번호" : "비밀번호 만들기"}</h1>
        <p className="text-[15px] font-medium text-[#4E5968] mt-1.5 mb-5 break-keep">
          {hasPassword
            ? "들어올 때마다 한 번씩 확인해요."
            : "장소 관리자 화면에 들어올 때 쓸 비밀번호를 정해주세요. 스테이온도 알 수 없게 암호화해서 보관해요."}
        </p>
        <label className="block text-[14px] font-bold text-[#4E5968] mb-2">비밀번호</label>
        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={hasPassword ? "비밀번호 입력" : "6자 이상"}
          autoComplete={hasPassword ? "current-password" : "new-password"}
          className="w-full h-12 px-4 bg-[#F2F4F6] rounded-xl text-[16px] font-medium text-[#191F28] outline-none border border-transparent focus:border-[#3182F6] focus:bg-white transition-colors"
        />
        {/* 입력칸 글씨는 16px 이상: 15px 이하면 아이폰 Safari가 입력할 때 화면을 확대하고 그대로 남는다 */}
        {!hasPassword && (
          <>
            <label className="block text-[14px] font-bold text-[#4E5968] mb-2 mt-4">비밀번호 확인</label>
            <input
              type="password"
              value={passwordConfirm}
              onChange={(e) => setPasswordConfirm(e.target.value)}
              placeholder="한 번 더 입력"
              autoComplete="new-password"
              className="w-full h-12 px-4 bg-[#F2F4F6] rounded-xl text-[16px] font-medium text-[#191F28] outline-none border border-transparent focus:border-[#3182F6] focus:bg-white transition-colors"
            />
          </>
        )}
        {gateError && <p className="mt-3 text-[14px] font-bold text-[#F04452] break-keep">{gateError}</p>}
        <button type="submit" disabled={gateBusy} className="w-full h-[52px] mt-5 bg-[#3182F6] hover:bg-[#1B64DA] disabled:opacity-60 text-white rounded-xl font-bold text-[16px] flex items-center justify-center gap-2 transition-colors">
          {gateBusy && <Loader2 className="w-5 h-5 animate-spin" />} {hasPassword ? "들어가기" : "만들고 들어가기"}
        </button>
        {hasPassword && (
          <p className="mt-4 text-center text-[13px] font-medium text-[#8B95A1] break-keep">
            비밀번호를 잊으셨다면 스테이온 고객센터(0502-1937-0615)로 연락주세요. 초기화해 드려요.
          </p>
        )}
      </form>
    );
  }

  // ───────── 장소 관리자 화면 (/admin과 같은 왼쪽 메뉴 화면) ─────────
  const sections: AdminNavSection[] = [
    {
      label: "메뉴",
      items: [
        { id: "calendar", label: "예약 달력", icon: CalendarDays },
        { id: "info", label: "장소 정보·사진 수정", icon: Pencil },
      ],
    },
    ...(venues.length > 1 ? [{
      label: "내 장소",
      items: venues.map((v) => ({ id: `venue:${v.id}`, label: v.venueName, icon: Building2, accentColor: v.id === venueId ? "#3182F6" : undefined })),
    }] : []),
  ];
  const handleSelect = (id: string) => {
    if (id.startsWith("venue:")) { setVenueId(id.slice(6)); return; }
    setView(id as "calendar" | "info");
  };

  return (
    <AdminSidebarLayout
      brandTitle="STAYON 장소 관리자"
      brandSubtitle={venue?.venueName || ""}
      backHref="/venue-admin"
      sections={sections}
      activeId={view}
      onSelect={handleSelect}
      adminEmail={user?.email || ""}
    >
      {view === "info" ? (
        <div className="px-4 md:px-8 pt-6 md:pt-8 pb-16">
          {fullVenue ? <MyVenueCoreManagerTab key={fullVenue.id} venue={fullVenue} /> : (
            <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-[#3182F6]" /></div>
          )}
        </div>
      ) : (
    <div className="pb-16">
      <main className="px-4 md:px-8 pt-6 md:pt-8">
        {/* 제목 + 장소 고르기 */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 mb-5">
          <div>
            <p className="text-[14px] font-bold text-[#3182F6]">STAYON 장소 관리자</p>
            <h1 className="text-[24px] md:text-[30px] font-bold text-[#191F28] tracking-tight break-keep">
              {venue?.venueName || "…"} 예약 달력
            </h1>
            <p className="text-[15px] font-medium text-[#6B7684] mt-0.5">
              확정된 예약 {bookings.length}건 · 다가오는 예약 {upcoming.length}건
            </p>
          </div>
          <div className="grid grid-cols-[1fr_auto] md:flex items-center gap-2">
            <button type="button" onClick={() => setIsBlockOpen(true)} disabled={!venue} className="h-11 px-4 justify-center bg-white hover:bg-[#F9FAFB] text-[#191F28] border border-[#E5E8EB] rounded-xl font-bold text-[15px] flex items-center gap-1.5 transition-colors">
              <CalendarX2 className="w-[18px] h-[18px] text-[#F04452]" /> 날짜 막기 신청
            </button>
            <button type="button" onClick={() => { setToken(""); setVenue(null); setBookings([]); }} className="h-11 px-4 bg-white hover:bg-[#F9FAFB] text-[#6B7684] border border-[#E5E8EB] rounded-xl font-bold text-[15px] flex items-center gap-1.5 transition-colors">
              <Lock className="w-4 h-4" /> 잠그기
            </button>
          </div>
        </div>

        {dataError && <div className="mb-4 px-4 py-3 bg-[#FFF0F0] rounded-xl text-[14px] font-bold text-[#F04452]">{dataError}</div>}

        {/* 금액 합계 (다가오는 예약 기준) */}
        {/* 모바일: 카드 3개 대신 한 장에 줄로 정리 (항목명 왼쪽, 금액 오른쪽) */}
        <div className="sm:hidden bg-white rounded-[20px] px-5 py-1 mb-4">
          <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#F2F4F6]">
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#333D4B]">현장에서 받으실 잔금</p>
              <p className="text-[13px] font-medium text-[#8B95A1]">다가오는 예약 {upcoming.length}건</p>
            </div>
            <p className="text-[18px] font-bold text-[#191F28] shrink-0">{won(sum(upcoming, "balancePrice"))}</p>
          </div>
          <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#F2F4F6]">
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#333D4B]">예약금 (결제 완료)</p>
              <p className="text-[13px] font-medium text-[#8B95A1]">교회가 스테이온에 결제</p>
            </div>
            <p className="text-[18px] font-bold text-[#3182F6] shrink-0">{won(sum(upcoming, "depositPrice"))}</p>
          </div>
          <div className="flex items-center justify-between gap-3 py-3.5">
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#191F28]">총 금액</p>
              <p className="text-[13px] font-medium text-[#8B95A1]">예약금 + 잔금</p>
            </div>
            <p className="text-[20px] font-bold text-[#191F28] shrink-0">{won(sum(upcoming, "totalPrice"))}</p>
          </div>
        </div>
        <div className="hidden sm:grid grid-cols-3 gap-3 mb-5">
          <div className="bg-white rounded-[20px] px-5 py-4">
            <p className="text-[14px] font-medium text-[#6B7684]">현장에서 직접 받으실 잔금</p>
            <p className="text-[24px] font-bold text-[#191F28] mt-0.5">{won(sum(upcoming, "balancePrice"))}</p>
            <p className="text-[13px] font-medium text-[#8B95A1]">다가오는 예약 {upcoming.length}건</p>
          </div>
          <div className="bg-white rounded-[20px] px-5 py-4">
            <p className="text-[14px] font-medium text-[#6B7684]">예약금 (결제 완료)</p>
            <p className="text-[24px] font-bold text-[#3182F6] mt-0.5">{won(sum(upcoming, "depositPrice"))}</p>
            <p className="text-[13px] font-medium text-[#8B95A1]">교회가 스테이온에 결제한 금액</p>
          </div>
          <div className="bg-[#191F28] rounded-[20px] px-5 py-4">
            <p className="text-[14px] font-medium text-white/70">총 금액</p>
            <p className="text-[24px] font-bold text-white mt-0.5">{won(sum(upcoming, "totalPrice"))}</p>
            <p className="text-[13px] font-medium text-white/60">예약금 + 잔금</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-5 items-start">
          {/* 달력 */}
          <section className="bg-white rounded-[24px] p-4 md:p-6">
            <div className="flex items-center justify-between mb-4">
              <button type="button" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))} className="w-10 h-10 rounded-full hover:bg-[#F2F4F6] flex items-center justify-center" aria-label="이전 달">
                <ChevronLeft className="w-5 h-5 text-[#4E5968]" />
              </button>
              <h2 className="text-[20px] font-bold text-[#191F28]">
                <span className="font-medium text-[#6B7684]">{month.getFullYear()}년 </span>{month.getMonth() + 1}월
              </h2>
              <button type="button" onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))} className="w-10 h-10 rounded-full hover:bg-[#F2F4F6] flex items-center justify-center" aria-label="다음 달">
                <ChevronRight className="w-5 h-5 text-[#4E5968]" />
              </button>
            </div>

            <div className="grid grid-cols-7 mb-1">
              {WEEKDAYS.map((w, i) => (
                <div key={w} className={`text-center text-[13px] font-bold py-1 ${i === 0 ? "text-[#F04452]" : i === 6 ? "text-[#3182F6]" : "text-[#8B95A1]"}`}>{w}</div>
              ))}
            </div>

            {dataLoading && !venue ? (
              <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-[#3182F6]" /></div>
            ) : (
              <div className="space-y-1">
                {weeks.map((week, wi) => {
                  const lanes = week.bars.reduce((m, b) => Math.max(m, b.lane + 1), 0);
                  return (
                    <div key={wi} className="relative">
                      <div className="grid grid-cols-7 gap-1">
                        {week.days.map((d, di) => {
                          const key = toKey(d);
                          const inMonth = d.getMonth() === month.getMonth();
                          const bk = bookedOn(key);
                          const blocked = venue?.blockedDates.includes(key);
                          const bg = bk ? colorOf.get(bk.id)?.[1] : blocked ? "#F2F4F6" : "transparent";
                          return (
                            <div
                              key={key}
                              className={`rounded-lg px-1.5 pt-1 ${inMonth ? "" : "opacity-30"}`}
                              style={{ background: bg, minHeight: 44 + lanes * 26 }}
                            >
                              <span className={`text-[14px] font-bold ${key === todayKey() ? "inline-flex w-6 h-6 items-center justify-center rounded-full bg-[#191F28] text-white" : di === 0 ? "text-[#F04452]" : di === 6 ? "text-[#3182F6]" : "text-[#333D4B]"}`}>
                                {d.getDate()}
                              </span>
                              {blocked && !bk && <p className="text-[11px] font-bold text-[#8B95A1] leading-tight">막힘</p>}
                            </div>
                          );
                        })}
                      </div>
                      {/* 예약 막대 */}
                      <div className="absolute left-0 right-0 top-[30px] grid grid-cols-7 gap-1 pointer-events-none" style={{ gridAutoRows: "22px", rowGap: 4 }}>
                        {week.bars.map(({ b, s, e, lane }) => (
                          <div
                            key={b.id}
                            className="rounded-md text-white text-[12px] md:text-[13px] font-bold px-1.5 flex items-center justify-center truncate"
                            style={{ gridColumn: `${s + 1} / ${e + 2}`, gridRow: lane + 1, background: colorOf.get(b.id)?.[0] }}
                          >
                            <span className="truncate">{b.churchName || "예약"}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-4 text-[13px] font-medium text-[#6B7684]">
              <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-[#3182F6]" /> 확정된 예약</span>
              <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-[#E5E8EB]" /> 막힌 날짜</span>
            </div>
          </section>

          {/* 예약 상세 */}
          <section>
            <h2 className="text-[20px] font-bold text-[#191F28] mb-3">예약 상세</h2>
            {upcoming.length === 0 && (
              <div className="py-12 text-center bg-white rounded-[20px] text-[15px] font-medium text-[#8B95A1]">다가오는 확정 예약이 없어요</div>
            )}
            <div className="space-y-3">
              {upcoming.map((b) => <BookingCard key={b.id} b={b} color={colorOf.get(b.id) || COLORS[0]} capacity={venue?.capacity || 0} />)}
            </div>

            {past.length > 0 && (
              <div className="mt-4">
                <button type="button" onClick={() => setShowPast((v) => !v)} className="w-full h-12 bg-white rounded-xl text-[15px] font-bold text-[#6B7684] flex items-center justify-center gap-1">
                  지난 예약 {past.length}건 {showPast ? "접기" : "보기"} <ChevronRight className={`w-4 h-4 transition-transform ${showPast ? "rotate-90" : ""}`} />
                </button>
                {showPast && (
                  <div className="space-y-3 mt-3 opacity-60">
                    {[...past].reverse().map((b) => <BookingCard key={b.id} b={b} color={["#8B95A1", "#F2F4F6"]} capacity={venue?.capacity || 0} />)}
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex items-start gap-2 px-4 py-3.5 bg-[#F2F8FF] rounded-xl">
              <Info className="w-[18px] h-[18px] text-[#3182F6] shrink-0 mt-0.5" />
              <p className="text-[14px] font-medium text-[#1B64DA] leading-relaxed break-keep">
                예약한 교회와의 연락은 스테이온이 대신 해드려요. 날짜를 막으려면 "날짜 막기 신청"에서 사유를 적어주시면 스테이온이 확인 후 승인해요.
              </p>
            </div>
          </section>
        </div>
      </main>
    </div>
      )}

      {isBlockOpen && venue && (
        <VenueBlockRequestModal
          venue={{ id: venue.id, venueName: venue.venueName, location: venue.location, blockedDates: venue.blockedDates }}
          onUnblock={handleUnblock}
          onClose={() => { setIsBlockOpen(false); loadData(); }}
        />
      )}
    </AdminSidebarLayout>
  );
}

function BookingCard({ b, color, capacity }: { b: AdminBooking; color: [string, string]; capacity: number }) {
  const n = nightsOf(b);
  const dept = b.departmentDetail ? `${b.department} - ${b.departmentDetail}` : b.department;
  const meta = [
    b.denomination,
    b.contactName && `신청자 ${b.contactName}`,
    dept,
    b.attendees > 0 && `${b.attendees}명${capacity > 0 ? ` (최대 ${capacity}명)` : ""}`,
  ].filter(Boolean).join(" · ");
  return (
    <div className="bg-white rounded-[20px] p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[18px] font-bold text-[#191F28] min-w-0">
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color[0] }} />
          <span className="truncate">{b.churchName || "교회명 없음"}</span>
        </h3>
        <span className="text-[14px] font-bold px-2.5 py-1 rounded-lg" style={{ color: color[0], background: color[1] }}>
          {shortDate(b.startDate)} ~ {shortDate(b.endDate)} · {n <= 0 ? "당일" : `${n}박 ${n + 1}일`}
        </span>
      </div>
      {meta && <p className="text-[14px] font-medium text-[#6B7684] mt-1.5 break-keep">{meta}</p>}
      <div className="border-t border-[#F2F4F6] mt-3 pt-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[15px] font-medium text-[#6B7684]">예약금</span>
          <span className="text-[15px] font-medium text-[#191F28] flex items-center gap-2">
            {won(b.depositPrice)}
            <span className="flex items-center gap-0.5 text-[14px] font-bold text-[#00A661]"><Check className="w-4 h-4" strokeWidth={3} />결제 완료</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[15px] font-medium text-[#6B7684]">잔금 (현장 직접 입금)</span>
          <span className="text-[17px] font-bold text-[#191F28]">{won(b.balancePrice)}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[15px] font-medium text-[#6B7684]">총 금액</span>
          <span className="text-[15px] font-medium text-[#4E5968]">{won(b.totalPrice)}</span>
        </div>
      </div>
    </div>
  );
}
