import { Header } from "../components/Header";
import {
  Calendar, MapPin, CheckCircle2, Clock, ChevronRight, Heart, Wallet, ArrowRight,
  Users, LogOut, Settings, AlertTriangle, PlusCircle, UserCircle, MessageCircle, FileText, History as HistoryIcon, Building2, CreditCard, Check, Phone, MapPinned, Sparkles,
  Pencil, ClipboardList, Tent, CalendarCheck, ClipboardCheck, ChevronDown,
} from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ScrollRestoration, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/AuthContext";
import { logOut, loginWithGoogle } from "../lib/auth";
import { db, functions } from "../lib/firebase"; 
import { collection, query, where, onSnapshot, orderBy, doc, updateDoc, getDoc } from "firebase/firestore";
import { BookingDetailModal } from "../components/BookingDetailModal";
import { MyShirtsManagerTab } from "../components/MyShirtsManagerTab";
import { MyGoodsManagerTab } from "../components/MyGoodsManagerTab";
import { MyVehicleFleetManagerTab } from "../components/MyVehicleFleetManagerTab";
import { MyVenueCoreManagerTab } from "../components/MyVenueCoreManagerTab";
import { MyTeamManagerTab } from "../components/MyTeamManagerTab";
import { httpsCallable } from "firebase/functions";
import { showAlert, showConfirm } from "../lib/dialog";

// "OO 관리자" 탭들(장소/티셔츠/굿즈/차량)이 공통으로 쓰는 구독 로직 - 본인이 직접
// 등록한(applicantUid) 리스팅뿐 아니라, 관리자가 /admin에서 managerEmails 배열에
// 추가해준 이메일로 로그인한 경우에도 같은 리스팅이 보이도록 두 쿼리를 각각 구독해서
// 합친다. managerEmails array-contains 쿼리에 status 필터까지 같이 걸면 새 복합
// 색인이 필요해지는데, 이 프로젝트는 firestore.indexes.json으로 색인을 관리하지 않고
// 있어서 status 필터는 받아온 뒤 이쪽에서 걸러낸다.
function subscribeMyListings(
  collectionName: string,
  uid: string,
  email: string | null | undefined,
  onChange: (docs: any[]) => void
) {
  let ownedDocs: any[] = [];
  let managedDocs: any[] = [];
  const emit = () => {
    const map = new Map<string, any>();
    [...ownedDocs, ...managedDocs].forEach((d) => map.set(d.id, d));
    onChange(Array.from(map.values()));
  };

  const ownedQuery = query(
    collection(db, collectionName),
    where("applicantUid", "==", uid),
    where("status", "==", "approved")
  );
  const unsubOwned = onSnapshot(ownedQuery, (snapshot) => {
    ownedDocs = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    emit();
  }, (error) => {
    console.error(`${collectionName} 소유 리스팅 조회 에러:`, error);
  });

  let unsubManaged = () => {};
  if (email) {
    const managedQuery = query(collection(db, collectionName), where("managerEmails", "array-contains", email));
    unsubManaged = onSnapshot(managedQuery, (snapshot) => {
      managedDocs = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((d: any) => d.status === "approved");
      emit();
    }, (error) => {
      console.error(`${collectionName} 매니저 위임 리스팅 조회 에러:`, error);
    });
  }

  return () => {
    unsubOwned();
    unsubManaged();
  };
}

// 상태 배지 컴포넌트 (Toss Style)
const StatusBadge = ({ status }: any) => {
  const getStatusUI = (status: string) => {
    switch (status) {
      case "pending":
        return { text: "답사 확인 중", color: "text-[#F9BA17] bg-[#FFF8E6]" };
      case "confirmed":
        return { text: "답사 가능", color: "text-[#3182F6] bg-[#E8F3FF]" };
      case "inspection_confirmed":
        return { text: "답사 확정", color: "text-[#3182F6] bg-[#E8F3FF]" };
      case "approved":
        return { text: "장소 결정 완료", color: "text-[#191F28] bg-[#E5E8EB]" };
      case "deposit_paid":
        return { text: "예약 확정", color: "text-[#00D082] bg-[#E6F9F2]" };
      case "rejected":
        return { text: "답사 불가", color: "text-[#F04452] bg-[#FEECEE]" };
      case "completed":
        return { text: "이용 완료", color: "text-[#8B95A1] bg-[#F2F4F6]" };
      default:
        return { text: "대기 중", color: "text-[#8B95A1] bg-[#F2F4F6]" };
    }
  };

  const ui = getStatusUI(status);
  return (
    <div className={`px-2.5 py-1 rounded-md text-[11px] font-black tracking-tight shrink-0 ${ui.color}`}>
      {ui.text}
    </div>
  );
};

// "YYYY-MM-DD" → "YYYY.MM.DD" (모바일 요약 카드에서 더 짧고 읽기 편하게)
const formatDotDate = (dateStr?: string) => (dateStr ? dateStr.replaceAll("-", ".") : "");
// 종료일은 월.일만 짧게 (예: "2025.08.15 ~ 08.17")
const formatDotDateShort = (dateStr?: string) => (dateStr ? dateStr.slice(5).replace("-", ".") : "");

