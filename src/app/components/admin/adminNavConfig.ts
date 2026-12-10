import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard, CalendarRange, Home, ClipboardCheck, MapPinned, Mic2, Guitar,
  Church, Bus, Volume2, Gift, Shirt, Users, MessageSquareText, Share2, ReceiptText,
} from "lucide-react";

// 관리자(/admin) 왼쪽 메뉴 - 모든 관리자 페이지가 이 목록 하나를 같이 쓴다.
// (예전에는 페이지 20개가 각자 메뉴를 들고 있어서 페이지마다 메뉴가 달랐다)
//
// 큰 메뉴(AdminNavEntry)는 업무 하나. 지금 보고 있는 업무만 아래 세부 메뉴(children)가 펼쳐진다.
// - path: 이동할 주소
// - tab : 그 페이지 안의 탭 이름. 같은 페이지 안에서 누르면 페이지의 onSelect(tab)로 탭만 바꾸고,
//         다른 페이지에서 누르면 path?tab=... 로 이동한다.
// - todo: 사이드바가 직접 세는 "처리할 일" 숫자 키 (useAdminTodoCounts 참고)

export type AdminTodoKey =
  | "venuesPending" | "blockRequests" | "venueSuggestions"
  | "bookingsPending" | "missionPending"
  | "teamsPending" | "bandRoomsPending" | "churchesPending"
  | "vehiclesPending" | "soundPending" | "goodsPending" | "shirtsPending";

export interface AdminNavChild {
  label: string;
  path: string;
  tab?: string;
  todo?: AdminTodoKey;
}

export interface AdminNavEntry {
  label: string;
  icon: LucideIcon;
  path: string;
  // 이 업무에 속하는 다른 주소들 (지금 주소가 여기 있으면 이 업무를 펼친다)
  alsoActiveOn?: string[];
  todo?: AdminTodoKey;
  badge?: string;
  children?: AdminNavChild[];
}

export interface AdminNavGroup {
  label: string;
  entries: AdminNavEntry[];
}

const statusChildren = (path: string, todo: AdminTodoKey): AdminNavChild[] => [
  { label: "검토 대기", path, tab: "pending", todo },
  { label: "승인 완료", path, tab: "approved" },
  { label: "반려 · 삭제", path, tab: "rejected" },
];

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    label: "한눈에 보기",
    entries: [
      { label: "대시보드", icon: LayoutDashboard, path: "/admin/dashboard" },
      { label: "전체 예약 현황", icon: CalendarRange, path: "/admin/reservations", badge: "NEW" },
    ],
  },
  {
    label: "수련회 장소",
    entries: [
      {
        label: "장소 등록", icon: Home, path: "/admin/venues",
        alsoActiveOn: ["/admin/venue-suggestions", "/admin/checklists"],
        children: [
          { label: "검토 대기", path: "/admin/venues", tab: "pending", todo: "venuesPending" },
          { label: "승인 완료", path: "/admin/venues", tab: "approved" },
          { label: "반려 · 삭제", path: "/admin/venues", tab: "rejected" },
          { label: "장소별 일정", path: "/admin/venues", tab: "schedule" },
          { label: "날짜 막기 신청", path: "/admin/venues", tab: "blockRequests", todo: "blockRequests" },
          { label: "장소 추천 제보", path: "/admin/venue-suggestions", todo: "venueSuggestions" },
          { label: "사전답사 체크리스트", path: "/admin/checklists" },
        ],
      },
      {
        label: "예약 · 답사", icon: ClipboardCheck, path: "/admin/bookings",
        children: [
          { label: "신청 대기", path: "/admin/bookings", tab: "pending", todo: "bookingsPending" },
          { label: "답사 승인", path: "/admin/bookings", tab: "confirmed" },
          { label: "답사 확정", path: "/admin/bookings", tab: "inspection_confirmed" },
          { label: "결제 대기", path: "/admin/bookings", tab: "approved" },
          { label: "예약 완료", path: "/admin/bookings", tab: "deposit_paid" },
        ],
      },
      {
        label: "국내선교 장소", icon: MapPinned, path: "/admin/mission-venues",
        children: [
          ...statusChildren("/admin/mission-venues", "missionPending"),
          { label: "장소별 일정", path: "/admin/mission-venues", tab: "schedule" },
        ],
      },
    ],
  },
  {
    label: "파트너 업체",
    entries: [
      {
        label: "외부 사역팀", icon: Mic2, path: "/admin/teams",
        alsoActiveOn: ["/admin/team-inquiries", "/admin/team-ads"],
        children: [
          ...statusChildren("/admin/teams", "teamsPending"),
          { label: "문의 현황", path: "/admin/team-inquiries" },
          { label: "광고 설정", path: "/admin/team-ads" },
        ],
      },
      {
        label: "합주실", icon: Guitar, path: "/admin/band-rooms",
        alsoActiveOn: ["/admin/band-room-bookings", "/admin/band-room-ads"],
        children: [
          ...statusChildren("/admin/band-rooms", "bandRoomsPending"),
          { label: "예약 관리", path: "/admin/band-room-bookings" },
          { label: "광고 설정", path: "/admin/band-room-ads" },
        ],
      },
      { label: "교회", icon: Church, path: "/admin/churches", children: statusChildren("/admin/churches", "churchesPending") },
      { label: "차량 대여", icon: Bus, path: "/admin/vehicles", children: statusChildren("/admin/vehicles", "vehiclesPending") },
      { label: "음향 시공", icon: Volume2, path: "/admin/sound-construction", todo: "soundPending" },
    ],
  },
  {
    label: "쇼핑몰",
    entries: [
      { label: "굿즈", icon: Gift, path: "/admin/goods", children: statusChildren("/admin/goods", "goodsPending") },
      { label: "단체티", icon: Shirt, path: "/admin/shirts", children: statusChildren("/admin/shirts", "shirtsPending") },
    ],
  },
  {
    label: "회원 · 도구",
    entries: [
      {
        label: "회원", icon: Users, path: "/admin/users",
        children: [
          { label: "전체 회원", path: "/admin/users", tab: "all" },
          { label: "차단된 회원", path: "/admin/users", tab: "suspended" },
        ],
      },
      { label: "영수증 만들기", icon: ReceiptText, path: "/admin/receipts" },
      { label: "문자 템플릿", icon: MessageSquareText, path: "/admin/message-templates" },
      { label: "SNS 채널", icon: Share2, path: "/admin/sns" },
    ],
  },
];
