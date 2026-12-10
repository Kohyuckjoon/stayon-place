// 앱 안 브라우저(카카오톡·네이버·인스타그램 등)에서 구글 로그인 막힘 해결(2026-12-08).
// 구글은 앱 안 브라우저에서 계정 고르기 화면을 막아서 "이메일 직접 입력"만 나옴 →
// 로그인 버튼을 누르면 휴대폰의 "기본 브라우저"(삼성인터넷·크롬·사파리 중 사용자가 정해 둔 것)로 같은 주소를 열어 줌.
// 브라우저를 크롬으로 정해 두지 않음 → 삼성인터넷을 쓰는 분은 삼성인터넷으로 열림.

const ua = () => (typeof navigator === "undefined" ? "" : navigator.userAgent || "");

/** 지금 앱 안 브라우저인지(삼성인터넷·크롬·사파리 같은 진짜 브라우저는 false) */
export function isInAppBrowser(): boolean {
  const u = ua();
  return /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|BAND\/|DaumApps|everytimeApp|Line\//i.test(u)
    // 안드로이드 앱 속 웹 화면(; wv)) — 삼성인터넷(SamsungBrowser)은 제외
    || (/Android/i.test(u) && /; wv\)/.test(u) && !/SamsungBrowser/i.test(u));
}

/**
 * 앱 안 브라우저면 기본 브라우저로 지금 주소를 열고 true. 진짜 브라우저면 아무것도 안 하고 false.
 * 로그인 버튼에서 먼저 부르고, true면 로그인을 멈춤(바깥 브라우저에서 다시 로그인)
 */
export function openInExternalBrowser(): boolean {
  if (!isInAppBrowser()) return false;
  const u = ua();
  const href = window.location.href;

  // 카카오톡: 카톡이 제공하는 "외부 브라우저로 열기" 주소(아이폰·안드로이드 모두, 기본 브라우저로 열림)
  if (/KAKAOTALK/i.test(u)) {
    window.location.href = `kakaotalk://web/openExternal?url=${encodeURIComponent(href)}`;
    return true;
  }
  // 라인: 주소 끝에 openExternalBrowser=1 을 붙이면 바깥 브라우저로 열림
  if (/Line\//i.test(u)) {
    const url = new URL(href);
    url.searchParams.set("openExternalBrowser", "1");
    window.location.href = url.toString();
    return true;
  }
  // 그 밖의 안드로이드 앱(네이버·인스타·밴드 등): 브라우저 앱을 정하지 않은 intent → 기본 브라우저(삼성인터넷 등)로 열림
  if (/Android/i.test(u)) {
    const url = new URL(href);
    window.location.href = `intent://${url.host}${url.pathname}${url.search}${url.hash}#Intent;scheme=${url.protocol.replace(":", "")};end`;
    return true;
  }
  // 아이폰의 그 밖의 앱: 바깥으로 여는 방법이 없음 → 주소를 복사해 두고 안내
  try { void navigator.clipboard?.writeText(href); } catch { /* 복사 못 해도 안내는 함 */ }
  window.alert("이 앱 안에서는 구글 로그인이 되지 않아요.\n\n화면 아래(또는 위)의 ⋯ 메뉴에서 'Safari로 열기'를 누르거나,\n주소를 복사해 두었으니 Safari에 붙여 넣어 열어 주세요.");
  return true;
}