// 예약 카드용 날짜 문구 - "2027년 1월 21일(목) ~ 23일(토) · 2박 3일" 처럼 읽기 쉽게
const KO_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const parseYmd = (s?: string) => {
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const formatBookingPeriod = (start?: string, end?: string) => {
  const s = parseYmd(start);
  if (!s) return "날짜 정보 없음";
  const head = `${s.getFullYear()}년 ${s.getMonth() + 1}월 ${s.getDate()}일(${KO_WEEKDAYS[s.getDay()]})`;
  const e = parseYmd(end);
  if (!e || e.getTime() === s.getTime()) return `${head} · 당일`;
  const tail = e.getFullYear() !== s.getFullYear()
    ? `${e.getFullYear()}년 ${e.getMonth() + 1}월 ${e.getDate()}일(${KO_WEEKDAYS[e.getDay()]})`
    : e.getMonth() !== s.getMonth()
      ? `${e.getMonth() + 1}월 ${e.getDate()}일(${KO_WEEKDAYS[e.getDay()]})`
      : `${e.getDate()}일(${KO_WEEKDAYS[e.getDay()]})`;
  const nights = Math.round((e.getTime() - s.getTime()) / 86400000);
  return `${head} ~ ${tail} · ${nights}박 ${nights + 1}일`;
};
const formatInspectionDate = (date?: string, time?: string) => {
  const d = parseYmd(date);
  if (!d) return `${date || ""} ${time || ""}`.trim();
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일(${KO_WEEKDAYS[d.getDay()]})${time ? ` ${time}` : ""}`;
};
const isPastDate = (date?: string) => {
  const d = parseYmd(date);
  if (!d) return false;
  const now = new Date();
  return d.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
};
// 예약 카드 맨 위 큰 상태 뱃지 (공용 StatusBadge는 다른 곳에서도 써서 그대로 두고 카드 전용으로 따로)
const BOOKING_CARD_STATUS: Record<string, { text: string; className: string }> = {
  pending: { text: "확인 중이에요", className: "bg-[#FFF8E6] text-[#E5A000]" },
  confirmed: { text: "답사 가능", className: "bg-[#E8F3FF] text-[#3182F6]" },
  inspection_confirmed: { text: "답사 확정", className: "bg-[#E8F3FF] text-[#3182F6]" },
  approved: { text: "결제 대기", className: "bg-[#FFF4E5] text-[#FF8A00]" },
  deposit_paid: { text: "예약 확정", className: "bg-[#E6F9F2] text-[#00A661]" },
  rejected: { text: "답사 불가", className: "bg-[#FEECEE] text-[#F04452]" },
  cancelled: { text: "반려됐어요", className: "bg-[#FEECEE] text-[#F04452]" },
  completed: { text: "이용 완료", className: "bg-[#F2F4F6] text-[#6B7684]" },
};

export function MyPage() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<"activity" | "myVenues" | "myShirts" | "myGoods" | "myVehicles" | "myTeams">("activity");
  const bookingListRef = useRef<HTMLDivElement>(null);

  const [myVenues, setMyVenues] = useState<any[]>([]);
  const [myBookings, setMyBookings] = useState<any[]>([]);
  const [myFavorites, setMyFavorites] = useState<any[]>([]);
  const [myShirts, setMyShirts] = useState<any[]>([]); // 승인된 내 단체티 업체들 (있으면 "티셔츠 관리자" 탭 노출, 여러 개 가능)
  const [myGoodsList, setMyGoodsList] = useState<any[]>([]); // 승인된 내 굿즈 업체들 (있으면 "굿즈 관리자" 탭 노출, 여러 개 가능)
  const [myVehicles, setMyVehicles] = useState<any[]>([]); // 승인된 내 차량 렌트 업체들 (있으면 "차량 관리자" 탭 노출, 여러 개 가능)
  const [myTeams, setMyTeams] = useState<any[]>([]); // 승인된 내 외부사역팀들 (있으면 "외부사역 관리자" 탭 노출, 여러 개 가능)
  const [selectedShirtId, setSelectedShirtId] = useState<string | null>(null);
  const [selectedGoodsId, setSelectedGoodsId] = useState<string | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState<any>(null);
  // 예약 카드의 "내 신청 내용" 펼침 여부 (예약 id별)
  const [openApplyIds, setOpenApplyIds] = useState<Record<string, boolean>>({});

  // [기능] 1단계: 답사 확정 (상세 정보 공개)
  // const handleConfirmInspection = async (bookingId: string) => {
  //   if (!window.confirm("이 장소로 답사를 확정하시겠습니까?\n확정 시 담당자 연락처와 상세 주소를 확인하실 수 있습니다.")) return;
  //   try {
  //     const bookingRef = doc(db, "bookings", bookingId);
  //     await updateDoc(bookingRef, { status: "inspection_confirmed" });
  //     alert("답사 신청이 확정되었습니다. 상세 정보를 확인해주세요.");
  //   } catch (error) {
  //     console.error("Error updating status:", error);
  //     alert("상태 변경 중 오류가 발생했습니다.");
  //   }
  // };

  // [기능] 1단계: 사용자가 답사 확정 버튼 클릭 시
  const handleConfirmInspection = async (booking: any) => {
    // 1. 예약 데이터 확인 (방어 코드)
    if (!booking || !booking.id) {
      await showAlert("예약 정보가 올바르지 않습니다.");
      return;
    }

    // 브라우저 기본 confirm 대신 확인 팝업을 띄우고, 팝업에서 "확정하기"를 누르면 아래 runConfirmInspection이 실행된다.
    setConfirmInspectionTarget(booking);
  };

  const [confirmInspectionTarget, setConfirmInspectionTarget] = useState<any>(null);
  const [isConfirmingInspection, setIsConfirmingInspection] = useState(false);
  // 답사 확정 완료 팝업에 보여줄 장소명 (null이면 닫힘)
  const [confirmedInspectionVenue, setConfirmedInspectionVenue] = useState<string | null>(null);

  const runConfirmInspection = async () => {
    const booking = confirmInspectionTarget;
    if (!booking || isConfirmingInspection) return;
    setIsConfirmingInspection(true);
    setConfirmInspectionTarget(null);

    try {
      const bookingRef = doc(db, "bookings", booking.id);

      // 2. 파이어베이스 상태 업데이트
      await updateDoc(bookingRef, { status: "inspection_confirmed" });

      // ================= [🔥 여기부터 교체되었습니다] =================
      // 3. Firebase Functions를 통해 백엔드 알림 함수 호출 (에러 해결)
      const triggerAdminNotification = httpsCallable(functions, "triggerAdminNotification");

      await triggerAdminNotification({
        type: 'CONFIRM',
        payload: {
          venueName: booking.venueName || "알 수 없는 장소",
          userName: `${user?.displayName || '사용자'} (${user?.email || '이메일 없음'})`
        }
      });
      // ==========================================================

      // 브라우저 기본 alert 대신 완료 팝업
      setConfirmedInspectionVenue(booking.venueName || "");
    } catch (error) {
      console.error("Error updating status:", error);
      await showAlert("상태 변경 중 오류가 발생했습니다.");
    } finally {
      setIsConfirmingInspection(false);
    }
  };
  // [신규 기능] 2단계: 답사 후 장소 최종 결정 (approved 상태로 변경)
  // const handleFinalPlaceConfirm = (bookingId: string) => {
  //   // 1. 상태 업데이트(updateDoc) 로직을 아예 삭제합니다.
  //   // 2. 사용자가 확인을 누르면 바로 결제 페이지로 랜딩시킵니다.

  //   const message = "답사를 다녀오셨나요?\n이 장소로 최종 결정하시겠습니까?\n\n확인을 누르시면 장소 예약금 결제 페이지로 이동합니다.";

  //   if (window.confirm(message)) {
  //     // DB 업데이트 없이 바로 결제 화면으로 이동
  //     navigate(`/payment-setup/${bookingId}`);
  //   }
  // };

  const handleFinalPlaceConfirm = async (booking: any) => {
    if (!booking || !booking.id) {
      await showAlert("예약 정보가 올바르지 않습니다.");
      return;
    }

    const message = "답사를 다녀오셨나요?\n이 장소로 최종 결정하시겠습니까?\n\n확인을 누르시면 장소 예약금 결제 페이지로 이동합니다.";

    if ((await showConfirm(message))) {
      try {
        // 결제 페이지 이동 전 관리자에게 알림 발송
        // await sendSlackNotification('FINAL_DECISION', {
        //   venueName: booking.venueName || "알 수 없는 장소",
        //   userName: `${user?.displayName || '사용자'} (${user?.email || '이메일 없음'})`
        // });

        // 결제 화면으로 이동
        navigate(`/payment-setup/${booking.id}`);
      } catch (error) {
        console.error("Slack notification error:", error);
        // 알림 실패와 상관없이 결제 페이지로는 이동시킵니다.
        navigate(`/payment-setup/${booking.id}`);
      }
    }
  };

  // 승인된 내 장소만 "장소 관리자" 탭에서 자기 관리 대상으로 노출한다 (티셔츠/굿즈/차량과
  // 동일한 규칙). applicantUid로 등록한 것뿐 아니라, 관리자가 managerEmails에 추가해준
  // 계정으로 로그인한 경우도 같이 뜬다 (subscribeMyListings 참고). 로그인 필수화 이전에
  // 등록되어 applicantUid도 없고 managerEmails도 아직 안 채워진 장소는 여전히 여기 안
  // 뜨므로, 그런 기존 장소는 관리자가 /admin에서 매니저 계정을 지정해줘야 한다.
  useEffect(() => {
    if (!user) return;
    return subscribeMyListings("venues", user.uid, user.email, setMyVenues);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const q = query(
      collection(db, "bookings"),
      where("email", "==", user.email || ""),
      orderBy("createdAt", "desc")
    );

    const unsubscribe = onSnapshot(q, async (snapshot) => {
      const bookingDocs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      const combinedBookings = await Promise.all(
        bookingDocs.map(async (booking: any) => {
          if (booking.venueId) {
            try {
              const venueDoc = await getDoc(doc(db, "venues", booking.venueId));
              if (venueDoc.exists()) {
                const venueData = venueDoc.data();
                return {
                  ...booking,
                  location: venueData.location || venueData.addressDetail,
                  pastorContact: venueData.applicantContact || venueData.contact,
                };
              }
            } catch (err) {
              console.error("Venue fetch error:", err);
            }
          }
          return booking;
        })
      );

      setMyBookings(combinedBookings);
    }, (error) => {
      console.error("Bookings 리스너 에러:", error);
    });

    return () => unsubscribe();
  }, [user]);

  useEffect(() => {
    if (!user) return;
    return subscribeMyListings("groupShirts", user.uid, user.email, setMyShirts);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    return subscribeMyListings("goodsStore", user.uid, user.email, setMyGoodsList);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    return subscribeMyListings("vehicleRentals", user.uid, user.email, setMyVehicles);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    return subscribeMyListings("ministryTeams", user.uid, user.email, setMyTeams);
  }, [user]);

  useEffect(() => {
    const loadFavorites = () => {
      const storageKey = user ? "stayon_planner_member" : "stayon_planner_guest";
      const saved = localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey);
      if (saved) setMyFavorites(JSON.parse(saved));
    };
    loadFavorites();
  }, [user]);

  if (loading) return (
    <div className="min-h-screen bg-[#F2F4F6] flex items-center justify-center">
      <div className="animate-spin w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full" />
    </div>
  );

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F2F4F6] font-sans antialiased text-[#333D4B]">
        <main className="max-w-md mx-auto px-6 pt-24 pb-20">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="bg-white p-10 rounded-[40px] shadow-sm border border-gray-100 text-center">
            <div className="w-16 h-16 bg-blue-50 rounded-[24px] flex items-center justify-center mb-8 mx-auto">
              <UserCircle className="w-9 h-9 text-blue-600" />
            </div>
            <h2 className="text-2xl font-black text-[#191F28] mb-4 leading-tight">로그인하고<br />편하게 관리해보세요</h2>
            <button onClick={loginWithGoogle} className="w-full h-14 bg-white text-[#3c4043] rounded-[18px] font-bold text-[16px] shadow-sm border border-gray-200 hover:bg-gray-50 transition-all flex items-center justify-center gap-3">
              구글로 계속하기
            </button>
          </motion.div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F2F4F6] font-sans antialiased text-[#333D4B]">
      <ScrollRestoration />

      {/* 답사 확정 확인 팝업 - 브라우저 기본 confirm 대신 */}
      <AnimatePresence>
        {confirmInspectionTarget && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => setConfirmInspectionTarget(null)}
            className="fixed inset-0 z-[300] bg-black/40 backdrop-blur-sm flex items-center justify-center p-5"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 20 }} animate={{ scale: 1, opacity: 1, y: 0 }} exit={{ scale: 0.95, opacity: 0 }}
              transition={{ type: "spring", damping: 20, stiffness: 260 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog" aria-modal="true"
              className="w-full max-w-[360px] bg-white rounded-[32px] p-7 text-center shadow-[0_24px_80px_-20px_rgba(0,0,0,0.3)]"
            >
              <div className="w-20 h-20 mx-auto mb-6 bg-[#F2F8FF] rounded-full flex items-center justify-center">
                <MapPinned className="w-9 h-9 text-[#3182F6]" strokeWidth={2.5} />
              </div>
              <h2 className="text-[22px] font-black tracking-tight text-[#191F28] mb-2">이 장소로 답사를 확정할까요?</h2>
              {confirmInspectionTarget.venueName && (
                <p className="text-[15px] font-black text-[#3182F6] mb-3">{confirmInspectionTarget.venueName}</p>
              )}
              <p className="text-[14px] font-bold text-[#6B7684] leading-relaxed break-keep mb-7">
                확정하면 담당자 연락처와<br />상세 주소를 확인하실 수 있어요.
              </p>
              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmInspectionTarget(null)}
                  className="flex-1 h-[56px] bg-[#F2F4F6] hover:bg-[#E5E8EB] text-[#4E5968] rounded-[18px] font-black text-[16px] transition-all active:scale-[0.98]"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={runConfirmInspection}
                  className="flex-[1.4] h-[56px] bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-[18px] font-black text-[16px] shadow-lg shadow-[#3182F6]/20 transition-all active:scale-[0.98]"
                >
                  확정하기
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 답사 확정 완료 팝업 - 브라우저 기본 alert 대신 */}
      <AnimatePresence>
        {confirmedInspectionVenue !== null && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={() => setConfirmedInspectionVenue(null)}
            className="fixed inset-0 z-[300] bg-black/40 backdrop-blur-sm flex items-center justify-center p-5"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 20 }} animate={{ scale: 1, opacity: 1, y: 0 }} exit={{ scale: 0.95, opacity: 0 }}
              transition={{ type: "spring", damping: 20, stiffness: 260 }}
              onClick={(e) => e.stopPropagation()}
              role="dialog" aria-modal="true"
              className="w-full max-w-[360px] bg-white rounded-[32px] p-7 text-center shadow-[0_24px_80px_-20px_rgba(0,0,0,0.3)]"
            >
              <motion.div
                initial={{ scale: 0.5 }} animate={{ scale: 1 }}
                transition={{ type: "spring", damping: 12, delay: 0.1 }}
                className="w-20 h-20 mx-auto mb-6 bg-[#F2F8FF] rounded-full flex items-center justify-center"
              >
                <Check className="w-10 h-10 text-[#3182F6]" strokeWidth={4} />
              </motion.div>
              <h2 className="text-[22px] font-black tracking-tight text-[#191F28] mb-2">답사가 확정되었어요</h2>
              {confirmedInspectionVenue && (
                <p className="text-[15px] font-black text-[#3182F6] mb-3">{confirmedInspectionVenue}</p>
              )}
              <p className="text-[14px] font-bold text-[#6B7684] leading-relaxed break-keep mb-7">
                이제 담당자 연락처와 상세 주소를<br />확인하실 수 있어요.
              </p>
              <button
                type="button"
                onClick={() => setConfirmedInspectionVenue(null)}
                className="w-full h-[56px] bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-[18px] font-black text-[17px] shadow-lg shadow-[#3182F6]/20 transition-all active:scale-[0.98]"
              >
                확인
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <main className="max-w-6xl mx-auto px-4 py-6 md:px-6 md:py-12">

        {/* ===== 모바일 전용: 앱 느낌의 요약 화면 (요청하신 목업 스타일) ===== */}
        <div className="md:hidden space-y-3 mb-6">
          <div className="flex items-center justify-between px-1 mb-1">
            <h1 className="text-[17px] font-black text-[#191F28]">내 정보</h1>
            <button onClick={() => navigate("/settings/profile")} className="p-2 -mr-2 text-[#8B95A1] active:scale-90 transition-transform">
              <Pencil className="w-[18px] h-[18px]" />
            </button>
          </div>

          <div className="bg-white rounded-[22px] border border-gray-100 shadow-sm p-4 flex items-center gap-3.5">
            {user.photoURL ? (
              <img src={user.photoURL} alt="프로필" className="w-14 h-14 rounded-full object-cover shrink-0 border-2 border-gray-50" />
            ) : (
              <div className="w-14 h-14 rounded-full bg-[#3182F6] flex items-center justify-center text-white font-black text-[20px] shrink-0">
                {user.displayName?.[0] || "?"}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <h2 className="text-[16px] font-black text-[#191F28] truncate">{user.displayName}님</h2>
              <p className="text-[#8B95A1] font-bold text-[12px] truncate">{user.email}</p>
              <span className="inline-block mt-1.5 px-2 py-0.5 bg-blue-50 text-blue-600 rounded-md text-[10px] font-black">일반 멤버</span>
            </div>
          </div>

          <div className="bg-white rounded-[22px] border border-gray-100 shadow-sm flex divide-x divide-gray-100 overflow-hidden">
            {[
              { label: "총 예약", value: `${myBookings.length}건` },
              { label: "다녀온 장소", value: `${myBookings.filter(b => b.status === 'approved' || b.status === 'deposit_paid').length}곳` },
              { label: "저장한 장소", value: `${myFavorites.length}곳`, onClick: () => navigate('/planner') },
            ].map((stat, i) => (
              <div key={i} onClick={stat.onClick} className={`flex-1 py-3.5 text-center ${stat.onClick ? "cursor-pointer active:bg-gray-50" : ""}`}>
                <p className="text-[17px] font-black text-[#3182F6] leading-tight">{stat.value}</p>
                <p className="text-[11px] font-bold text-[#8B95A1] mt-0.5">{stat.label}</p>
              </div>
            ))}
          </div>

          {myBookings.length > 0 && (
            <div className="pt-2">
              <h3 className="text-[14px] font-black text-[#191F28] px-1 mb-2">최근 예약</h3>
              <div className="space-y-2.5">
                {myBookings.slice(0, 2).map((booking) => (
                  <div key={booking.id} className="bg-white rounded-[18px] border border-gray-100 shadow-sm p-4">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <h4 className="text-[15px] font-black text-[#191F28] truncate">{booking.venueName || "장소명 없음"}</h4>
                      <StatusBadge status={booking.status} />
                    </div>
                    <div className="flex items-center gap-3 text-[12px] font-bold text-[#8B95A1] mb-3">
                      <span className="flex items-center gap-1"><Calendar className="w-3.5 h-3.5 shrink-0" />
                        {formatDotDate(booking.startDate)}{booking.endDate ? ` ~ ${formatDotDateShort(booking.endDate)}` : ""}
                      </span>
                      <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5 shrink-0" />{booking.headcount || 0}명</span>
                    </div>
                    <div className="flex items-center justify-between pt-3 border-t border-gray-50">
                      <div>
                        <p className="text-[10px] font-bold text-[#ADB5BD]">결제금액</p>
                        <p className="text-[16px] font-black text-[#191F28]">{Number(booking.totalPrice || booking.depositPrice || 0).toLocaleString()}원</p>
                      </div>
                      <button
                        onClick={() => { setSelectedBooking(booking); setIsModalOpen(true); }}
                        className="px-3.5 py-2 bg-[#F2F8FF] text-[#3182F6] rounded-full text-[12px] font-black active:scale-95 transition-transform"
                      >
                        예약 상세
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white rounded-[18px] border border-gray-100 shadow-sm divide-y divide-gray-50 overflow-hidden">
            <button
              onClick={() => { setActiveTab("activity"); bookingListRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
              className="w-full flex items-center gap-3 p-4 text-left active:bg-gray-50 transition-colors"
            >
              <div className="w-9 h-9 bg-[#F2F8FF] rounded-xl flex items-center justify-center shrink-0"><ClipboardList className="w-4 h-4 text-[#3182F6]" /></div>
              <div className="flex-1 min-w-0">
                <p className="text-[14px] font-black text-[#191F28]">내 예약 내역</p>
                <p className="text-[12px] font-bold text-[#ADB5BD]">{myBookings.length}건의 예약</p>
              </div>
              <ChevronRight className="w-4 h-4 text-[#D1D6DB] shrink-0" />
            </button>
            <button
              onClick={() => { setActiveTab("activity"); bookingListRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}
              className="w-full flex items-center gap-3 p-4 text-left active:bg-gray-50 transition-colors"
            >
              <div className="w-9 h-9 bg-[#F2FDF5] rounded-xl flex items-center justify-center shrink-0"><Tent className="w-4 h-4 text-[#2DCA72]" /></div>
              <div className="flex-1 min-w-0">
                <p className="text-[14px] font-black text-[#191F28]">사전답사 내역</p>
                <p className="text-[12px] font-bold text-[#ADB5BD]">
                  {myBookings.filter(b => b.type === 'inspection').length}건
                  {myBookings.filter(b => b.type === 'inspection' && (b.status === 'pending' || b.status === 'confirmed')).length > 0 ? " 검토 중" : ""}
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-[#D1D6DB] shrink-0" />
            </button>
            <button
              onClick={() => navigate("/checklists")}
              className="w-full flex items-center gap-3 p-4 text-left active:bg-gray-50 transition-colors"
            >
              <div className="w-9 h-9 bg-[#FFF8E8] rounded-xl flex items-center justify-center shrink-0"><ClipboardCheck className="w-4 h-4 text-[#F2994A]" /></div>
              <div className="flex-1 min-w-0">
                <p className="text-[14px] font-black text-[#191F28]">사전답사 체크리스트</p>
                <p className="text-[12px] font-bold text-[#ADB5BD]">답사 가서 확인한 내용 기록하기</p>
              </div>
              <ChevronRight className="w-4 h-4 text-[#D1D6DB] shrink-0" />
            </button>
          </div>
        </div>

        {/* ===== 데스크톱 전용: 기존 레이아웃 그대로 ===== */}
        <section className="hidden md:flex bg-white p-8 rounded-[40px] shadow-sm border border-gray-100 mb-10 md:flex-row items-center justify-between gap-6">
          <div className="flex flex-row items-center gap-6 text-left">
            <img src={user.photoURL || ""} alt="p" className="w-20 h-20 rounded-[30px] object-cover border-4 border-gray-50" />
            <div>
              <div className="flex items-center justify-start gap-2 mb-1 flex-wrap">
                <h1 className="text-2xl font-black text-[#191F28]">{user.displayName}님</h1>
                <span className="px-2.5 py-1 bg-blue-50 text-blue-600 rounded-lg text-xs font-black">일반 멤버</span>
              </div>
              <p className="text-[#8B95A1] font-bold text-[15px] break-all">{user.email}</p>
            </div>
          </div>
          <div className="flex gap-3 w-auto">
            <button onClick={() => navigate("/settings/profile")} className="px-5 py-3.5 bg-[#F2F4F6] rounded-xl text-[14px] font-black text-[#4E5968] hover:bg-[#E5E8EB] transition-all flex items-center gap-2">
              <Settings className="w-4 h-4 shrink-0" /> 정보 수정
            </button>
            <button onClick={async () => { await logOut(); navigate("/"); }} className="px-5 py-3 bg-[#F04452] text-white rounded-2xl text-sm font-bold hover:bg-red-600 transition-all flex items-center gap-2">
              <LogOut className="w-4 h-4 shrink-0" /> 로그아웃
            </button>
          </div>
        </section>

        <div className="hidden md:grid grid-cols-2 lg:grid-cols-4 gap-6 mb-10">
          {[
            { label: "답사 완료 리스트", value: `${myBookings.filter(b => b.status === 'approved' || b.status === 'deposit_paid').length}건`, icon: FileText, color: "text-[#3182F6]" },
            { label: "찜한 장소", value: `${myFavorites.length}개`, icon: Heart, color: "text-[#F04452]", onClick: () => navigate('/planner') },
            { label: "전체 내역", value: `${myBookings.length}건`, icon: HistoryIcon, color: "text-[#8B95A1]" },
            { label: "사전답사 체크리스트", value: "기록하기", icon: ClipboardCheck, color: "text-[#F2994A]", onClick: () => navigate('/checklists') },
          ].map((stat, i) => (
            <div key={i} onClick={stat.onClick} className="bg-white p-7 rounded-[32px] shadow-sm border border-transparent hover:border-gray-100 transition-all cursor-pointer group flex items-center gap-5">
              <div className="w-14 h-14 bg-gray-50 rounded-2xl flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
                <stat.icon className={`w-7 h-7 ${stat.color}`} />
              </div>
              <div>
                <p className="text-[14px] font-bold text-[#8B95A1] mb-0.5">{stat.label}</p>
                <p className="text-[20px] font-black text-[#191F28]">{stat.value}</p>
              </div>
            </div>
          ))}
        </div>

        <div ref={bookingListRef} className="bg-white rounded-[24px] md:rounded-[40px] shadow-sm border border-gray-100 overflow-hidden mb-5 md:mb-10 scroll-mt-4">
          {/* 최대 5개(내 활동 + 장소/티셔츠/굿즈/차량 관리자)까지 뜰 수 있는데, 줄바꿈도
              가로 스크롤도 없이 flex로만 나열돼 있어서 모바일 좁은 화면에서 다 같이 뜨면
              글자가 찌그러지듯 좁아졌다. shrink-0 + whitespace-nowrap으로 찌그러짐 자체를
              막고, 대신 안 들어가는 만큼은 가로 스크롤되게(모바일은 스와이프로 자연스럽게) */}
          <div className="flex overflow-x-auto scrollbar-hide border-b border-gray-50 px-4 md:px-8 bg-[#F9FAFB]">
            {[
              { id: "activity", label: "내 활동" },
              { id: "myVenues", label: "장소 관리자" },
              ...(myShirts.length > 0 ? [{ id: "myShirts", label: "티셔츠 관리자" }] : []),
              ...(myGoodsList.length > 0 ? [{ id: "myGoods", label: "굿즈 관리자" }] : []),
              ...(myVehicles.length > 0 ? [{ id: "myVehicles", label: "차량 관리자" }] : []),
              ...(myTeams.length > 0 ? [{ id: "myTeams", label: "외부사역 관리자" }] : []),
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`relative shrink-0 whitespace-nowrap py-3.5 px-2.5 md:py-6 md:px-4 text-[13px] md:text-[17px] font-bold transition-all ${activeTab === tab.id ? "text-[#191F28]" : "text-[#ADB5BD] hover:text-[#8B95A1]"}`}
              >
                {tab.label}
                {activeTab === tab.id && <motion.div layoutId="activeTabIndicator" className="absolute bottom-0 left-0 right-0 h-[3px] bg-[#3182F6] rounded-t-full" />}
              </button>
            ))}
          </div>

          <div className="p-4 md:p-10">
            <AnimatePresence mode="wait">
              {activeTab === "activity" ? (
                <motion.div key="activity" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-8 md:space-y-12">
                  <div>
                    <h3 className="text-[16px] md:text-xl font-black text-[#191F28] mb-4 md:mb-8 px-1 md:px-2">예약 및 결제 현황</h3>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-5">
                      {myBookings.length > 0 ? myBookings.map((booking) => (
                        <div key={booking.id} className="flex flex-col bg-white rounded-[22px] md:rounded-[28px] border border-[#E5E8EB] p-5 md:p-7 transition-shadow hover:shadow-[0_8px_24px_rgba(0,0,0,0.06)]">
                          {/* 가독성 개편: 상태 뱃지 하나 + 장소명 + "몇 월 며칠 ~ 며칠 · 몇 박" + 한 줄 정보 목록 +
                              맨 아래 "다음에 할 일" 박스. 버튼 동작(답사 확정 / 최종 확정 / 결제 이동)은 기존 그대로.
                              상세 팝업 대신 카드 안 "내 신청 내용"을 펼쳐서 본다. */}
                          <div>
                            {/* 장소명 바로 옆에 상태 뱃지 (이름이 길면 뱃지는 다음 줄로 자연스럽게 넘어감) */}
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                              <h4 className="text-[20px] md:text-[24px] font-black text-[#191F28] leading-tight break-keep">
                                {booking.venueName || "장소명 없음"}
                              </h4>
                              <span className={`shrink-0 inline-flex items-center px-2.5 py-1 rounded-full text-[13px] md:text-[14px] font-bold ${(BOOKING_CARD_STATUS[booking.status] || { className: "bg-[#F2F4F6] text-[#6B7684]" }).className}`}>
                                {booking.status === "deposit_paid" && <CheckCircle2 className="w-4 h-4 mr-1" />}
                                {(BOOKING_CARD_STATUS[booking.status] || { text: "확인 중이에요" }).text}
                              </span>
                            </div>
                            <p className="mt-1.5 text-[15px] md:text-[17px] font-bold text-[#4E5968] break-keep">
                              {formatBookingPeriod(booking.startDate, booking.endDate)}
                            </p>

                            <dl className="mt-5 pt-4 border-t border-[#F2F4F6] space-y-3">
                              {(booking.status === 'inspection_confirmed' || booking.status === 'approved' || booking.status === 'deposit_paid') && (
                                <>
                                  <div className="flex gap-4">
                                    <dt className="w-[88px] md:w-[104px] shrink-0 text-[14px] md:text-[15px] font-medium text-[#8B95A1]">주소</dt>
                                    <dd className="flex-1 min-w-0 text-[14px] md:text-[15px] font-bold text-[#333D4B] break-keep">{booking.location || "주소 정보를 불러올 수 없어요"}</dd>
                                  </div>
                                  <div className="flex gap-4">
                                    <dt className="w-[88px] md:w-[104px] shrink-0 text-[14px] md:text-[15px] font-medium text-[#8B95A1]">담당자 연락처</dt>
                                    <dd className="flex-1 min-w-0 text-[14px] md:text-[15px] font-bold text-[#333D4B]">
                                      {booking.pastorContact ? (
                                        <a href={`tel:${booking.pastorContact}`} onClick={(e) => e.stopPropagation()} className="text-[#3182F6] hover:underline">{booking.pastorContact}</a>
                                      ) : "확정 후 담당자가 연락드릴 예정이에요"}
                                    </dd>
                                  </div>
                                </>
                              )}
                              {booking.confirmedInspectionDate && (
                                <div className="flex gap-4">
                                  <dt className="w-[88px] md:w-[104px] shrink-0 text-[14px] md:text-[15px] font-medium text-[#8B95A1]">사전답사</dt>
                                  <dd className={`flex-1 min-w-0 text-[14px] md:text-[15px] font-bold break-keep ${isPastDate(booking.confirmedInspectionDate) ? "text-[#8B95A1]" : "text-[#3182F6]"}`}>
                                    {formatInspectionDate(booking.confirmedInspectionDate, booking.confirmedInspectionTime)}
                                    {isPastDate(booking.confirmedInspectionDate) ? " · 다녀왔어요" : " · 확정됐어요"}
                                  </dd>
                                </div>
                              )}
                            </dl>

                            {/* 내 신청 내용 - 누르면 그 자리에서 펼쳐짐 (예전 상세 팝업 대신) */}
                            <div className="mt-4 rounded-2xl bg-[#F9FAFB]">
                              <button
                                type="button"
                                onClick={() => setOpenApplyIds((prev) => ({ ...prev, [booking.id]: !prev[booking.id] }))}
                                aria-expanded={!!openApplyIds[booking.id]}
                                className="w-full flex items-center justify-between px-4 h-12 rounded-2xl hover:bg-[#F2F4F6] active:bg-[#E5E8EB] transition-colors"
                              >
                                <span className="text-[14px] md:text-[15px] font-bold text-[#4E5968]">내 신청 내용</span>
                                <motion.span animate={{ rotate: openApplyIds[booking.id] ? 180 : 0 }} transition={{ duration: 0.2 }}>
                                  <ChevronDown className="w-5 h-5 text-[#8B95A1]" />
                                </motion.span>
                              </button>
                              <AnimatePresence initial={false}>
                                {openApplyIds[booking.id] && (
                                  <motion.div
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: "auto", opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    transition={{ duration: 0.22, ease: "easeOut" }}
                                    className="overflow-hidden"
                                  >
                                    <dl className="px-4 pb-4 pt-1 space-y-3">
                                      {[
                                        { label: "교회", value: booking.churchName },
                                        { label: "신청자", value: booking.contactName || booking.name },
                                        { label: "연락처", value: booking.phone || booking.contact },
                                        { label: "이메일", value: booking.email },
                                        { label: "요청사항", value: booking.specialRequests || "없음" },
                                      ].filter((row) => row.value).map((row) => (
                                        <div key={row.label} className="flex gap-4">
                                          <dt className="w-[88px] md:w-[104px] shrink-0 text-[14px] md:text-[15px] font-medium text-[#8B95A1]">{row.label}</dt>
                                          <dd className="flex-1 min-w-0 text-[14px] md:text-[15px] font-bold text-[#333D4B] break-all whitespace-pre-line">{row.value}</dd>
                                        </div>
                                      ))}
                                    </dl>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          </div>

                          {/* 다음에 할 일 */}
                          <div className="mt-auto pt-5">
                            {/* 1단계: 관리자 승인 후 (confirmed) */}
                            {booking.status === 'confirmed' && (
                              <div className="bg-[#F2F8FF] rounded-2xl p-4 md:p-5 flex flex-col gap-3">
                                <div className="flex-1">
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#191F28]">답사가 가능해요</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">답사를 확정하면 상세 주소를 볼 수 있어요.</p>
                                </div>
                                <button
                                  onClick={() => handleConfirmInspection(booking)}
                                  className="w-full shrink-0 px-6 h-12 bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-xl font-bold active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 text-[15px]"
                                >
                                  <Check className="w-5 h-5" /> 답사 정보 확인
                                </button>
                              </div>
                            )}

                            {/* 2단계: 사용자가 답사 확정 후 (inspection_confirmed) */}
                            {booking.status === 'inspection_confirmed' && (
                              <div className="bg-[#F9FAFB] rounded-2xl p-4 md:p-5 flex flex-col gap-3">
                                <div>
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#191F28]">답사를 다녀오셨나요?</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">장소가 마음에 드시면 최종 확정을 눌러 주세요. 결제하면 일정이 잡혀요.</p>
                                </div>
                                <div className="flex flex-col gap-2">
                                  <button
                                    onClick={() => handleFinalPlaceConfirm(booking)}
                                    className="flex-1 h-12 bg-[#191F28] text-white rounded-xl font-bold active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 text-[15px]"
                                  >
                                    <CheckCircle2 className="w-5 h-5 text-[#64A8FF]" /> 장소 최종 확정하기
                                  </button>
                                  {/* 답사 다녀오기 직전/직후 현장에서 폰으로 바로 체크할 수 있는 체크리스트 도구로 연결 */}
                                  <button
                                    onClick={() => navigate(`/checklist/new${booking.venueId ? `?venueId=${booking.venueId}` : ""}`)}
                                    className="flex-1 h-12 bg-white border border-[#E5E8EB] text-[#3182F6] rounded-xl font-bold active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 text-[14px]"
                                  >
                                    <ClipboardList className="w-4 h-4" /> 사전답사 체크리스트 쓰기
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* 3단계: 장소 최종 결정 후 결제 대기 (approved) */}
                            {booking.status === 'approved' && (
                              <div className="bg-[#FFF8F0] rounded-2xl p-4 md:p-5 flex flex-col gap-3">
                                <div className="flex-1">
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#191F28]">장소 예약금을 결제해 주세요</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">결제하면 바로 예약이 확정되고, 다른 사람은 이 날짜를 예약할 수 없어요.</p>
                                </div>
                                <button
                                  onClick={() => navigate(`/payment-setup/${booking.id}`)}
                                  className="w-full shrink-0 px-6 h-12 bg-[#3182F6] hover:bg-[#1B64DA] text-white rounded-xl font-bold active:scale-[0.98] transition-all flex items-center justify-center gap-1.5 text-[15px]"
                                >
                                  <CreditCard className="w-5 h-5" /> 장소 예약금 결제하기
                                </button>
                              </div>
                            )}

                            {/* 4단계: 최종 예약 확정 (deposit_paid) */}
                            {booking.status === 'deposit_paid' && (
                              <div className="bg-[#F0FBF6] rounded-2xl p-4 md:p-5 flex items-start gap-3">
                                <CheckCircle2 className="w-6 h-6 text-[#00A661] shrink-0" />
                                <div>
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#191F28]">예약이 확정됐어요</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">잔금은 행사가 끝난 뒤 현장에서 결제해 주세요.</p>
                                </div>
                              </div>
                            )}

                            {/* 위 4단계 외 나머지 상태 - 반려(cancelled)는 따로 안내 */}
                            {!['confirmed', 'inspection_confirmed', 'approved', 'deposit_paid'].includes(booking.status) && (
                              booking.status === 'cancelled' ? (
                                <div className="bg-[#FFF5F6] rounded-2xl p-4 md:p-5">
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#F04452]">신청이 반려됐어요</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">다른 장소로 다시 신청해 주세요.</p>
                                </div>
                              ) : (
                                <div className="bg-[#F9FAFB] rounded-2xl p-4 md:p-5">
                                  <p className="text-[15px] md:text-[16px] font-bold text-[#191F28]">관리자가 확인하고 있어요</p>
                                  <p className="mt-0.5 text-[14px] font-medium text-[#4E5968] break-keep">답사 가능 여부를 확인한 뒤 안내해 드릴게요.</p>
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      )) : (
                        <div className="lg:col-span-2 py-14 md:py-20 text-center bg-white rounded-[22px] md:rounded-[32px] border border-dashed border-gray-200">
                          <p className="text-[#ADB5BD] font-bold text-[13px] md:text-base">아직 신청 내역이 없습니다.</p>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-4 md:mb-8 px-1 md:px-2 pt-6 md:pt-10 border-t border-gray-100">
                      <h3 className="text-[16px] md:text-xl font-black text-[#191F28]">내가 즐겨찾기한 장소</h3>
                      <button onClick={() => navigate('/planner')} className="text-[13px] md:text-[14px] font-black text-[#3182F6] flex items-center gap-1 shrink-0">
                        플래너 보기 <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-6">
                      {myFavorites.length > 0 ? myFavorites.map(fav => (
                        <div key={fav.id} onClick={() => navigate(`/venue/${fav.id}`)} className="bg-white rounded-[22px] md:rounded-[32px] overflow-hidden border border-gray-100 shadow-sm group cursor-pointer hover:shadow-xl transition-all">
                          <div className="h-36 md:h-44 overflow-hidden relative">
                            <img src={fav.images?.[0] || "https://images.unsplash.com/photo-1544427928-c49cdfebf194?q=80&w=500&auto=format&fit=crop"} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                          </div>
                          <div className="p-4 md:p-6">
                            <h4 className="font-black text-[15px] md:text-lg text-[#191F28] mb-1 truncate">{fav.venueName || fav.name}</h4>
                            <p className="text-[#8B95A1] font-bold text-[12px] md:text-sm flex items-center gap-1.5 truncate"><MapPin className="w-3.5 h-3.5 shrink-0" />{fav.location || "지역 정보 없음"}</p>
                          </div>
                        </div>
                      )) : (
                        <div onClick={() => navigate('/venues')} className="col-span-1 md:col-span-3 py-12 md:py-16 text-center bg-gray-50 rounded-[22px] md:rounded-[32px] border border-dashed border-gray-200 cursor-pointer">
                          <p className="text-[#ADB5BD] font-bold text-[13px] md:text-base">찜한 장소가 없습니다.</p>
                        </div>
                      )}
                    </div>
                  </div>
                </motion.div>
              ) : activeTab === "myVenues" ? (
                <motion.div key="myVenues" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-5 md:space-y-8">
                  <div className="bg-[#3182F6] p-6 md:p-10 rounded-[24px] md:rounded-[40px] text-white flex flex-col md:flex-row items-center text-center md:text-left justify-between gap-4 md:gap-8 shadow-xl shadow-blue-100">
                    <div>
                      <h3 className="text-[19px] md:text-[26px] font-black mb-2 md:mb-3 text-white break-keep">남는 공간으로 수익을 창출하세요</h3>
                      <p className="text-white/80 font-bold text-[13px] md:text-[16px] leading-relaxed italic">건강한 기독교 공간 공유 문화</p>
                    </div>
                    <button onClick={() => navigate("/register")} className="w-full md:w-auto justify-center bg-white text-[#3182F6] px-5 py-3.5 md:px-8 md:py-5 rounded-[18px] md:rounded-[22px] font-black hover:scale-105 transition-all text-[14px] md:text-[16px] flex items-center gap-2 shadow-lg shrink-0">
                      <PlusCircle className="w-5 h-5 md:w-6 md:h-6" /> 새 장소 등록
                    </button>
                  </div>

                  <div className="space-y-6 pt-2 md:pt-6">
                    {myVenues.length > 0 ? (
                      <>
                        {myVenues.length > 1 && (
                          <div className="flex gap-2 overflow-x-auto pb-1">
                            {myVenues.map((v) => (
                              <button
                                key={v.id}
                                onClick={() => setSelectedVenueId(v.id)}
                                className={`shrink-0 px-4 py-2.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-all ${(selectedVenueId || myVenues[0].id) === v.id ? "bg-[#191F28] text-white" : "bg-[#F2F4F6] text-[#6B7684] hover:bg-[#E5E8EB]"}`}
                              >
                                {v.venueName}
                              </button>
                            ))}
                          </div>
                        )}
                        {(() => {
                          const current = myVenues.find((v) => v.id === selectedVenueId) || myVenues[0];
                          return current && <MyVenueCoreManagerTab key={current.id} venue={current} />;
                        })()}
                      </>
                    ) : (
                      <div className="py-20 text-center bg-gray-50 rounded-[40px] border border-dashed border-gray-200">
                        <Building2 className="w-12 h-12 text-gray-200 mx-auto mb-4" />
                        <p className="text-[#ADB5BD] font-bold">승인된 장소가 없어요.</p>
                        <p className="text-[#B0B8C1] font-bold text-[13px] mt-1.5">장소를 등록하고 관리자 승인을 받으면 여기서 직접 관리할 수 있어요.</p>
                      </div>
                    )}
                  </div>
                </motion.div>
              ) : activeTab === "myShirts" ? (
                <motion.div key="myShirts" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-5">
                  {myShirts.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {myShirts.map((s) => (
                        <button
                          key={s.id}
                          onClick={() => setSelectedShirtId(s.id)}
                          className={`shrink-0 px-4 py-2.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-all ${(selectedShirtId || myShirts[0].id) === s.id ? "bg-[#191F28] text-white" : "bg-[#F2F4F6] text-[#6B7684] hover:bg-[#E5E8EB]"}`}
                        >
                          {s.businessName}
                        </button>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const current = myShirts.find((s) => s.id === selectedShirtId) || myShirts[0];
                    return current && <MyShirtsManagerTab key={current.id} shirt={current} />;
                  })()}
                </motion.div>
              ) : activeTab === "myGoods" ? (
                <motion.div key="myGoods" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-5">
                  {myGoodsList.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {myGoodsList.map((g) => (
                        <button
                          key={g.id}
                          onClick={() => setSelectedGoodsId(g.id)}
                          className={`shrink-0 px-4 py-2.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-all ${(selectedGoodsId || myGoodsList[0].id) === g.id ? "bg-[#191F28] text-white" : "bg-[#F2F4F6] text-[#6B7684] hover:bg-[#E5E8EB]"}`}
                        >
                          {g.businessName}
                        </button>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const current = myGoodsList.find((g) => g.id === selectedGoodsId) || myGoodsList[0];
                    return current && <MyGoodsManagerTab key={current.id} goods={current} />;
                  })()}
                </motion.div>
              ) : activeTab === "myVehicles" ? (
                <motion.div key="myVehicles" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-5">
                  {myVehicles.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {myVehicles.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => setSelectedVehicleId(v.id)}
                          className={`shrink-0 px-4 py-2.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-all ${(selectedVehicleId || myVehicles[0].id) === v.id ? "bg-[#191F28] text-white" : "bg-[#F2F4F6] text-[#6B7684] hover:bg-[#E5E8EB]"}`}
                        >
                          {v.businessName}
                        </button>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const current = myVehicles.find((v) => v.id === selectedVehicleId) || myVehicles[0];
                    return current && <MyVehicleFleetManagerTab key={current.id} vehicle={current} />;
                  })()}
                </motion.div>
              ) : (
                <motion.div key="myTeams" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-5">
                  {myTeams.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {myTeams.map((t) => (
                        <button
                          key={t.id}
                          onClick={() => setSelectedTeamId(t.id)}
                          className={`shrink-0 px-4 py-2.5 rounded-xl text-[13px] font-bold whitespace-nowrap transition-all ${(selectedTeamId || myTeams[0].id) === t.id ? "bg-[#191F28] text-white" : "bg-[#F2F4F6] text-[#6B7684] hover:bg-[#E5E8EB]"}`}
                        >
                          {t.teamName}
                        </button>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const current = myTeams.find((t) => t.id === selectedTeamId) || myTeams[0];
                    return current && <MyTeamManagerTab key={current.id} team={current} />;
                  })()}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-8 mt-5 md:mt-12 pb-12 md:pb-20">
          <section className="p-6 md:p-10 bg-[#3182F6]/5 rounded-[24px] md:rounded-[40px] border border-blue-100 flex flex-col justify-between">
            <div>
              <div className="w-11 h-11 md:w-14 md:h-14 bg-white rounded-xl md:rounded-2xl flex items-center justify-center mb-4 md:mb-8 shadow-sm"><Wallet className="w-5 h-5 md:w-7 md:h-7 text-blue-600" /></div>
              <h4 className="text-[17px] md:text-[22px] font-black text-[#191F28] mb-2 md:mb-3">투명한 거래 시스템</h4>
              <p className="text-[#6B7684] font-semibold text-[13px] md:text-[16px] leading-relaxed break-keep">StayOn은 중간 마진 없이 교회 간 직거래를 지원하며, 소정의 운영 수수료 외에 추가 비용을 요구하지 않습니다.</p>
            </div>
            <button className="mt-5 md:mt-8 text-blue-600 font-black flex items-center gap-2 hover:translate-x-1 transition-transform text-[13px] md:text-base">정책 확인하기 <ArrowRight className="w-4 h-4 md:w-5 md:h-5" /></button>
          </section>

          <section className="p-6 md:p-10 bg-[#191F28] rounded-[24px] md:rounded-[40px] text-white flex flex-col justify-between gap-6 md:gap-10 shadow-2xl relative overflow-hidden">
            <div className="relative z-10">
              <MessageCircle className="w-9 h-9 md:w-12 md:h-12 text-blue-500 mb-4 md:mb-8" />
              <h4 className="text-[18px] md:text-[24px] font-black mb-2 md:mb-3 leading-tight">장소 등록이<br />막막하신가요?</h4>
              <p className="text-gray-400 font-bold text-[13px] md:text-[16px]">전문 매니저가 무료로 등록 과정을 도와드립니다.</p>
            </div>
            <button
              onClick={() => window.open("https://docs.google.com/forms/d/e/1FAIpQLSemG4_fbEYEct7zo9tZ2EN-cY-Jg5pP63ODqDkRNEhq0l47yQ/viewform?usp=publish-editor", "_blank")}
              className="relative z-10 w-full py-4 md:py-5 bg-blue-600 text-white rounded-[18px] md:rounded-[24px] font-black shadow-lg hover:bg-blue-700 transition-all text-[14px] md:text-[16px]">1:1 매니저 연결하기</button>
            <div className="absolute right-[-30px] top-[-30px] opacity-10 bg-white/10 w-64 h-64 rounded-full" />
          </section>
        </div>
      </main>

      <AnimatePresence>
        {isModalOpen && selectedBooking && (
          <BookingDetailModal
            key="booking-detail-modal"
            selectedBooking={selectedBooking}
            onClose={() => setIsModalOpen(false)}
            onStatusChange={(id: string, status: string) => console.log(id, status)}
          />
        )}
      </AnimatePresence>

      <style>{`.scrollbar-hide::-webkit-scrollbar { display: none; }`}</style>
    </div>
  );
}
