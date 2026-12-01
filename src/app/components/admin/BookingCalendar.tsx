import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, CalendarDays, MapPin } from "lucide-react";

// 관리자 예약 관리(/admin/bookings) "캘린더" 보기 - 보기 전용.
// 결제 대기(approved) + 완료(deposit_paid) 예약만 그린다. 막대를 누르면 기존 상세 팝업(onSelect)을 연다.
// - 월 달력: 날짜 칸 위에 "교회명 · 장소명" 막대 (TimeTree 같은 모양)
// - 장소별: 줄 = 장소, 칸 = 그 달의 날짜
// 날짜는 startDate ~ endDate(퇴실일)를 양 끝 포함으로 칠한다. (예: 1/6~1/9 → 6·7·8·9일)

type CalendarBooking = {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  churchName?: string;
  venueName?: string;
  venueId?: string;
  [key: string]: any;
};

type Props = {
  bookings: CalendarBooking[];
  onSelect: (booking: any) => void;
};

const SHOWN_STATUSES = ["approved", "deposit_paid"];
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
// 장소마다 고정 색 - 이름순으로 돌아가며 배정 (색이 같은 장소 = 같은 곳)
const VENUE_COLORS = ["#3182F6", "#00A661", "#F04452", "#8B5CF6", "#FF8A00", "#0EA5E9", "#EC4899", "#14B8A6"];
const DAY_MS = 24 * 60 * 60 * 1000;

const parseDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
const toKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const diffDays = (a: Date, b: Date) =>
  Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY_MS);
const shortDate = (s: string) => {
  const d = parseDate(s);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
};
const stayLabel = (b: CalendarBooking) => {
  const n = diffDays(parseDate(b.startDate), parseDate(b.endDate));
  return n <= 0 ? "당일" : `${n}박 ${n + 1}일`;
};

// 겹치는 막대가 같은 줄에 포개지지 않게, 시작이 빠른 순서로 비어 있는 줄(lane)에 차례로 넣는다.
function assignLanes<T extends { s: number; e: number }>(items: T[]): (T & { lane: number })[] {
  const laneEnds: number[] = [];
  return [...items]
    .sort((a, b) => a.s - b.s || b.e - a.e)
    .map((it) => {
      let lane = laneEnds.findIndex((end) => end < it.s);
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.e); } else laneEnds[lane] = it.e;
      return { ...it, lane };
    });
}

