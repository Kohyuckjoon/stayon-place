// 스테이온 SNS 채널 주소 - 관리자(/admin/sns)가 settings/socialLinks 문서에 저장하고,
// 헤더 "STAYON 소개" 메뉴 / 모바일 메뉴 / 우측 하단 + 플로팅 버튼이 이 값을 읽어 쓴다.
// 주소가 비어 있는 채널은 사용자 화면에 아예 안 보이고, 전부 비어 있으면 묶음 자체가 숨겨진다.
import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

export type SocialKey = "blog" | "facebook" | "instagram" | "threads" | "youtube";
export type SocialLinks = Record<SocialKey, string>;

export const SOCIAL_DOC = doc(db, "settings", "socialLinks");

// 관리자가 아직 한 번도 저장하지 않았을 때(문서 없음) 쓰는 값.
// 예전에 + 버튼에 직접 박혀 있던 인스타·쓰레드 주소를 그대로 이어받아, 사이트에서 사라지는 순간이 없게 한다.
export const DEFAULT_SOCIAL_LINKS: SocialLinks = {
  blog: "https://blog.naver.com/stayon-platform",
  facebook: "",
  instagram: "https://www.instagram.com/place.stayon/",
  threads: "https://www.threads.com/@place.stayon",
  youtube: "",
};

export const SOCIAL_CHANNELS: { key: SocialKey; label: string; fullLabel: string; placeholder: string; mark: React.ReactNode }[] = [
  {
    key: "blog", label: "블로그", fullLabel: "네이버 블로그", placeholder: "https://blog.naver.com/아이디",
    mark: <span className="w-full h-full rounded-full bg-[#03C75A] flex items-center justify-center text-white text-[15px] font-black leading-none">b</span>,
  },
  {
    key: "instagram", label: "인스타", fullLabel: "인스타그램", placeholder: "https://www.instagram.com/아이디",
    mark: (
      <span className="w-full h-full rounded-full bg-[radial-gradient(circle_at_30%_110%,#FFD600_0%,#FF7A00_25%,#FF0069_50%,#D300C5_75%,#7638FA_100%)] flex items-center justify-center">
        <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="none" stroke="white" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" fill="white" stroke="none" /></svg>
      </span>
    ),
  },
  {
    key: "threads", label: "쓰레드", fullLabel: "쓰레드", placeholder: "https://www.threads.com/@아이디",
    mark: <span className="w-full h-full rounded-full bg-[#191F28] flex items-center justify-center text-white text-[17px] font-black leading-none">@</span>,
  },
  {
    key: "facebook", label: "페이스북", fullLabel: "페이스북", placeholder: "https://www.facebook.com/아이디",
    mark: (
      <span className="w-full h-full rounded-full bg-[#1877F2] flex items-center justify-center">
        <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="white"><path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.5V4.4c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2.4H8v3h2.6V21h2.9z" /></svg>
      </span>
    ),
  },
  {
    key: "youtube", label: "유튜브", fullLabel: "유튜브", placeholder: "https://www.youtube.com/@채널",
    mark: (
      <span className="w-full h-full rounded-full bg-[#FF0000] flex items-center justify-center">
        <svg viewBox="0 0 24 24" className="w-4 h-4 ml-0.5" fill="white"><path d="M8 5.5v13l10.5-6.5z" /></svg>
      </span>
    ),
  },
];

// "blog.naver.com/xxx"처럼 https:// 없이 붙여넣어도 링크가 깨지지 않게 앞에 붙여준다.
export function normalizeSocialUrl(value: string): string {
  const v = value.trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

export function toSocialLinks(data: Record<string, unknown> | undefined): SocialLinks {
  if (!data) return { ...DEFAULT_SOCIAL_LINKS };
  const pick = (k: SocialKey) => (typeof data[k] === "string" ? (data[k] as string).trim() : "");
  return { blog: pick("blog"), facebook: pick("facebook"), instagram: pick("instagram"), threads: pick("threads"), youtube: pick("youtube") };
}

// 불러오는 중에는 null (아무것도 안 그림). 읽기에 실패하면 기본값으로 대체해 화면이 비지 않게 한다.
export function useSocialLinks(): SocialLinks | null {
  const [links, setLinks] = useState<SocialLinks | null>(null);
  useEffect(() => {
    const unsubscribe = onSnapshot(
      SOCIAL_DOC,
      (snap) => setLinks(toSocialLinks(snap.exists() ? snap.data() : undefined)),
      () => setLinks({ ...DEFAULT_SOCIAL_LINKS }),
    );
    return () => unsubscribe();
  }, []);
  return links;
}
