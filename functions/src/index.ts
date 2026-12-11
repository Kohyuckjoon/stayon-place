/* eslint-disable @typescript-eslint/no-explicit-any */
import {setGlobalOptions} from "firebase-functions/v2";
import {onCall, CallableRequest} from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import {sendMailNotification, sendAdminEmail} from "./utils/adminNotify";
import {isOwnerOrManager} from "./utils/ownership";
import {defineSecret} from "firebase-functions/params";

const gmailUser = defineSecret("GMAIL_USER");
const gmailPass = defineSecret("GMAIL_PASS");

if (!admin.apps.length) {
  admin.initializeApp();
}

setGlobalOptions({
  region: "asia-northeast3",
  maxInstances: 10,
});

export const triggerAdminNotification = onCall({
  region: "asia-northeast3",
  cors: true,
  secrets: [gmailUser, gmailPass],
}, async (request: CallableRequest<any>) => {
  process.env.GMAIL_USER = gmailUser.value();
  process.env.GMAIL_PASS = gmailPass.value();
  const {type, payload} = request.data;
  // 장소 등록 페이지 "전화 요청 번호 남기기"(장소명 없는 RESERVE)는 메일과 별도로
  // DB에도 남긴다 - 메일이 깨지거나 안 와도 관리자 "전체 예약 현황"에서 볼 수 있게.
  // phoneRequests는 DB 규칙상 관리자만 읽을 수 있다. 저장 실패해도 메일은 보낸다.
  if (type === "RESERVE" && payload && !payload.venueName) {
    try {
      const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
      await admin.firestore().collection("phoneRequests").add({
        name: str(payload.userName, 50),
        phone: str(payload.userPhone || payload.phone, 30),
        time: str(payload.dateTime, 100),
        status: "new",
        uid: request.auth?.uid || "",
        email: request.auth?.token.email || "",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (error) {
      console.error("전화 요청 저장 에러:", error);
    }
  }
  try {
    await sendMailNotification(type, payload);
    return {success: true};
  } catch (error) {
    console.error("알림 전송 에러:", error);
    return {success: false, error: "알림 전송 실패"};
  }
});

const CONTACT_EVENT_FIELDS: Record<string, string> = {
  reveal: "contactRevealCount",
  copy: "contactCopyCount",
  call: "contactCallCount",
};

export const logTeamContactEvent = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const {teamId, type, ref} = request.data ?? {};
  const field = typeof type === "string" ?
    CONTACT_EVENT_FIELDS[type] : undefined;
  if (!teamId || typeof teamId !== "string" || !field) {
    return {success: false, error: "잘못된 요청"};
  }
  try {
    await admin.firestore().collection("ministryTeams").doc(teamId).update({
      [field]: admin.firestore.FieldValue.increment(1),
      lastContactAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    // ?ref= 링크를 타고 들어온 방문자가 같은 세션에서 연락처를 열람/복사/통화한
    // 경우에만 ref가 같이 전달된다 (프론트의 sessionStorage 기반). 유입 추적용
    // 집계라 teamId 기록과 별개로 실패해도 전체 요청은 성공 처리한다.
    if (ref && typeof ref === "string" && ref.trim() !== "") {
      await admin.firestore().collection("referralStats").doc(ref.trim()).set({
        ref: ref.trim(),
        contactCount: admin.firestore.FieldValue.increment(1),
        lastContactAt: admin.firestore.FieldValue.serverTimestamp(),
      }, {merge: true});
    }
    return {success: true};
  } catch (error) {
    console.error("문의 이벤트 기록 에러:", error);
    return {success: false, error: "기록 실패"};
  }
});

// 릴스/SNS 홍보 링크(예: /teams?ref=jueun)로 들어온 유입을 집계한다. 방문당 한 번만
// 호출되도록 프론트(TeamList.tsx)에서 세션당 중복 방지 처리를 한다.
export const logReferralVisit = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const {ref} = request.data ?? {};
  if (!ref || typeof ref !== "string" || ref.trim() === "") {
    return {success: false, error: "잘못된 요청"};
  }
  try {
    await admin.firestore().collection("referralStats").doc(ref.trim()).set({
      ref: ref.trim(),
      visitCount: admin.firestore.FieldValue.increment(1),
      lastVisitAt: admin.firestore.FieldValue.serverTimestamp(),
    }, {merge: true});
    return {success: true};
  } catch (error) {
    console.error("유입 기록 에러:", error);
    return {success: false, error: "기록 실패"};
  }
});

// 추천 링크로 들어온 신규 가입 집계는 analytics.ts의 onUserRegistered 트리거가 담당한다
// (users/{uid} 문서가 생성되는 순간 referredBy 필드를 읽어서 처리 - 별도 callable 불필요).

// 굿즈/단체티 상세페이지 조회수 및 "온라인몰 바로가기" 클릭수 기록 - logTeamContactEvent와
// 동일한 이유(익명 방문자가 호출하는 단순 카운터라 소유권 검사가 필요 없음)로 컬렉션·필드를
// 화이트리스트로 제한해 한 함수를 goodsStore/groupShirts 둘이 같이 쓴다.
// 수련회 장소(venues)도 상세페이지 조회수만 같은 함수로 기록한다(관리자 화면에서만 표시).
const STORE_EVENT_COLLECTIONS: Record<string, string> = {
  goods: "goodsStore",
  shirts: "groupShirts",
  venue: "venues",
};
const STORE_EVENT_FIELDS: Record<string, string> = {
  view: "viewCount",
  onlineStoreClick: "onlineStoreClickCount",
};

export const logStoreEvent = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const {store, id, type} = request.data ?? {};
  const collectionName = typeof store === "string" ?
    STORE_EVENT_COLLECTIONS[store] : undefined;
  const field = typeof type === "string" ? STORE_EVENT_FIELDS[type] : undefined;
  if (!id || typeof id !== "string" || !collectionName || !field) {
    return {success: false, error: "잘못된 요청"};
  }
  if (store === "venue" && type !== "view") {
    return {success: false, error: "잘못된 요청"};
  }
  try {
    await admin.firestore().collection(collectionName).doc(id).update({
      [field]: admin.firestore.FieldValue.increment(1),
    });
    return {success: true};
  } catch (error) {
    console.error("스토어 이벤트 기록 에러:", error);
    return {success: false, error: "기록 실패"};
  }
});