export function BookingCalendar({ bookings, onSelect }: Props) {
  const today = new Date();
  const todayKey = toKey(today);
  const [view, setView] = useState<"month" | "venue">("month");
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  const shown = useMemo(
    () =>
      bookings.filter(
        (b) => SHOWN_STATUSES.includes(b.status) && /^\d{4}-\d{2}-\d{2}$/.test(b.startDate || "") && /^\d{4}-\d{2}-\d{2}$/.test(b.endDate || ""),
      ),
    [bookings],
  );

  const venueKey = (b: CalendarBooking) => b.venueId || b.venueName || "unknown";
  const venues = useMemo(() => {
    const map = new Map<string, string>();
    shown.forEach((b) => map.set(venueKey(b), b.venueName || "장소 정보 없음"));
    return [...map.entries()]
      .map(([key, name]) => ({ key, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "ko"))
      .map((v, i) => ({ ...v, color: VENUE_COLORS[i % VENUE_COLORS.length] }));
  }, [shown]);
  const colorOf = (b: CalendarBooking) => venues.find((v) => v.key === venueKey(b))?.color || "#8B95A1";

  const monthStart = cursor;
  const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const monthStartKey = toKey(monthStart);
  const monthEndKey = toKey(monthEnd);
  const inMonth = shown
    .filter((b) => b.startDate <= monthEndKey && b.endDate >= monthStartKey)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  const moveMonth = (n: number) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  const goToday = () => setCursor(new Date(today.getFullYear(), today.getMonth(), 1));

  // 막대 하나 (월 달력·장소별 공용). 진짜 시작/끝에서만 모서리를 둥글게 해서 "이어지는 중"이 보이게.
  const Bar = ({ b, roundL, roundR, showVenue }: { b: CalendarBooking; roundL: boolean; roundR: boolean; showVenue: boolean }) => {
    const color = colorOf(b);
    const paid = b.status === "deposit_paid";
    return (
      <button
        type="button"
        onClick={() => onSelect(b)}
        title={`${b.churchName || ""} · ${b.venueName || ""}\n${shortDate(b.startDate)} ~ ${shortDate(b.endDate)} (${stayLabel(b)})\n${paid ? "완료" : "결제 대기"}`}
        className={`w-full h-full min-w-0 flex items-center gap-1 px-1.5 md:px-2 text-left text-[11px] md:text-[12px] font-bold leading-none truncate hover:brightness-95 active:brightness-90 transition ${roundL ? "rounded-l-md" : ""} ${roundR ? "rounded-r-md" : ""}`}
        style={
          paid
            ? { backgroundColor: color, color: "#fff" }
            : { backgroundColor: `${color}14`, color, border: `1.5px dashed ${color}` }
        }
      >
        {!paid && <span className="shrink-0 px-1 py-0.5 rounded bg-white/80 text-[10px] font-black">대기</span>}
        <span className="truncate">
          {b.churchName || "교회명 없음"}
          {showVenue && <span className="font-medium opacity-80"> · {b.venueName}</span>}
        </span>
      </button>
    );
  };

  // ---------- 월 달력 ----------
  const gridStart = addDays(monthStart, -monthStart.getDay());
  const weekCount = Math.ceil((monthStart.getDay() + monthEnd.getDate()) / 7);
  const weeks = Array.from({ length: weekCount }, (_, w) => {
    const start = addDays(gridStart, w * 7);
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const startKey = toKey(days[0]);
    const endKey = toKey(days[6]);
    const bars = assignLanes(
      shown
        .filter((b) => b.startDate <= endKey && b.endDate >= startKey)
        .map((b) => ({
          b,
          s: Math.max(0, diffDays(days[0], parseDate(b.startDate))),
          e: Math.min(6, diffDays(days[0], parseDate(b.endDate))),
          roundL: b.startDate >= startKey,
          roundR: b.endDate <= endKey,
        })),
    );
    return { days, bars, lanes: bars.reduce((m, x) => Math.max(m, x.lane + 1), 0) };
  });

  // ---------- 장소별 ----------
  const dayCount = monthEnd.getDate();
  const monthDays = Array.from({ length: dayCount }, (_, i) => new Date(cursor.getFullYear(), cursor.getMonth(), i + 1));
  const venueRows = venues.map((v) => {
    const bars = assignLanes(
      inMonth
        .filter((b) => venueKey(b) === v.key)
        .map((b) => ({
          b,
          s: Math.max(0, diffDays(monthStart, parseDate(b.startDate))),
          e: Math.min(dayCount - 1, diffDays(monthStart, parseDate(b.endDate))),
          roundL: b.startDate >= monthStartKey,
          roundR: b.endDate <= monthEndKey,
        })),
    );
    return { ...v, bars, lanes: Math.max(1, bars.reduce((m, x) => Math.max(m, x.lane + 1), 0)) };
  });

  const dayNumColor = (d: Date, dim = false) =>
    dim ? "text-[#D1D6DB]" : d.getDay() === 0 ? "text-[#F04452]" : d.getDay() === 6 ? "text-[#3182F6]" : "text-[#4E5968]";

  return (
    <div className="bg-white rounded-[16px] md:rounded-[20px] shadow-[0_8px_24px_rgba(0,0,0,0.02)] border border-[#F2F4F6] overflow-hidden">
      {/* 상단: 보기 전환 + 달 이동 */}
      <div className="px-4 py-3.5 md:px-5 md:py-4 border-b border-[#F2F4F6] flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => moveMonth(-1)} aria-label="이전 달" className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[#F2F4F6] active:bg-[#E5E8EB] transition-colors">
            <ChevronLeft className="w-5 h-5 text-[#4E5968]" />
          </button>
          <h2 className="text-[19px] md:text-[21px] font-black text-[#191F28] tabular-nums min-w-[118px] text-center">
            {cursor.getFullYear()}년 {cursor.getMonth() + 1}월
          </h2>
          <button type="button" onClick={() => moveMonth(1)} aria-label="다음 달" className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[#F2F4F6] active:bg-[#E5E8EB] transition-colors">
            <ChevronRight className="w-5 h-5 text-[#4E5968]" />
          </button>
          <button type="button" onClick={goToday} className="ml-1 px-3 h-8 rounded-full border border-[#E5E8EB] text-[13px] font-bold text-[#4E5968] hover:bg-[#F2F4F6] transition-colors">
            오늘
          </button>
        </div>

        <div className="flex bg-[#F2F4F6] rounded-full p-1 self-start md:self-auto" role="tablist">
          {([
            { id: "month", label: "월 달력", icon: CalendarDays },
            { id: "venue", label: "장소별", icon: MapPin },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={view === t.id}
              onClick={() => setView(t.id)}
              className={`relative px-4 h-9 rounded-full text-[14px] font-bold flex items-center gap-1.5 transition-colors ${view === t.id ? "text-white" : "text-[#6B7684] hover:text-[#191F28]"}`}
            >
              {view === t.id && (
                <motion.span layoutId="booking-calendar-view-pill" className="absolute inset-0 rounded-full bg-[#191F28]" transition={{ type: "spring", stiffness: 380, damping: 34 }} />
              )}
              <t.icon className="relative w-4 h-4" />
              <span className="relative">{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 색 안내 */}
      <div className="px-4 md:px-5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-[#F2F4F6] bg-[#FAFBFC]">
        <span className="flex items-center gap-1.5 text-[12px] font-bold text-[#4E5968]">
          <span className="w-5 h-3 rounded-sm bg-[#4E5968]" /> 완료 (입금 확인)
        </span>
        <span className="flex items-center gap-1.5 text-[12px] font-bold text-[#4E5968]">
          <span className="w-5 h-3 rounded-sm bg-[#4E5968]/10 border-[1.5px] border-dashed border-[#4E5968]" /> 결제 대기
        </span>
        {venues.length > 0 && <span className="hidden md:block w-px h-3.5 bg-[#E5E8EB]" />}
        {venues.map((v) => (
          <span key={v.key} className="flex items-center gap-1.5 text-[12px] font-bold text-[#4E5968]">
            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: v.color }} /> {v.name}
          </span>
        ))}
      </div>

      {view === "month" ? (
        <div>
          <div className="grid grid-cols-7 border-b border-[#F2F4F6]">
            {WEEKDAYS.map((w, i) => (
              <div key={w} className={`py-2 text-center text-[12px] md:text-[13px] font-bold ${i === 0 ? "text-[#F04452]" : i === 6 ? "text-[#3182F6]" : "text-[#8B95A1]"}`}>{w}</div>
            ))}
          </div>
          {weeks.map((week, wi) => (
            <div key={wi} className="relative border-b border-[#F2F4F6] last:border-b-0">
              {/* 날짜 칸 배경 + 숫자 */}
              <div className="absolute inset-0 grid grid-cols-7 pointer-events-none">
                {week.days.map((d, di) => (
                  <div key={di} className={`border-r border-[#F2F4F6] last:border-r-0 ${d.getMonth() !== cursor.getMonth() ? "bg-[#FAFBFC]" : ""}`} />
                ))}
              </div>
              <div className="relative grid grid-cols-7">
                {week.days.map((d, di) => {
                  const isToday = toKey(d) === todayKey;
                  return (
                    <div key={di} className="px-1.5 md:px-2 pt-1.5 pb-1">
                      <span className={`inline-flex items-center justify-center min-w-[24px] h-6 px-1 rounded-full text-[12px] md:text-[13px] font-bold tabular-nums ${isToday ? "bg-[#3182F6] text-white" : dayNumColor(d, d.getMonth() !== cursor.getMonth())}`}>
                        {d.getDate()}
                      </span>
                    </div>
                  );
                })}
              </div>
              {/* 예약 막대 */}
              <div
                className="relative grid grid-cols-7 gap-y-1 pb-2"
                style={{ gridTemplateRows: `repeat(${Math.max(week.lanes, 1)}, 24px)`, minHeight: week.lanes ? undefined : 56 }}
              >
                {week.bars.map(({ b, s, e, lane, roundL, roundR }) => (
                  <div
                    key={b.id}
                    className={`${roundL ? "pl-1" : ""} ${roundR ? "pr-1" : ""}`}
                    style={{ gridColumn: `${s + 1} / ${e + 2}`, gridRow: lane + 1 }}
                  >
                    <Bar b={b} roundL={roundL} roundR={roundR} showVenue />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : venueRows.length === 0 ? (
        <div className="py-16 text-center text-[14px] font-bold text-[#ADB5BD]">아직 결제 대기 · 완료된 예약이 없어요.</div>
      ) : (
        <div className="overflow-x-auto">
          <div style={{ minWidth: 140 + dayCount * 34 }}>
            {/* 날짜 머리줄 */}
            <div className="flex border-b border-[#F2F4F6]">
              <div className="sticky left-0 z-10 w-[140px] shrink-0 bg-white px-4 py-2 text-[12px] font-bold text-[#8B95A1] border-r border-[#F2F4F6]">장소</div>
              <div className="flex-1 grid" style={{ gridTemplateColumns: `repeat(${dayCount}, minmax(34px, 1fr))` }}>
                {monthDays.map((d) => {
                  const isToday = toKey(d) === todayKey;
                  return (
                    <div key={d.getDate()} className={`py-1.5 flex flex-col items-center gap-0.5 ${d.getDay() === 0 || d.getDay() === 6 ? "bg-[#FAFBFC]" : ""}`}>
                      <span className={`text-[10px] font-bold ${dayNumColor(d)}`}>{WEEKDAYS[d.getDay()]}</span>
                      <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[12px] font-bold tabular-nums ${isToday ? "bg-[#3182F6] text-white" : dayNumColor(d)}`}>{d.getDate()}</span>
                    </div>
                  );
                })}
              </div>
            </div>
            {/* 장소 줄 */}
            {venueRows.map((v) => (
              <div key={v.key} className="flex border-b border-[#F2F4F6] last:border-b-0">
                <div className="sticky left-0 z-10 w-[140px] shrink-0 bg-white px-4 py-3 border-r border-[#F2F4F6] flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: v.color }} />
                  <span className="text-[14px] font-bold text-[#191F28] leading-tight line-clamp-2">{v.name}</span>
                </div>
                <div className="relative flex-1">
                  <div className="absolute inset-0 grid pointer-events-none" style={{ gridTemplateColumns: `repeat(${dayCount}, minmax(34px, 1fr))` }}>
                    {monthDays.map((d) => (
                      <div key={d.getDate()} className={`border-r border-[#F2F4F6] last:border-r-0 ${d.getDay() === 0 || d.getDay() === 6 ? "bg-[#FAFBFC]" : ""}`} />
                    ))}
                  </div>
                  <div
                    className="relative grid gap-y-1 py-3"
                    style={{ gridTemplateColumns: `repeat(${dayCount}, minmax(34px, 1fr))`, gridTemplateRows: `repeat(${v.lanes}, 28px)` }}
                  >
                    {v.bars.map(({ b, s, e, lane, roundL, roundR }) => (
                      <div key={b.id} className={`${roundL ? "pl-0.5" : ""} ${roundR ? "pr-0.5" : ""}`} style={{ gridColumn: `${s + 1} / ${e + 2}`, gridRow: lane + 1 }}>
                        <Bar b={b} roundL={roundL} roundR={roundR} showVenue={false} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 이 달의 예약 - 날짜순 한 줄 요약 */}
      <div className="border-t border-[#F2F4F6] px-4 md:px-5 py-4">
        <p className="text-[14px] font-black text-[#191F28] mb-2.5">
          {cursor.getMonth() + 1}월 예약 <span className="text-[#3182F6]">{inMonth.length}건</span>
        </p>
        {inMonth.length === 0 ? (
          <p className="py-6 text-center text-[13px] font-bold text-[#ADB5BD]">이 달에는 결제 대기 · 완료된 예약이 없어요.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {inMonth.map((b) => {
              const paid = b.status === "deposit_paid";
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onSelect(b)}
                  className="group w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-[#F2F4F6] active:bg-[#E5E8EB] transition-colors text-left"
                >
                  <span className="w-1.5 self-stretch rounded-full shrink-0" style={{ backgroundColor: colorOf(b) }} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-bold text-[#191F28] truncate">
                      {b.churchName || "교회명 없음"}
                      <span className="font-medium text-[#8B95A1]"> · {b.venueName || "장소 정보 없음"}</span>
                    </p>
                    <p className="text-[13px] font-medium text-[#6B7684] tabular-nums">
                      {shortDate(b.startDate)} ~ {shortDate(b.endDate)} · {stayLabel(b)}
                    </p>
                  </div>
                  <span className={`shrink-0 px-2.5 py-1 rounded-full text-[12px] font-bold ${paid ? "bg-[#E8F7EF] text-[#00A661]" : "bg-[#FFF4E5] text-[#FF8A00]"}`}>
                    {paid ? "완료" : "결제 대기"}
                  </span>
                  <ChevronRight className="w-4 h-4 shrink-0 text-[#B0B8C1] group-hover:translate-x-0.5 transition-transform" />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
