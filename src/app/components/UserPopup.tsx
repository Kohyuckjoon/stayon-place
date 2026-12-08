import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, Check, X } from "lucide-react";
import { collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../lib/firebase";
import { useAuth } from "../lib/AuthContext";

// 관리자가 회원 한 명에게만 보내는 팝업 (/admin/users 에서 "팝업 보내기").
// 저장 위치: users/{uid}/popups/{id} - DB 규칙상 본인과 관리자만 읽고 쓸 수 있다.
// status: pending(아직 안 봄/안 닫음) → answered(연락처 남김) 또는 dismissed(닫음).
// pending인 팝업만 띄우고, 답하거나 닫으면 다시 뜨지 않는다.

interface PopupDoc {
  id: string;
  title: string;
  message: string;
  askPhone: boolean;
  createdAt?: { toMillis?: () => number };
  seenAt?: unknown;
}

const formatPhone = (v: string) => {
  const d = v.replace(/\D/g, "").slice(0, 11);
  if (d.length < 4) return d;
  if (d.length < 8) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}`;
};

export function UserPopup() {
  const { user } = useAuth();
  const [popup, setPopup] = useState<PopupDoc | null>(null);
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!user) { setPopup(null); return; }
    const q = query(collection(db, "users", user.uid, "popups"), where("status", "==", "pending"));
    const unsub = onSnapshot(q, (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<PopupDoc, "id">) }))
        .sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
      setPopup(list[0] ?? null);
    }, () => setPopup(null));
    return () => unsub();
  }, [user]);

  // 처음 화면에 뜬 시간 기록 (관리자 화면에서 "봤음" 표시용)
  useEffect(() => {
    if (!user || !popup || popup.seenAt) return;
    updateDoc(doc(db, "users", user.uid, "popups", popup.id), { seenAt: serverTimestamp() }).catch(() => {});
  }, [user, popup]);

  // 연락처를 남긴 직후: 완료 안내
  if (done) {
    return (
      <div className="fixed inset-0 z-[1100] flex items-end sm:items-center justify-center sm:p-4">
        <div className="absolute inset-0 bg-black/50" onClick={() => setDone(false)} />
        <div className="relative w-full max-w-md bg-white rounded-t-[28px] sm:rounded-[28px] px-5 pt-6 pb-6 sm:p-7 shadow-2xl text-center">
          <div className="w-12 h-12 rounded-full bg-[#e8f3ff] flex items-center justify-center mx-auto mb-4">
            <Check className="w-6 h-6 text-[#3182f6]" strokeWidth={3} />
          </div>
          <h2 className="text-[20px] font-bold text-[#191f28]">연락처가 전달됐어요</h2>
          <p className="mt-2 text-[15px] text-[#4e5968] leading-relaxed break-keep">스테이온 매니저가 곧 연락드릴게요.</p>
          <button
            type="button"
            onClick={() => setDone(false)}
            className="mt-6 w-full h-14 bg-[#3182f6] hover:bg-[#1b64da] text-white text-[16px] rounded-2xl font-bold transition-colors"
          >
            확인
          </button>
        </div>
      </div>
    );
  }

  if (!user || !popup) return null;

  const ref = doc(db, "users", user.uid, "popups", popup.id);
  const phoneOk = phone.replace(/\D/g, "").length >= 9;

  const handleClose = async () => {
    if (sending) return;
    try {
      await updateDoc(ref, { status: "dismissed", closedAt: serverTimestamp() });
    } catch {
      setPopup(null);
    }
  };

  const handleSubmit = async () => {
    if (sending || !phoneOk) return;
    setSending(true);
    setError("");
    try {
      await updateDoc(ref, { status: "answered", phone, answeredAt: serverTimestamp() });
      // 관리자에게 알림 메일 (실패해도 연락처는 이미 DB에 저장됨)
      const notify = httpsCallable(functions, "triggerAdminNotification");
      notify({
        type: "POPUP_REPLY",
        payload: {
          userName: user.displayName || "",
          userEmail: user.email || "",
          phone,
          popupTitle: popup.title,
        },
      }).catch(() => {});
      setPhone("");
      setDone(true);
    } catch {
      setError("저장하지 못했어요. 잠시 후 다시 시도해주세요.");
    } finally {
      setSending(false);
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[1100] flex items-end sm:items-center justify-center sm:p-4">
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="absolute inset-0 bg-black/50"
        />
        <motion.div
          initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }}
          transition={{ type: "spring", damping: 26, stiffness: 260 }}
          className="relative w-full max-w-md bg-white rounded-t-[28px] sm:rounded-[28px] px-5 pt-5 pb-6 sm:p-7 shadow-2xl"
        >
          <button
            type="button"
            onClick={handleClose}
            aria-label="닫기"
            className="absolute top-4 right-4 sm:top-5 sm:right-5 w-9 h-9 rounded-full flex items-center justify-center text-[#8b95a1] hover:bg-[#f2f4f6]"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="w-11 h-11 rounded-2xl bg-[#e8f3ff] flex items-center justify-center mb-4">
            <Bell className="w-5 h-5 text-[#3182f6]" />
          </div>
          <p className="text-[13px] font-bold text-[#3182f6] mb-1">스테이온에서 보낸 안내</p>
          <h2 className="pr-8 text-[22px] font-bold text-[#191f28] tracking-tight leading-snug break-keep">{popup.title}</h2>
          <p className="mt-2 text-[15px] text-[#4e5968] leading-relaxed break-keep whitespace-pre-line">{popup.message}</p>

          {popup.askPhone ? (
            <>
              <label className="block mt-6 mb-1.5 text-[14px] font-bold text-[#333d4b]">연락처</label>
              <input
                type="tel"
                inputMode="numeric"
                placeholder="010-0000-0000"
                value={phone}
                onChange={(e) => setPhone(formatPhone(e.target.value))}
                className="w-full h-[52px] px-4 bg-[#f2f4f6] rounded-xl text-[16px] font-semibold text-[#191f28] placeholder:text-[#b0b8c1] placeholder:font-medium outline-none focus:bg-white focus:ring-2 focus:ring-[#3182f6]"
              />
              {error && <p className="mt-2 text-[13px] font-medium text-[#f04452]">{error}</p>}
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!phoneOk || sending}
                className="mt-5 w-full h-14 flex items-center justify-center gap-2 bg-[#3182f6] hover:bg-[#1b64da] text-white text-[16px] rounded-2xl font-bold transition-colors disabled:bg-[#e5e8eb] disabled:text-[#8b95a1] disabled:cursor-not-allowed"
              >
                {sending ? (
                  <>
                    <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                    보내는 중이에요. 잠시만 기다려주세요
                  </>
                ) : "연락처 남기기"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleClose}
              className="mt-6 w-full h-14 bg-[#3182f6] hover:bg-[#1b64da] text-white text-[16px] rounded-2xl font-bold transition-colors"
            >
              확인했어요
            </button>
          )}
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