export {
  registerPaymentAndSchedule,
  scheduledBalancePayment,
} from "./paymentHandler";

export {
  submitVenueBlockRequest,
  decideVenueBlockRequest,
  expireStaleVenueBlockRequests,
} from "./venueBlockRequest";

export {
  venueAdminStatus,
  setVenueAdminPassword,
  verifyVenueAdminPassword,
  getVenueAdminData,
  resetVenueAdminPassword,
} from "./venueAdmin";

export {syncBookingCalendar} from "./bookingCalendar";

export {fetchBlogPreview} from "./blogPreview";

export {sendVenueApplicantStatusEmail} from "./venueStatusEmail";

// 관리자 대시보드("대시보드" 탭) 집계 전용 - functions/src/analytics.ts
export {
  logSiteVisit,
  logKakaoClick,
  onUserRegistered,
  onBookingRegistered,
  onVenueRegistered,
  onMissionVenueRegistered,
  onTeamRegistered,
  onBandRoomRegistered,
  onChurchRegistered,
  onGoodsStoreRegistered,
  onGroupShirtsRegistered,
  onVehicleRentalRegistered,
  onSoundConstructionRegistered,
} from "./analytics";

export {dynamicSitemap} from "./dynamicSitemap";

export {rssFeed} from "./rssFeed";
export {reviewsPreview} from "./reviewsPreview";
export {venuePreview} from "./venuePreview";
export {venuesPreview} from "./venuesPreview";
export {missionVenueDetailPreview} from "./missionVenueDetailPreview";
export {venueRegisterPreview} from "./venueRegisterPreview";
export {teamsPreview} from "./teamsPreview";
export {teamRegisterPreview} from "./teamRegisterPreview";
export {teamDetailPreview} from "./teamDetailPreview";
export {bandRoomPreview} from "./bandRoomPreview";
export {bandRoomRegisterPreview} from "./bandRoomRegisterPreview";
export {programsPreview} from "./programsPreview";
export {checklistPreview} from "./checklistPreview";
export {goodsRegisterPreview} from "./goodsRegisterPreview";
export {goodsDetailPreview} from "./goodsDetailPreview";
export {goodsPreview} from "./goodsPreview";
export {shirtsRegisterPreview} from "./shirtsRegisterPreview";
export {shirtsDetailPreview} from "./shirtsDetailPreview";
export {shirtsPreview} from "./shirtsPreview";
export {vehicleRegisterPreview} from "./vehicleRegisterPreview";
export {staticPagesPreview} from "./staticPagesPreview";

export {
  adminSetUserDisabled,
  adminDeleteUserAccount,
  adminListUsers,
} from "./adminUsers";

export {
  verifyBandRoomPayment,
  expireStaleBandRoomBookings,
} from "./bandRoomPaymentHandler";

// 단체티 업체(마이페이지 "티셔츠 관리자" 탭)가 본인 상품을 직접 등록/수정/삭제할 수 있게
// 하는 서버측 처리. Firestore 규칙이 이 저장소 밖에서 관리되고 있어(firestore.rules 파일
// 없음) 클라이언트에서 바로 updateDoc을 허용해도 되는지 확인할 수 없으므로, 소유권
// (applicantUid) 검사를 서버에서 직접 하고 Admin SDK로 대신 써준다 - 규칙 설정과 무관하게
// 항상 동작한다.
const MAX_MY_SHIRT_PRODUCTS = 30;

