import { Link, useLocation } from "react-router-dom";
import { ADMIN_NAV, type AdminNavChild, type AdminNavEntry } from "./adminNavConfig";
import { useAdminTodoCounts } from "./useAdminTodoCounts";
import type { AdminNavSection } from "./AdminSidebarLayout";

// 관리자 왼쪽 메뉴 (토스 스타일). 메뉴 목록은 adminNavConfig.ts 한 곳에만 있다.
// - 업무 이름만 한 줄씩 보이고, 지금 보고 있는 업무만 세부 메뉴가 펼쳐진다.
// - 빨간 숫자 = 처리할 일 (검토 대기, 신청 대기 등). 접힌 업무는 세부 메뉴 숫자를 합쳐서 보여준다.
// - 지금 페이지가 넘겨준 숫자(pageSections)가 있으면 그게 더 최신이라 그걸 쓴다.

interface Props {
  activeId: string;
  onSelect: (id: string) => void;
  pageSections: AdminNavSection[];
  onNavigate?: () => void;
}

const TodoBadge = ({ n }: { n?: number }) =>
  n && n > 0 ? (
    <span className="ml-auto shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-[#F04452] text-white text-[12px] font-bold flex items-center justify-center">
      {n > 99 ? "99+" : n}
    </span>
  ) : null;

export function AdminNav({ activeId, onSelect, pageSections, onNavigate }: Props) {
  const { pathname } = useLocation();
  const todo = useAdminTodoCounts(true);

  // 지금 페이지가 들고 있는 실시간 숫자 (로컬 탭 id 또는 href 기준)
  const pageCount = (child: AdminNavChild): number | undefined => {
    const href = child.tab ? `${child.path}?tab=${child.tab}` : child.path;
    for (const s of pageSections) {
      for (const it of s.items) {
        if (typeof it.count !== "number" || !it.accentColor) continue;
        if (it.href ? it.href === href : child.path === pathname && it.id === child.tab) return it.count;
      }
    }
    return undefined;
  };
  const childTodo = (c: AdminNavChild) => (c.todo ? pageCount(c) ?? todo[c.todo] : undefined);
  const entryTodo = (e: AdminNavEntry) =>
    (e.todo ? todo[e.todo] ?? 0 : 0) + (e.children ?? []).reduce((sum, c) => sum + (childTodo(c) ?? 0), 0);

  const isEntryActive = (e: AdminNavEntry) => pathname === e.path || !!e.alsoActiveOn?.includes(pathname);
  const isChildActive = (c: AdminNavChild) => c.path === pathname && (c.tab ? c.tab === activeId : true);

  const childLink = (c: AdminNavChild) => (c.tab ? `${c.path}?tab=${c.tab}` : c.path);

  return (
    <nav className="flex flex-col">
      {ADMIN_NAV.map((group) => (
        <div key={group.label} className="pt-3 first:pt-0">
          <p className="px-3 pb-1 text-[12px] font-bold text-[#8B95A1]">{group.label}</p>
          {group.entries.map((e) => {
            const active = isEntryActive(e);
            const Icon = e.icon;
            const count = entryTodo(e);
            const rowClass = `w-full flex items-center gap-2.5 h-10 px-3 rounded-xl text-[15px] font-bold transition-colors ${
              active ? "bg-[#F2F4F6] text-[#191F28]" : "text-[#4E5968] hover:bg-[#F9FAFB]"
            }`;
            const inner = (
              <>
                <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? "text-[#3182F6]" : "text-[#8B95A1]"}`} />
                <span className="truncate">{e.label}</span>
                {e.badge && !count && (
                  <span className="ml-auto shrink-0 px-1.5 h-5 rounded-md bg-[#E8F3FF] text-[#3182F6] text-[11px] font-bold flex items-center">{e.badge}</span>
                )}
                {!(active && e.children) && <TodoBadge n={count} />}
              </>
            );
            return (
              <div key={e.path}>
                {pathname === e.path && e.children?.[0]?.tab ? (
                  <button type="button" className={rowClass} onClick={() => { onSelect(e.children![0].tab!); onNavigate?.(); }}>{inner}</button>
                ) : (
                  <Link to={e.path} className={rowClass} onClick={onNavigate}>{inner}</Link>
                )}

                {active && e.children && (
                  <div className="mt-0.5 mb-1.5 ml-[21px] pl-3 border-l-2 border-[#F2F4F6] flex flex-col gap-0.5">
                    {e.children.map((c) => {
                      const on = isChildActive(c);
                      const cls = `flex items-center gap-2 h-9 px-2.5 rounded-lg text-[14px] transition-colors ${
                        on ? "bg-[#E8F3FF] text-[#3182F6] font-bold" : "text-[#6B7684] font-semibold hover:bg-[#F9FAFB] hover:text-[#333D4B]"
                      }`;
                      const content = (<><span className="truncate">{c.label}</span><TodoBadge n={childTodo(c)} /></>);
                      const key = `${c.path}?${c.tab ?? ""}`;
                      return c.path === pathname && c.tab ? (
                        <button key={key} type="button" className={cls} onClick={() => { onSelect(c.tab!); onNavigate?.(); }}>{content}</button>
                      ) : (
                        <Link key={key} to={childLink(c)} className={cls} onClick={onNavigate}>{content}</Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
