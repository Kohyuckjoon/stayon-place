/* eslint-disable @typescript-eslint/no-explicit-any */
import {onCall, CallableRequest} from "firebase-functions/v2/https";
import * as logger from "firebase-functions/logger";
import {isAdminEmail} from "./venueAdmin";

// 관리자: 장소 상세 "블로그 후기"에 붙일 네이버 블로그 글의 제목·대표사진·요약을 가져온다.
// (브라우저에서는 네이버가 막아서 못 읽기 때문에 서버에서 대신 읽는다.)
// 본문 전체는 가져오지 않는다 - 네이버 유사문서 판정으로 블로그 검색 순위가 떨어지지 않게.

// blog.naver.com/아이디/글번호, m.blog.naver.com/아이디/글번호,
// blog.naver.com/PostView.naver?blogId=아이디&logNo=글번호 모두 지원
const parseNaverPost = (raw: string) => {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/(^|\.)blog\.naver\.com$/i.test(u.hostname)) return null;
  const qId = u.searchParams.get("blogId");
  const qNo = u.searchParams.get("logNo");
  if (qId && qNo && /^\d+$/.test(qNo)) return {blogId: qId, logNo: qNo};
  const m = u.pathname.match(/^\/([A-Za-z0-9_-]+)\/(\d+)/);
  return m ? {blogId: m[1], logNo: m[2]} : null;
};

const decode = (s: string) => s
  .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();

const pickMeta = (html: string, prop: string) => {
  const m = html.match(
    new RegExp(`<meta[^>]+property="og:${prop}"[^>]+content="([^"]*)"`, "i"));
  return m ? decode(m[1]) : "";
};

export const fetchBlogPreview = onCall({
  region: "asia-northeast3",
  cors: true,
}, async (request: CallableRequest<any>) => {
  if (!isAdminEmail(request.auth?.token.email)) {
    return {success: false, error: "관리자 권한이 필요합니다."};
  }
  const post = parseNaverPost(String(request.data?.url || "").trim());
  if (!post) {
    return {
      success: false,
      error: "네이버 블로그 글 주소를 넣어주세요. (blog.naver.com/아이디/글번호)",
    };
  }
  try {
    const res = await fetch(
      `https://m.blog.naver.com/${post.blogId}/${post.logNo}`,
      {headers: {"User-Agent": "Mozilla/5.0"}});
    if (!res.ok) return {success: false, error: "글을 찾을 수 없어요."};
    const html = await res.text();
    const title = pickMeta(html, "title");
    if (!title) return {success: false, error: "글 정보를 읽지 못했어요."};
    return {
      success: true,
      preview: {
        url: `https://blog.naver.com/${post.blogId}/${post.logNo}`,
        title,
        image: pickMeta(html, "image"),
        description: pickMeta(html, "description"),
        blogId: post.blogId,
      },
    };
  } catch (error) {
    logger.error("블로그 미리보기 에러:", error);
    return {success: false, error: "글 정보를 가져오는 중 오류가 발생했어요."};
  }
});