// 티셔츠/굿즈 업체 상품이 바뀔 때마다 관리자에게 메일로 알린다 (등록/수정/삭제/순서 변경).
// 메일 발송이 실패해도 상품 저장 결과에는 영향을 주지 않는다.
const escapeMailText = (v: unknown) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");
const formatWon = (v: unknown) =>
  `${(Number(v) || 0).toLocaleString("ko-KR")}원`;

const MAIL_LABEL_TD =
  "padding:8px 0;color:#6b7684;width:90px;vertical-align:top;";
const MAIL_VALUE_TD = "padding:8px 0;color:#191f28;font-weight:600;";
const MAIL_OLD = "color:#8b95a1;text-decoration:line-through;";
const MAIL_IMG =
  "width:120px;height:120px;object-fit:cover;border-radius:12px;";
const MAIL_CARD = "max-width:560px;margin:0 auto;background:#fff;" +
  "border-radius:16px;padding:24px;";
const MAIL_TAG = "margin:0 0 4px;font-size:13px;color:#3182f6;" +
  "font-weight:700;";
const MAIL_TITLE = "margin:0 0 16px;font-size:20px;color:#191f28;";

const mailRow = (label: string, value: string) =>
  `<tr><td style="${MAIL_LABEL_TD}">${label}</td>` +
  `<td style="${MAIL_VALUE_TD}">${value}</td></tr>`;
const mailPhoto = (url: unknown) => url ?
  `<img src="${escapeMailText(url)}" style="${MAIL_IMG}" />` : "-";
const mailDiff = (
  label: string, b: unknown, a: unknown, fmt = escapeMailText
) => {
  const bs = fmt(b);
  const as = fmt(a);
  if (bs === as) return mailRow(label, as || "-");
  return mailRow(label,
    `<span style="${MAIL_OLD}">${bs || "-"}</span>` +
    ` → <span style="color:#3182f6;">${as || "-"}</span>`);
};

const notifyStoreProductChange = async (
  store: "티셔츠" | "굿즈",
  storeData: any,
  callerEmail: string | undefined,
  p: {
    action: "add" | "update" | "delete" | "reorder";
    before?: any;
    after?: any;
    order?: any[];
  }
) => {
  try {
    process.env.GMAIL_USER = gmailUser.value();
    process.env.GMAIL_PASS = gmailPass.value();
    const businessName = String(storeData?.businessName || "");
    const actionLabel = {
      add: "새 상품 등록", update: "상품 수정",
      delete: "상품 삭제", reorder: "상품 순서 변경",
    }[p.action];
    const productName = p.after?.name || p.before?.name || "";

    let detail = "";
    if (p.action === "add" || p.action === "delete") {
      const item = p.action === "add" ? p.after : p.before;
      detail = mailRow("상품명", escapeMailText(item?.name)) +
        mailRow("가격", formatWon(item?.price)) +
        mailRow("설명", escapeMailText(item?.description) || "-") +
        (store === "굿즈" ?
          mailRow("상품 링크", escapeMailText(item?.url) || "-") : "") +
        mailRow("사진", mailPhoto(item?.photo));
    } else if (p.action === "update") {
      const samePhoto = p.before?.photo === p.after?.photo;
      detail = mailDiff("상품명", p.before?.name, p.after?.name) +
        mailDiff("가격", p.before?.price, p.after?.price, formatWon) +
        mailDiff("설명", p.before?.description, p.after?.description) +
        (store === "굿즈" ?
          mailDiff("상품 링크", p.before?.url, p.after?.url) : "") +
        mailRow("사진", samePhoto ? "변경 없음" :
          `${mailPhoto(p.before?.photo)} → ${mailPhoto(p.after?.photo)}`);
    } else {
      detail = mailRow("새 순서", (p.order || [])
        .map((x, i) => `${i + 1}. ${escapeMailText(x?.name)}`)
        .join("<br/>"));
    }

    const timeStr = new Date()
      .toLocaleString("ko-KR", {timeZone: "Asia/Seoul"});
    const subject = `[${store}] ${businessName} · ${actionLabel}` +
      (productName && p.action !== "reorder" ? ` - ${productName}` : "");
    const html = `
      <div style="background:#f2f4f6;padding:24px 12px;font-family:sans-serif;">
        <div style="${MAIL_CARD}">
          <p style="${MAIL_TAG}">${store} · ${actionLabel}</p>
          <h2 style="${MAIL_TITLE}">${escapeMailText(businessName)}</h2>
          <table style="width:100%;border-collapse:collapse;font-size:15px;">
            ${detail}
            ${mailRow("바꾼 사람", escapeMailText(callerEmail) || "-")}
            ${mailRow("시간", timeStr)}
          </table>
        </div>
      </div>`;
    await sendAdminEmail(subject, html);
  } catch (err) {
    console.error("상품 변경 알림 메일 오류:", err);
  }
};

