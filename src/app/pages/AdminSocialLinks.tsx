import { useEffect, useRef, useState } from "react";
import { ScrollRestoration } from "react-router-dom";
import {
  Clock, CheckCircle, XCircle, Users, ShieldOff, Megaphone, CreditCard, Volume2,
  LayoutDashboard, BarChart3, Calendar, Ban, ClipboardCheck, CalendarCheck, MapPinned,
  MessageSquareText, ClipboardList, Share2, Check, ExternalLink, Loader2, X,
} from "lucide-react";
import { onSnapshot, setDoc } from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { AdminSidebarLayout } from "../components/admin/AdminSidebarLayout";
import {
  SOCIAL_CHANNELS, SOCIAL_DOC, DEFAULT_SOCIAL_LINKS, normalizeSocialUrl, toSocialLinks,
  type SocialKey, type SocialLinks,
} from "../lib/socialLinks";

type SaveState = "idle" | "saving" | "saved" | "error";

// SNS 채널 주소 관리 - 여기서 넣은 주소만 사용자 화면(헤더 "STAYON 소개" 메뉴, 모바일 메뉴,
// 우측 하단 + 버튼)에 보인다. 칸에서 벗어나면(포커스 아웃) 그 칸만 바로 자동 저장.
export function AdminSocialLinks() {
  const adminEmail = getAuth().currentUser?.email || "admin@stayon.com";
  const [loaded, setLoaded] = useState(false);
  const [values, setValues] = useState<SocialLinks>({ ...DEFAULT_SOCIAL_LINKS });
  const [saveState, setSaveState] = useState<Partial<Record<SocialKey, SaveState>>>({});
  // 서버에 저장된 값 - 입력 중인 칸은 실시간 갱신으로 덮어쓰지 않으려고 따로 들고 있는다.
  const savedRef = useRef<SocialLinks>({ ...DEFAULT_SOCIAL_LINKS });
  const editingRef = useRef<SocialKey | null>(null);

  useEffect(() => {
    const unsubscribe = onSnapshot(SOCIAL_DOC, (snap) => {
      const next = toSocialLinks(snap.exists() ? snap.data() : undefined);
      savedRef.current = next;
      setValues((prev) => {
        const merged = { ...next };
        if (editingRef.current) merged[editingRef.current] = prev[editingRef.current];
        return merged;
      });
      setLoaded(true);
    });
    return () => unsubscribe();
  }, []);

  const save = async (key: SocialKey, raw: string) => {
    editingRef.current = null;
    const url = normalizeSocialUrl(raw);
    setValues((prev) => ({ ...prev, [key]: url }));
    if (url === savedRef.current[key]) return;
    setSaveState((s) => ({ ...s, [key]: "saving" }));
    try {
      // 문서가 아직 없을 때도 다른 채널 값(기본 인스타·쓰레드)이 빠지지 않게 4개를 통째로 저장
      await setDoc(SOCIAL_DOC, { ...savedRef.current, [key]: url });
      setSaveState((s) => ({ ...s, [key]: "saved" }));
      window.setTimeout(() => setSaveState((s) => (s[key] === "saved" ? { ...s, [key]: "idle" } : s)), 2000);
    } catch {
      setSaveState((s) => ({ ...s, [key]: "error" }));
    }
  };

  const shownCount = SOCIAL_CHANNELS.filter((c) => values[c.key]).length;

  return (
    <AdminSidebarLayout
      brandSubtitle="SNS 채널 관리자"
      sections={[
        {
          label: "개요",
          items: [
            { id: "dashboard", label: "대시보드", icon: LayoutDashboard, href: "/admin/dashboard" },
            { id: "pre_visit_checklists", label: "사전답사 체크리스트", icon: ClipboardList, href: "/admin/checklists" },
          ],
        },
        {
          label: "회원 관리",
          items: [
            { id: "users", label: "전체 회원", icon: Users, href: "/admin/users" },
            { id: "suspended", label: "차단된 회원", icon: ShieldOff, accentColor: "#F04452", href: "/admin/users?tab=suspended" },
          ],
        },
        {
          label: "장소 등록 관리",
          items: [
            { id: "v_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/venues?tab=pending" },
            { id: "v_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/venues?tab=approved" },
            { id: "v_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/venues?tab=rejected" },
            { id: "v_schedule", label: "장소별 일정관리", icon: Calendar, href: "/admin/venues?tab=schedule" },
            { id: "v_blockrequests", label: "차단 신청 승인", icon: Ban, accentColor: "#F04452", href: "/admin/venues?tab=blockRequests" },
            { id: "venue_suggestions", label: "장소 추천 제보", icon: Megaphone, accentColor: "#F2994A", href: "/admin/venue-suggestions" },
          ],
        },
        {
          label: "국내선교 관리",
          items: [
            { id: "mv_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/mission-venues?tab=pending" },
            { id: "mv_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/mission-venues?tab=approved" },
            { id: "mv_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/mission-venues?tab=rejected" },
            { id: "mv_schedule", label: "장소별 일정관리", icon: Calendar, href: "/admin/mission-venues?tab=schedule" },
          ],
        },
        {
          label: "예약 및 답사 문의",
          items: [
            { id: "bk_pending", label: "예약 대기", icon: ClipboardCheck, accentColor: "#FF9500", href: "/admin/bookings?tab=pending" },
            { id: "bk_confirmed", label: "답사 승인", icon: CalendarCheck, href: "/admin/bookings?tab=confirmed" },
            { id: "bk_inspection_confirmed", label: "답사 확정", icon: MapPinned, href: "/admin/bookings?tab=inspection_confirmed" },
            { id: "bk_approved", label: "결제 대기", icon: CreditCard, href: "/admin/bookings?tab=approved" },
            { id: "bk_deposit_paid", label: "완료", icon: CheckCircle, href: "/admin/bookings?tab=deposit_paid" },
          ],
        },
        {
          label: "외부 사역팀 관리",
          items: [
            { id: "t_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/teams?tab=pending" },
            { id: "t_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/teams?tab=approved" },
            { id: "t_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/teams?tab=rejected" },
            { id: "t_inquiries", label: "문의 현황", icon: BarChart3, href: "/admin/team-inquiries" },
            { id: "t_ads", label: "광고 설정", icon: Megaphone, href: "/admin/team-ads" },
          ],
        },
        {
          label: "합주실 관리",
          items: [
            { id: "r_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/band-rooms?tab=pending" },
            { id: "r_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/band-rooms?tab=approved" },
            { id: "r_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/band-rooms?tab=rejected" },
            { id: "r_bookings", label: "예약 관리", icon: CreditCard, href: "/admin/band-room-bookings" },
            { id: "r_ads", label: "광고 설정", icon: Megaphone, href: "/admin/band-room-ads" },
          ],
        },
        {
          label: "교회 관리",
          items: [
            { id: "c_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/churches?tab=pending" },
            { id: "c_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/churches?tab=approved" },
            { id: "c_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/churches?tab=rejected" },
          ],
        },
        {
          label: "굿즈 관리",
          items: [
            { id: "g_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/goods?tab=pending" },
            { id: "g_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/goods?tab=approved" },
            { id: "g_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/goods?tab=rejected" },
          ],
        },
        {
          label: "단체티 관리",
          items: [
            { id: "s_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/shirts?tab=pending" },
            { id: "s_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/shirts?tab=approved" },
            { id: "s_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/shirts?tab=rejected" },
          ],
        },
        {
          label: "차량 대여 관리",
          items: [
            { id: "vh_pending", label: "검토 대기", icon: Clock, accentColor: "#FF9500", href: "/admin/vehicles?tab=pending" },
            { id: "vh_approved", label: "승인 완료", icon: CheckCircle, href: "/admin/vehicles?tab=approved" },
            { id: "vh_rejected", label: "반려 / 삭제", icon: XCircle, href: "/admin/vehicles?tab=rejected" },
          ],
        },
        {
          label: "음향 시공 관리",
          items: [
            { id: "sc_requests", label: "시공 문의 목록", icon: Volume2, href: "/admin/sound-construction" },
          ],
        },
        {
          label: "영업 도구",
          items: [
            { id: "message_templates", label: "문자 템플릿", icon: MessageSquareText, badge: "NEW", href: "/admin/message-templates" },
          ],
        },
        {
          label: "사이트 설정",
          items: [
            { id: "social_links", label: "SNS 채널", icon: Share2, href: "/admin/sns" },
          ],
        },
      ]}
      activeId="social_links"
      onSelect={() => { /* 이 페이지엔 사이드바 로컬 탭이 없음 */ }}
      adminEmail={adminEmail}
    >
      <ScrollRestoration />
      <div className="flex-1 min-w-0">
        <main className="max-w-[720px] px-4 md:px-10 py-6 md:py-8">
          <div className="mb-6">
            <h1 className="text-[24px] font-black text-[#191F28] mb-1">SNS 채널 관리</h1>
            <p className="text-[14px] font-medium text-[#6B7684] leading-relaxed">
              주소를 넣은 채널만 사이트에 보여요. 칸을 비우면 사이트에서 사라져요.
              <br className="hidden md:block" />
              입력하고 다른 곳을 누르면 자동으로 저장돼요.
            </p>
          </div>

          <div className="bg-white rounded-[20px] border border-[#E5E8EB] divide-y divide-[#F2F4F6]">
            {SOCIAL_CHANNELS.map((ch) => {
              const state = saveState[ch.key] ?? "idle";
              const value = values[ch.key];
              return (
                <div key={ch.key} className="p-4 md:p-5">
                  <div className="flex items-center gap-3 mb-2.5">
                    <span className="w-9 h-9 shrink-0 block">{ch.mark}</span>
                    <span className="text-[16px] font-bold text-[#191F28]">{ch.fullLabel}</span>
                    <span className="ml-auto text-[13px] font-bold">
                      {state === "saving" ? (
                        <span className="flex items-center gap-1 text-[#8B95A1]"><Loader2 className="w-3.5 h-3.5 animate-spin" />저장 중</span>
                      ) : state === "saved" ? (
                        <span className="flex items-center gap-1 text-[#3182F6]"><Check className="w-4 h-4" />저장됐어요</span>
                      ) : state === "error" ? (
                        <span className="text-[#F04452]">저장 실패 · 다시 시도해 주세요</span>
                      ) : value ? (
                        <span className="text-[#00A661]">사이트에 보이는 중</span>
                      ) : (
                        <span className="text-[#B0B8C1]">숨김</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <input
                        type="url"
                        inputMode="url"
                        value={value}
                        disabled={!loaded}
                        placeholder={ch.placeholder}
                        onFocus={() => { editingRef.current = ch.key; }}
                        onChange={(e) => setValues((prev) => ({ ...prev, [ch.key]: e.target.value }))}
                        onBlur={(e) => save(ch.key, e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        className="w-full h-12 pl-4 pr-10 rounded-xl bg-[#F2F4F6] text-[15px] font-medium text-[#191F28] placeholder:text-[#B0B8C1] outline-none focus:bg-white focus:ring-2 focus:ring-[#3182F6] transition-all disabled:opacity-50"
                      />
                      {value && (
                        <button
                          type="button"
                          aria-label="주소 지우기"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => save(ch.key, "")}
                          className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[#8B95A1] hover:bg-[#E5E8EB]"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    {value && (
                      <a
                        href={normalizeSocialUrl(value)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 h-12 px-3.5 rounded-xl bg-[#F2F4F6] hover:bg-[#E5E8EB] flex items-center gap-1 text-[14px] font-bold text-[#4E5968] transition-colors"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span className="hidden md:inline">열어보기</span>
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-4 p-4 rounded-2xl bg-[#F9FAFB] text-[13px] font-medium text-[#6B7684] leading-relaxed">
            {shownCount > 0 ? (
              <>지금 <b className="text-[#191F28]">{shownCount}개</b> 채널이 사이트 헤더의 "STAYON 소개" 메뉴와 우측 하단 + 버튼에 보여요.</>
            ) : (
              <>입력된 주소가 없어서 헤더의 SNS 줄과 우측 하단 + 버튼이 숨겨져 있어요. (카카오 1:1 문의 버튼은 그대로 보여요)</>
            )}
          </div>
        </main>
      </div>
    </AdminSidebarLayout>
  );
}
