import { useEffect, useState } from "react";
import { collection, getCountFromServer, query, where } from "firebase/firestore";
import { db } from "../../lib/firebase";
import type { AdminTodoKey } from "./adminNavConfig";

// 왼쪽 메뉴의 "처리할 일" 빨간 숫자.
// 문서를 내려받지 않고 서버에서 개수만 센다(getCountFromServer - 1000건당 읽기 1회).
// 관리자 페이지를 옮겨 다닐 때마다 다시 세지 않도록 1분 동안은 마지막 값을 같이 쓴다.

const SOURCES: Record<AdminTodoKey, { col: string; status: string }> = {
  venuesPending: { col: "venues", status: "pending" },
  blockRequests: { col: "venueBlockRequests", status: "pending" },
  venueSuggestions: { col: "venueSuggestions", status: "new" },
  bookingsPending: { col: "bookings", status: "pending" },
  missionPending: { col: "missionVenues", status: "pending" },
  teamsPending: { col: "ministryTeams", status: "pending" },
  bandRoomsPending: { col: "bandRooms", status: "pending" },
  churchesPending: { col: "churches", status: "pending" },
  vehiclesPending: { col: "vehicleRentals", status: "pending" },
  soundPending: { col: "soundConstructionRequests", status: "pending" },
  goodsPending: { col: "goodsStore", status: "pending" },
  shirtsPending: { col: "groupShirts", status: "pending" },
};

export type AdminTodoCounts = Partial<Record<AdminTodoKey, number>>;

let cache: { at: number; counts: AdminTodoCounts } | null = null;
let inflight: Promise<AdminTodoCounts> | null = null;
const TTL = 60 * 1000;

const loadCounts = async (): Promise<AdminTodoCounts> => {
  const entries = await Promise.all(
    (Object.keys(SOURCES) as AdminTodoKey[]).map(async (key) => {
      const { col, status } = SOURCES[key];
      try {
        const snap = await getCountFromServer(query(collection(db, col), where("status", "==", status)));
        return [key, snap.data().count] as const;
      } catch {
        return [key, undefined] as const; // 하나 실패해도 나머지는 표시
      }
    })
  );
  const counts: AdminTodoCounts = {};
  entries.forEach(([k, v]) => { if (typeof v === "number") counts[k] = v; });
  return counts;
};

export function useAdminTodoCounts(enabled: boolean): AdminTodoCounts {
  const [counts, setCounts] = useState<AdminTodoCounts>(() => cache?.counts ?? {});

  useEffect(() => {
    if (!enabled) return;
    if (cache && Date.now() - cache.at < TTL) { setCounts(cache.counts); return; }
    let alive = true;
    if (!inflight) {
      inflight = loadCounts()
        .then((c) => { cache = { at: Date.now(), counts: c }; return c; })
        .finally(() => { inflight = null; });
    }
    inflight.then((c) => { if (alive) setCounts(c); }).catch(() => {});
    return () => { alive = false; };
  }, [enabled]);

  return counts;
}