export const manageMyShirtProduct = onCall({
  region: "asia-northeast3",
  cors: true,
  secrets: [gmailUser, gmailPass],
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) {
    return {success: false, error: "로그인이 필요합니다."};
  }

  const {shirtId, action, product, productId, orderedIds} = request.data ?? {};
  if (typeof shirtId !== "string" || !shirtId) {
    return {success: false, error: "잘못된 요청입니다."};
  }

  const shirtRef = admin.firestore().collection("groupShirts").doc(shirtId);

  try {
    const snap = await shirtRef.get();
    if (!snap.exists) {
      return {success: false, error: "업체 정보를 찾을 수 없습니다."};
    }
    const data = snap.data() || {};
    if (!isOwnerOrManager(data, uid, callerEmail)) {
      return {success: false, error: "본인 업체만 관리할 수 있습니다."};
    }
    if (data.status !== "approved") {
      return {success: false, error: "승인된 업체만 상품을 관리할 수 있습니다."};
    }

    const products: any[] = Array.isArray(data.products) ? data.products : [];

    if (action === "add") {
      if (products.length >= MAX_MY_SHIRT_PRODUCTS) {
        return {
          success: false,
          error: `상품은 최대 ${MAX_MY_SHIRT_PRODUCTS}개까지 등록할 수 있습니다.`,
        };
      }
      const newProduct = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: String(product?.name || "").slice(0, 60),
        price: Number(product?.price) || 0,
        description: String(product?.description || "").slice(0, 300),
        photo: String(product?.photo || ""),
      };
      await shirtRef.update({products: [...products, newProduct]});
      await notifyStoreProductChange("티셔츠", data, callerEmail, {
        action: "add", after: newProduct,
      });
      return {success: true, product: newProduct};
    }

    if (action === "update") {
      if (typeof productId !== "string" || !productId) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = products.map((p) => (p.id === productId ? {
        ...p,
        name: String(product?.name ?? p.name ?? "").slice(0, 60),
        price: Number(product?.price ?? p.price) || 0,
        description: String(product?.description ?? p.description ?? "")
          .slice(0, 300),
        photo: String(product?.photo ?? p.photo ?? ""),
      } : p));
      await shirtRef.update({products: next});
      await notifyStoreProductChange("티셔츠", data, callerEmail, {
        action: "update",
        before: products.find((p) => p.id === productId),
        after: next.find((p) => p.id === productId),
      });
      return {success: true};
    }

    if (action === "delete") {
      if (typeof productId !== "string" || !productId) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = products.filter((p) => p.id !== productId);
      await shirtRef.update({products: next});
      await notifyStoreProductChange("티셔츠", data, callerEmail, {
        action: "delete",
        before: products.find((p) => p.id === productId),
      });
      return {success: true};
    }

    if (action === "reorder") {
      if (!Array.isArray(orderedIds) || orderedIds.length !== products.length) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const byId = new Map(products.map((p) => [p.id, p]));
      const next = orderedIds.map(
        (id: unknown) => (typeof id === "string" ? byId.get(id) : undefined)
      );
      const hasMissing = next.some((p) => !p);
      const hasDuplicate = new Set(orderedIds).size !== products.length;
      if (hasMissing || hasDuplicate) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      await shirtRef.update({products: next});
      await notifyStoreProductChange("티셔츠", data, callerEmail, {
        action: "reorder", order: next,
      });
      return {success: true};
    }

    return {success: false, error: "알 수 없는 요청입니다."};
  } catch (error) {
    console.error("상품 관리 처리 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 굿즈 업체(마이페이지 "굿즈 관리자" 탭)용 - manageMyShirtProduct와 동일한 이유로
// 서버에서 소유권을 검사하고 대신 써준다. 굿즈/단체티/차량 렌트 3개 카테고리는 이 세션
// 내내 "완전히 분리 관리"로 만들어왔던 관례를 그대로 따라 컬렉션별로 함수를 따로 둔다.
const MAX_MY_GOODS_PRODUCTS = 30;

/**
 * 굿즈 상품 상세 링크 정리: 앞뒤 공백 제거, http(s)가 없으면 https:// 붙임,
 * http/https 주소가 아니면 빈 값. (사용자 화면에서 새 창으로 열리는 주소)
 * @param {unknown} raw 클라이언트가 보낸 원본 값
 * @return {string} 정리된 주소 또는 ""
 */
function sanitizeProductUrl(raw: unknown): string {
  const t = String(raw ?? "").trim().slice(0, 500);
  if (!t) return "";
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}

export const manageMyGoodsProduct = onCall({
  region: "asia-northeast3",
  cors: true,
  secrets: [gmailUser, gmailPass],
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) {
    return {success: false, error: "로그인이 필요합니다."};
  }

  const {goodsId, action, product, productId, orderedIds} = request.data ?? {};
  if (typeof goodsId !== "string" || !goodsId) {
    return {success: false, error: "잘못된 요청입니다."};
  }

  const goodsRef = admin.firestore().collection("goodsStore").doc(goodsId);

  try {
    const snap = await goodsRef.get();
    if (!snap.exists) {
      return {success: false, error: "업체 정보를 찾을 수 없습니다."};
    }
    const data = snap.data() || {};
    if (!isOwnerOrManager(data, uid, callerEmail)) {
      return {success: false, error: "본인 업체만 관리할 수 있습니다."};
    }
    if (data.status !== "approved") {
      return {success: false, error: "승인된 업체만 상품을 관리할 수 있습니다."};
    }

    const products: any[] = Array.isArray(data.products) ? data.products : [];

    if (action === "add") {
      if (products.length >= MAX_MY_GOODS_PRODUCTS) {
        return {
          success: false,
          error: `상품은 최대 ${MAX_MY_GOODS_PRODUCTS}개까지 등록할 수 있습니다.`,
        };
      }
      const newProduct = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: String(product?.name || "").slice(0, 60),
        price: Number(product?.price) || 0,
        description: String(product?.description || "").slice(0, 300),
        photo: String(product?.photo || ""),
        url: sanitizeProductUrl(product?.url),
      };
      await goodsRef.update({products: [...products, newProduct]});
      await notifyStoreProductChange("굿즈", data, callerEmail, {
        action: "add", after: newProduct,
      });
      return {success: true, product: newProduct};
    }

    if (action === "update") {
      if (typeof productId !== "string" || !productId) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = products.map((p) => (p.id === productId ? {
        ...p,
        name: String(product?.name ?? p.name ?? "").slice(0, 60),
        price: Number(product?.price ?? p.price) || 0,
        description: String(product?.description ?? p.description ?? "")
          .slice(0, 300),
        photo: String(product?.photo ?? p.photo ?? ""),
        url: product?.url !== undefined ?
          sanitizeProductUrl(product.url) : String(p.url ?? ""),
      } : p));
      await goodsRef.update({products: next});
      await notifyStoreProductChange("굿즈", data, callerEmail, {
        action: "update",
        before: products.find((p) => p.id === productId),
        after: next.find((p) => p.id === productId),
      });
      return {success: true};
    }

    if (action === "delete") {
      if (typeof productId !== "string" || !productId) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = products.filter((p) => p.id !== productId);
      await goodsRef.update({products: next});
      await notifyStoreProductChange("굿즈", data, callerEmail, {
        action: "delete",
        before: products.find((p) => p.id === productId),
      });
      return {success: true};
    }

    if (action === "reorder") {
      if (!Array.isArray(orderedIds) || orderedIds.length !== products.length) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const byId = new Map(products.map((p) => [p.id, p]));
      const next = orderedIds.map(
        (id: unknown) => (typeof id === "string" ? byId.get(id) : undefined)
      );
      const hasMissing = next.some((p) => !p);
      const hasDuplicate = new Set(orderedIds).size !== products.length;
      if (hasMissing || hasDuplicate) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      await goodsRef.update({products: next});
      await notifyStoreProductChange("굿즈", data, callerEmail, {
        action: "reorder", order: next,
      });
      return {success: true};
    }

    return {success: false, error: "알 수 없는 요청입니다."};
  } catch (error) {
    console.error("상품 관리 처리 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 차량 렌트 업체(마이페이지 "차량 관리자" 탭)용 - manageMyShirtProduct/manageMyGoodsProduct와
// 동일한 이유로 서버에서 소유권을 검사하고 대신 써준다. 차량은 상품이 아니라 vehicleFleet
// 배열(차종·댓수·기사 포함 여부 등)을 관리하므로 productId 대신 배열 인덱스로 항목을 찾는다.
const MAX_MY_VEHICLE_FLEET_ROWS = 10;
const LARGE_BUS_TYPES_SERVER = [
  "카운티미니버스(25인승)", "중형버스(35인승 내외)", "45인승 대형 버스",
];
const VALID_DRIVER_INCLUDED_OPTIONS = ["included", "separate", "optional"];
const VALID_DRIVER_CHRISTIAN_OPTIONS = ["yes", "no", "unknown"];
const VALID_INSURANCE_OPTIONS = ["covered", "separate_needed"];

/**
 * 클라이언트가 보낸 기사 포함 여부 배열을 유효한 값만 남기고,
 * "포함"과 "별도"가 동시에 있으면 "별도"를 제거해 서로 배타적으로 맞춘다.
 * @param {any} raw 클라이언트가 보낸 원본 값
 * @return {string[]} 정제된 기사 포함 여부 배열
 */
function sanitizeDriverIncluded(raw: any): string[] {
  if (!Array.isArray(raw)) return [];
  let opts = Array.from(
    new Set(raw.filter((v) => VALID_DRIVER_INCLUDED_OPTIONS.includes(v)))
  );
  if (opts.includes("included") && opts.includes("separate")) {
    opts = opts.filter((v) => v !== "separate");
  }
  return opts;
}

/**
 * 보유 차량 한 항목을 서버에서 검증·정제한다. 25인승 이상 버스는
 * 법규상 기사 동행이 필수라 driverIncluded를 무조건 ["included"]로 고정한다.
 * @param {any} input 클라이언트가 보낸 항목 데이터
 * @param {any} existing 수정 시 기존에 저장돼 있던 항목 (없으면 신규 등록)
 * @return {object} 정제된 보유 차량 항목
 */
function sanitizeFleetEntry(input: any, existing?: any) {
  const type = String(input?.type ?? existing?.type ?? "").slice(0, 60);
  const isLargeBus = LARGE_BUS_TYPES_SERVER.includes(type);
  const cargoSpace = typeof input?.cargoSpace === "boolean" ?
    input.cargoSpace :
    !!existing?.cargoSpace;
  const driverChristianRaw =
    input?.driverChristian ?? existing?.driverChristian;
  const insuranceRaw = input?.insurance ?? existing?.insurance;
  const isValidChristian =
    VALID_DRIVER_CHRISTIAN_OPTIONS.includes(driverChristianRaw);
  const isValidInsurance = VALID_INSURANCE_OPTIONS.includes(insuranceRaw);
  const cargoCapacityRaw =
    input?.cargoCapacity ?? existing?.cargoCapacity ?? "";
  return {
    type,
    count: Math.max(1, Number(input?.count ?? existing?.count) || 1),
    driverIncluded: isLargeBus ?
      ["included"] :
      sanitizeDriverIncluded(input?.driverIncluded ?? existing?.driverIncluded),
    lodging: typeof input?.lodging === "boolean" ?
      input.lodging :
      !!existing?.lodging,
    driverChristian: isValidChristian ?
      driverChristianRaw :
      existing?.driverChristian,
    cargoSpace,
    cargoCapacity: cargoSpace ? String(cargoCapacityRaw).slice(0, 60) : "",
    insurance: isValidInsurance ? insuranceRaw : existing?.insurance,
  };
}

export const manageMyVehicleFleet = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) {
    return {success: false, error: "로그인이 필요합니다."};
  }

  const {vehicleId, action, entry, index} = request.data ?? {};
  if (typeof vehicleId !== "string" || !vehicleId) {
    return {success: false, error: "잘못된 요청입니다."};
  }

  const vehicleRef = admin.firestore()
    .collection("vehicleRentals").doc(vehicleId);

  try {
    const snap = await vehicleRef.get();
    if (!snap.exists) {
      return {success: false, error: "업체 정보를 찾을 수 없습니다."};
    }
    const data = snap.data() || {};
    if (!isOwnerOrManager(data, uid, callerEmail)) {
      return {success: false, error: "본인 업체만 관리할 수 있습니다."};
    }
    if (data.status !== "approved") {
      return {
        success: false,
        error: "승인된 업체만 보유 차량을 관리할 수 있습니다.",
      };
    }

    const fleet: any[] = Array.isArray(data.vehicleFleet) ?
      data.vehicleFleet :
      [];

    if (action === "add") {
      if (fleet.length >= MAX_MY_VEHICLE_FLEET_ROWS) {
        return {
          success: false,
          error: `보유 차량은 최대 ${MAX_MY_VEHICLE_FLEET_ROWS}종까지 등록할 수 있습니다.`,
        };
      }
      if (!entry?.type || !String(entry.type).trim()) {
        return {success: false, error: "차종을 입력해주세요."};
      }
      const newEntry = sanitizeFleetEntry(entry);
      await vehicleRef.update({vehicleFleet: [...fleet, newEntry]});
      return {success: true, entry: newEntry};
    }

    if (action === "update") {
      if (typeof index !== "number" || index < 0 || index >= fleet.length) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = fleet.map(
        (row, i) => (i === index ? sanitizeFleetEntry(entry, row) : row)
      );
      await vehicleRef.update({vehicleFleet: next});
      return {success: true};
    }

    if (action === "delete") {
      if (typeof index !== "number" || index < 0 || index >= fleet.length) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = fleet.filter((_, i) => i !== index);
      await vehicleRef.update({vehicleFleet: next});
      return {success: true};
    }

    if (action === "reorder") {
      const orderedIndices = request.data?.orderedIndices;
      const isValidPermutation = Array.isArray(orderedIndices) &&
        orderedIndices.length === fleet.length &&
        new Set(orderedIndices).size === fleet.length &&
        orderedIndices.every(
          (i: unknown) => typeof i === "number" && i >= 0 && i < fleet.length
        );
      if (!isValidPermutation) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const next = orderedIndices.map((i: number) => fleet[i]);
      await vehicleRef.update({vehicleFleet: next});
      return {success: true};
    }

    return {success: false, error: "알 수 없는 요청입니다."};
  } catch (error) {
    console.error("보유 차량 관리 처리 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 장소(마이페이지 "장소 관리자" 탭)용 - manageMyShirtProduct와 동일한 이유로 서버에서
// 소유권을 검사하고 대신 써준다. 장소는 등록 당시 로그인이 필수가 아니었던 기존 데이터가
// 있어 applicantUid가 없는 문서도 있는데, 이런 문서는 /admin에서 managerEmails로
// 담당자를 지정해줘야만 마이페이지에서 관리할 수 있다(isOwnerOrManager 참고). 편집
// 범위도 "핵심 정보"(설명·가격·사진)로 좁혀, 시설/정책 같은 복잡한 필드는 여전히
// 관리자만 다루게 한다. 사진은 lib/venueImageCategories.ts와 동일한 8개 카테고리
// 구조를 그대로 따른다.
const VENUE_IMAGE_CATEGORY_MAX: Record<string, number> = {
  entrance: 3,
  mainHall: 4,
  worshipSetup: 20,
  kitchen: 12,
  lodging: 15,
  outdoor: 5,
  restroom: 5,
  etc: 5,
};
const VENUE_IMAGE_CATEGORY_KEYS = Object.keys(VENUE_IMAGE_CATEGORY_MAX);

export const manageMyVenueCore = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) {
    return {success: false, error: "로그인이 필요합니다."};
  }

  const {
    venueId, action, description, price, category, photoUrl, photoUrls,
  } = request.data ?? {};
  if (typeof venueId !== "string" || !venueId) {
    return {success: false, error: "잘못된 요청입니다."};
  }

  const venueRef = admin.firestore().collection("venues").doc(venueId);

  try {
    const snap = await venueRef.get();
    if (!snap.exists) {
      return {success: false, error: "장소 정보를 찾을 수 없습니다."};
    }
    const data = snap.data() || {};
    if (!isOwnerOrManager(data, uid, callerEmail)) {
      return {success: false, error: "본인 장소만 관리할 수 있습니다."};
    }
    if (data.status !== "approved") {
      return {
        success: false,
        error: "승인된 장소만 관리할 수 있습니다.",
      };
    }

    if (action === "updateInfo") {
      const update: Record<string, unknown> = {};
      if (typeof description === "string") {
        update.description = description.slice(0, 2000);
      }
      if (price !== undefined && price !== null) {
        update.price = Math.max(0, Number(price) || 0);
      }
      if (Object.keys(update).length === 0) {
        return {success: false, error: "수정할 내용이 없습니다."};
      }
      await venueRef.update(update);
      return {success: true};
    }

    if (action === "addPhoto" || action === "removePhoto") {
      if (!VENUE_IMAGE_CATEGORY_KEYS.includes(category)) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      const imagesByCategory: Record<string, string[]> = {
        ...(data.imagesByCategory || {}),
      };
      const current: string[] = Array.isArray(imagesByCategory[category]) ?
        imagesByCategory[category] :
        [];
      let next: string[];

      if (action === "addPhoto") {
        const incoming: string[] = Array.isArray(photoUrls) ?
          photoUrls :
          (photoUrl ? [photoUrl] : []);
        if (incoming.length === 0) {
          return {success: false, error: "추가할 사진이 없습니다."};
        }
        const maxForCategory = VENUE_IMAGE_CATEGORY_MAX[category];
        if (current.length + incoming.length > maxForCategory) {
          return {
            success: false,
            error: `이 카테고리는 최대 ${maxForCategory}장까지 등록할 수 있습니다.`,
          };
        }
        next = [...current, ...incoming];
      } else {
        if (typeof photoUrl !== "string" || !photoUrl) {
          return {success: false, error: "잘못된 요청입니다."};
        }
        next = current.filter((u) => u !== photoUrl);
      }

      imagesByCategory[category] = next;
      const images = VENUE_IMAGE_CATEGORY_KEYS.flatMap(
        (k) => imagesByCategory[k] || []
      );
      await venueRef.update({imagesByCategory, images});
      return {success: true};
    }

    if (action === "toggleBlockedDate") {
      const {dateStr, isCurrentlyBlocked} = request.data ?? {};
      if (typeof dateStr !== "string" || !dateStr) {
        return {success: false, error: "잘못된 요청입니다."};
      }
      await venueRef.update({
        blockedDates: isCurrentlyBlocked ?
          admin.firestore.FieldValue.arrayRemove(dateStr) :
          admin.firestore.FieldValue.arrayUnion(dateStr),
      });
      return {success: true};
    }

    return {success: false, error: "알 수 없는 요청입니다."};
  } catch (error) {
    console.error("장소 핵심 정보 관리 처리 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 외부 사역팀(마이페이지 "외부사역 관리자" 탭)용 - manageMyVenueCore와 같은 이유로
// 서버에서 소유권을 검사하고 대신 써준다. 팀은 굿즈/단체티/차량과 달리 "상품 목록" 같은
// 하위 리스트가 없는 단일 프로필이라, 장소(venue)의 "핵심 정보만 자가수정" 패턴을
// 그대로 따른다. 팀명/분야/규모/구성/장비/지역/소속 교회 정보처럼 승인 근거와 직결되는
// 구조적 필드는 여전히 관리자만 다루고, 시간이 지나며 바뀔 수 있는 정보(활동
// 이력·연락처·SNS 링크·포스터 이미지)만 자가수정을 허용한다.
const MAX_MY_TEAM_IMAGES = 3;

export const manageMyTeamCore = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) {
    return {success: false, error: "로그인이 필요합니다."};
  }

  const {
    teamId, action, experience, applicantContact, applicantEmail,
    youtubeUrl, instagramUrl, threadsUrl, naverBlogUrl, photoUrl, photoUrls,
  } = request.data ?? {};
  if (typeof teamId !== "string" || !teamId) {
    return {success: false, error: "잘못된 요청입니다."};
  }

  const teamRef = admin.firestore().collection("ministryTeams").doc(teamId);

  try {
    const snap = await teamRef.get();
    if (!snap.exists) {
      return {success: false, error: "사역팀 정보를 찾을 수 없습니다."};
    }
    const data = snap.data() || {};
    if (!isOwnerOrManager(data, uid, callerEmail)) {
      return {success: false, error: "본인 팀만 관리할 수 있습니다."};
    }
    if (data.status !== "approved") {
      return {success: false, error: "승인된 팀만 관리할 수 있습니다."};
    }

    if (action === "updateInfo") {
      const update: Record<string, unknown> = {};
      if (typeof experience === "string") {
        update.experience = experience.slice(0, 2000);
      }
      if (typeof applicantContact === "string") {
        update.applicantContact = applicantContact.slice(0, 20);
      }
      if (typeof applicantEmail === "string") {
        update.applicantEmail = applicantEmail.slice(0, 100);
      }
      if (typeof youtubeUrl === "string") {
        update.youtubeUrl = youtubeUrl.slice(0, 300);
      }
      if (typeof instagramUrl === "string") {
        update.instagramUrl = instagramUrl.slice(0, 300);
      }
      if (typeof threadsUrl === "string") {
        update.threadsUrl = threadsUrl.slice(0, 300);
      }
      if (typeof naverBlogUrl === "string") {
        update.naverBlogUrl = naverBlogUrl.slice(0, 300);
      }
      if (Object.keys(update).length === 0) {
        return {success: false, error: "수정할 내용이 없습니다."};
      }
      await teamRef.update(update);
      return {success: true};
    }

    if (action === "addPhoto" || action === "removePhoto") {
      const current: string[] = Array.isArray(data.posterImages) ?
        data.posterImages :
        (data.posterImage ? [data.posterImage] : []);
      let next: string[];

      if (action === "addPhoto") {
        const incoming: string[] = Array.isArray(photoUrls) ?
          photoUrls :
          (photoUrl ? [photoUrl] : []);
        if (incoming.length === 0) {
          return {success: false, error: "추가할 사진이 없습니다."};
        }
        if (current.length + incoming.length > MAX_MY_TEAM_IMAGES) {
          return {
            success: false,
            error: `사진은 최대 ${MAX_MY_TEAM_IMAGES}장까지 등록할 수 있습니다.`,
          };
        }
        next = [...current, ...incoming];
      } else {
        if (typeof photoUrl !== "string" || !photoUrl) {
          return {success: false, error: "잘못된 요청입니다."};
        }
        next = current.filter((u) => u !== photoUrl);
      }

      await teamRef.update({posterImages: next, posterImage: next[0] || ""});
      return {success: true};
    }

    return {success: false, error: "알 수 없는 요청입니다."};
  } catch (error) {
    console.error("사역팀 핵심 정보 관리 처리 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});
