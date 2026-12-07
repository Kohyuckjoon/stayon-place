/* eslint-disable @typescript-eslint/no-explicit-any */
import {onCall, CallableRequest} from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import * as crypto from "crypto";
import {isOwnerOrManager} from "./utils/ownership";

// 장소 관리자 화면(/venue-admin) 전용 서버 함수.
// - 들어갈 때마다 "장소 관리자 전용 비밀번호"를 확인한다. (로그인 비밀번호와 별개)
// - 비밀번호는 scrypt로 암호화해서 venueAdminSecrets/{uid}에만 저장한다.
//   이 컬렉션은 Firestore 규칙에서 브라우저 접근을 막아두고 서버(이 파일)만 읽고 쓴다.
//   그래서 스테이온 관리자도 비밀번호를 알 수 없고, 분실 시 "초기화(삭제)"만 해줄 수 있다.
// - 예약은 예약금 결제 완료(deposit_paid)만, 신청자 연락처/이메일은 빼고 돌려준다.
// - 예약/결제 데이터는 읽기만 한다.

const ADMIN_EMAILS = ["akhj123akhjk@gmail.com", "stayon.platform@gmail.com"];
const SECRETS = "venueAdminSecrets";
const MIN_PASSWORD_LENGTH = 6;
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000; // 5번 틀리면 10분 잠금
const SESSION_MS = 2 * 60 * 60 * 1000; // 화면을 연 뒤 최대 2시간

export const isAdminEmail = (email?: string) =>
  !!email && ADMIN_EMAILS.includes(email.toLowerCase().trim());

const hashPassword = (password: string, salt: string) =>
  crypto.scryptSync(password, salt, 64).toString("hex");

const sha256 = (v: string) =>
  crypto.createHash("sha256").update(v).digest("hex");

const newSession = async (uid: string) => {
  const token = crypto.randomBytes(32).toString("hex");
  await admin.firestore().collection(SECRETS).doc(uid).set({
    sessionHash: sha256(token),
    sessionExpiresAt: Date.now() + SESSION_MS,
  }, {merge: true});
  return token;
};

// 로그인한 사람이 관리하는 (승인된) 장소 목록
const listMyVenues = async (uid: string, email?: string) => {
  const col = admin.firestore().collection("venues");
  const snaps = [await col.where("applicantUid", "==", uid).get()];
  if (email) {
    snaps.push(await col
      .where("managerEmails", "array-contains", email.toLowerCase()).get());
  }
  const byId = new Map<string, any>();
  snaps.forEach((s) => s.docs.forEach((d) => {
    const data = d.data();
    if (data.status === "approved") byId.set(d.id, {id: d.id, ...data});
  }));
  return Array.from(byId.values());
};

