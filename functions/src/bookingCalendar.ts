import {onDocumentWritten} from "firebase-functions/v2/firestore";
import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";

// 예약 원본(bookings)에는 신청자 이름·전화번호·이메일·카드 정보가 들어 있어서
// 관리자와 예약한 본인만 읽을 수 있게 잠근다. 대신 장소 목록 / 장소 상세 달력 /
// 예약 신청 날짜 겹침 확인 / 장소 관리자 화면처럼 "며칠이 예약됐는지"만 필요한
// 화면을 위해, 예약이 생기거나 바뀔 때마다 날짜 정보만 bookingCalendar에
// 복사해 둔다. (bookingCalendar는 누구나 읽기, 쓰기는 이 서버 함수만)
// 예약/결제 데이터는 읽기만 하고 절대 바꾸지 않는다.

export const pickCalendarFields = (data: admin.firestore.DocumentData) => ({
  venueId: String(data.venueId || ""),
  venueName: String(data.venueName || ""),
  status: String(data.status || ""),
  type: String(data.type || ""),
  startDate: String(data.startDate || ""),
  endDate: String(data.endDate || ""),
  syncedAt: admin.firestore.FieldValue.serverTimestamp(),
});

export const syncBookingCalendar = onDocumentWritten({
  document: "bookings/{id}",
  region: "asia-northeast3",
}, async (event) => {
  const ref = admin.firestore().collection("bookingCalendar")
    .doc(event.params.id);
  const after = event.data?.after;
  try {
    if (!after?.exists) {
      await ref.delete();
      return;
    }
    await ref.set(pickCalendarFields(after.data() || {}));
  } catch (error) {
    logger.error("예약 날짜 공개용 목록 동기화 에러:", error);
  }
});