// 화면 첫 진입: 비밀번호를 만든 적이 있는지 + 관리하는 장소 목록
export const venueAdminStatus = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  if (!uid) return {success: false, error: "로그인이 필요합니다."};
  try {
    const venues = await listMyVenues(uid, request.auth?.token.email);
    const secret = await admin.firestore().collection(SECRETS).doc(uid).get();
    return {
      success: true,
      hasPassword: !!secret.data()?.hash,
      venues: venues.map((v) => ({id: v.id, venueName: v.venueName || ""})),
    };
  } catch (error) {
    logger.error("장소 관리자 상태 확인 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 처음 한 번 비밀번호 만들기 (이미 있으면 거절 - 바꾸려면 관리자 초기화 후 다시)
export const setVenueAdminPassword = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  if (!uid) return {success: false, error: "로그인이 필요합니다."};
  const password = String(request.data?.password ?? "");
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 64) {
    return {
      success: false,
      error: `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상으로 정해주세요.`,
    };
  }
  try {
    const venues = await listMyVenues(uid, request.auth?.token.email);
    if (venues.length === 0) {
      return {success: false, error: "관리하는 장소가 없습니다."};
    }
    const ref = admin.firestore().collection(SECRETS).doc(uid);
    const snap = await ref.get();
    if (snap.data()?.hash) {
      return {success: false, error: "이미 비밀번호가 설정되어 있습니다."};
    }
    const salt = crypto.randomBytes(16).toString("hex");
    await ref.set({
      hash: hashPassword(password, salt),
      salt,
      failCount: 0,
      lockedUntil: 0,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return {success: true, token: await newSession(uid)};
  } catch (error) {
    logger.error("장소 관리자 비밀번호 설정 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 들어갈 때마다 비밀번호 확인 → 이번 화면에서만 쓰는 입장권(token) 발급
export const verifyVenueAdminPassword = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  if (!uid) return {success: false, error: "로그인이 필요합니다."};
  const password = String(request.data?.password ?? "");
  try {
    const ref = admin.firestore().collection(SECRETS).doc(uid);
    const data = (await ref.get()).data();
    if (!data?.hash || !data?.salt) {
      return {success: false, error: "비밀번호를 먼저 만들어주세요."};
    }
    const now = Date.now();
    if (Number(data.lockedUntil || 0) > now) {
      const min = Math.ceil((Number(data.lockedUntil) - now) / 60000);
      return {
        success: false,
        error: `비밀번호를 여러 번 틀려서 ${min}분 뒤에 다시 시도할 수 있어요.`,
      };
    }
    const a = Buffer.from(hashPassword(password, data.salt), "hex");
    const b = Buffer.from(String(data.hash), "hex");
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) {
      const fails = Number(data.failCount || 0) + 1;
      const locked = fails >= MAX_FAILS;
      await ref.set({
        failCount: locked ? 0 : fails,
        lockedUntil: locked ? now + LOCK_MS : 0,
      }, {merge: true});
      return {
        success: false,
        error: locked ?
          "비밀번호를 5번 틀려서 10분 동안 잠겼어요." :
          `비밀번호가 맞지 않아요. (${fails}/${MAX_FAILS})`,
      };
    }
    await ref.set({failCount: 0, lockedUntil: 0}, {merge: true});
    return {success: true, token: await newSession(uid)};
  } catch (error) {
    logger.error("장소 관리자 비밀번호 확인 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 입장권 확인 후 장소 정보 + 결제 완료 예약 목록 (연락처·이메일 제외)
export const getVenueAdminData = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  const uid = request.auth?.uid;
  const callerEmail = request.auth?.token.email;
  if (!uid) return {success: false, error: "로그인이 필요합니다."};
  const {token, venueId} = request.data ?? {};
  if (typeof token !== "string" || typeof venueId !== "string" || !venueId) {
    return {success: false, error: "잘못된 요청입니다."};
  }
  try {
    const db = admin.firestore();
    const secret = (await db.collection(SECRETS).doc(uid).get()).data();
    const sessionOk = !!secret?.sessionHash &&
      secret.sessionHash === sha256(token) &&
      Number(secret.sessionExpiresAt || 0) > Date.now();
    if (!sessionOk) {
      return {success: false, expired: true, error: "다시 비밀번호를 입력해주세요."};
    }
    const venueSnap = await db.collection("venues").doc(venueId).get();
    const venue = venueSnap.data();
    if (!venue || !isOwnerOrManager(venue, uid, callerEmail)) {
      return {success: false, error: "본인 장소만 볼 수 있습니다."};
    }
    const bookingSnap = await db.collection("bookings")
      .where("venueId", "==", venueId).get();
    const bookings = bookingSnap.docs
      .map((d) => ({id: d.id, ...(d.data() as any)}))
      .filter((b) => b.status === "deposit_paid" && b.type !== "inspection")
      .map((b) => ({
        id: b.id,
        churchName: String(b.churchName || ""),
        denomination: String(b.denomination || ""),
        department: String(b.department || ""),
        departmentDetail: String(b.departmentDetail || ""),
        contactName: String(b.contactName || ""),
        attendees: Number(b.additionalAttendees || 0),
        startDate: String(b.startDate || ""),
        endDate: String(b.endDate || ""),
        depositPrice: Number(b.depositPrice || 0),
        balancePrice: Number(b.balancePrice || 0),
        totalPrice: Number(b.totalPrice || 0),
      }))
      .filter((b) => b.startDate && b.endDate)
      .sort((x, y) => x.startDate.localeCompare(y.startDate));
    return {
      success: true,
      venue: {
        id: venueSnap.id,
        venueName: String(venue.venueName || ""),
        location: String(venue.location || ""),
        capacity: Number(venue.capacity || 0),
        blockedDates: Array.isArray(venue.blockedDates) ?
          venue.blockedDates : [],
      },
      bookings,
    };
  } catch (error) {
    logger.error("장소 관리자 데이터 조회 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});

// 스테이온 관리자: 장소 담당자(등록자 + 추가된 관리자 이메일) 비밀번호 초기화.
// 비밀번호를 지우기만 하므로, 담당자가 다음에 들어갈 때 새로 만든다.
export const resetVenueAdminPassword = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  if (!request.auth?.uid || !isAdminEmail(request.auth?.token.email)) {
    return {success: false, error: "관리자 권한이 필요합니다."};
  }
  const venueId = request.data?.venueId;
  if (typeof venueId !== "string" || !venueId) {
    return {success: false, error: "잘못된 요청입니다."};
  }
  try {
    const db = admin.firestore();
    const venue = (await db.collection("venues").doc(venueId).get()).data();
    if (!venue) return {success: false, error: "장소를 찾을 수 없습니다."};
    const uids = new Set<string>();
    if (typeof venue.applicantUid === "string" && venue.applicantUid) {
      uids.add(venue.applicantUid);
    }
    const emails: string[] = Array.isArray(venue.managerEmails) ?
      venue.managerEmails : [];
    for (const email of emails) {
      try {
        uids.add((await admin.auth().getUserByEmail(email)).uid);
      } catch {
        // 아직 가입하지 않은 이메일은 건너뛴다
      }
    }
    let count = 0;
    for (const uid of uids) {
      const ref = db.collection(SECRETS).doc(uid);
      if ((await ref.get()).exists) {
        await ref.delete();
        count++;
      }
    }
    return {success: true, count};
  } catch (error) {
    logger.error("장소 관리자 비밀번호 초기화 에러:", error);
    return {success: false, error: "처리 중 오류가 발생했습니다."};
  }
});
