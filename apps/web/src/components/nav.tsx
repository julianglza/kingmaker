"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Attribution } from "./attribution";

interface Item {
  href: string;
  label: string;
  icon: string;
}

const GROUPS: { title: string | null; items: Item[] }[] = [
  {
    title: null,
    items: [
      { href: "/", label: "Home", icon: "M4 11l8-7 8 7v9h-5v-6H9v6H4v-9z" },
      // A whole magnifier: a closed circle and its handle.
      { href: "/research", label: "Research", icon: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM16.2 16.2L20 20" },
      { href: "/markets", label: "Markets", icon: "M4 17l5-6 4 3 7-9" },
      { href: "/sources", label: "Sources", icon: "M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19m16 0v-1.5a3.5 3.5 0 0 0-2.5-3.35M14.5 4.2a3.5 3.5 0 0 1 0 6.6M13.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z" },
      // Settings holds only the admin's limits and people for now, so only the admin sees it.
      { href: "/settings", label: "Settings", icon: "M4 7h10m4 0h2M4 17h4m4 0h8M14 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM8 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0z" },
    ],
  },
];

// Phones: Settings is reached from the profile, which takes its place in the tab bar.
const MOBILE = ["/", "/research", "/markets", "/sources", "/profile"];
const PROFILE: Item = { href: "/profile", label: "Profile", icon: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0" };

function Icon({ d, size = 19 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      <path d={d} />
    </svg>
  );
}

export function Mark({ size = 20 }: { size?: number }) {
  // The Kingmaker symbol from the brand kit: three rising bars. Drawn in the text colour, so it is
  // the kit's white version on dark and its near-black version on light.
  return (
    <svg width={size} height={size} viewBox="0 0 1000 1000" className="shrink-0" aria-hidden>
      <path
        fill="currentColor"
        d="M60.00 901.22 L249.46 901.22 L352.22 488.86 L187.83 388.55 Z M327.48 901.22 L516.94 901.22 L716.99 98.78 L502.56 199.09 Z M594.95 901.22 L784.42 901.22 L940.00 277.10 L725.57 377.41 Z"
      />
    </svg>
  );
}

/** Sidebar on desktop (collapsible to icons, remembered), tab bar on phones. `account` sits at its foot. */
export function Nav({ account, admin = false }: { account?: React.ReactNode; admin?: boolean }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : href === "/markets" ? pathname.startsWith("/markets") || pathname.startsWith("/asset") : href === "/sources" ? pathname.startsWith("/source") : href === "/profile" ? pathname.startsWith("/profile") || pathname.startsWith("/settings") : pathname.startsWith(href);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem("kingmaker.nav") === "collapsed");
    } catch {
      // storage unavailable
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const moving = root.dataset.nav !== undefined && root.dataset.nav !== (collapsed ? "collapsed" : "open");
    root.dataset.nav = collapsed ? "collapsed" : "open";
    // While the sidebar slides, whatever is laid out against the page's width follows it exactly.
    if (moving) root.dataset.navMoving = "";
    // Anything that measures its width (the home grid) should re-measure once the slide ends.
    const t = setTimeout(() => {
      delete root.dataset.navMoving;
      window.dispatchEvent(new Event("resize"));
    }, 440);
    return () => {
      clearTimeout(t);
      delete root.dataset.navMoving;
    };
  }, [collapsed]);

  function toggle() {
    setCollapsed((c) => {
      try {
        localStorage.setItem("kingmaker.nav", c ? "open" : "collapsed");
      } catch {
        // ignore
      }
      return !c;
    });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => admin || i.href !== "/settings") }));
  const all = [...groups.flatMap((g) => g.items), PROFILE];
  return (
    <>
      <aside className="sidebar fixed inset-y-0 left-0 z-40 hidden flex-col overflow-hidden border-r border-line bg-bg md:flex">
        <div className="flex h-12 shrink-0 items-center gap-2 pl-[20px] pr-2">
          <Link href="/" className="tap flex items-center gap-2.5 text-fg" aria-label="Kingmaker home">
            <Mark />
            <span className="nav-label text-[15px] font-semibold tracking-[-0.02em]">Kingmaker</span>
          </Link>
        </div>
        <nav className="scroll-thin flex-1 px-2.5 pb-3 pt-1">
          {groups.map((group, g) => (
            <div key={g} className={g > 0 ? "mt-4" : ""}>
              {group.title ? <p className="nav-group label mb-1 h-4 px-2.5 transition-opacity duration-200">{group.title}</p> : null}
              {group.items.map((item) => {
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={collapsed ? item.label : undefined}
                    aria-current={active ? "page" : undefined}
                    className={`tap relative mb-0.5 flex h-9 items-center gap-3 rounded-lg px-2.5 text-[14px] ${active ? "bg-raised text-fg" : "text-muted hover:bg-raised/60 hover:text-fg"}`}
                  >
                    <Icon d={item.icon} />
                    <span className="nav-label truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        {account}
        {/* CoinGecko's credit for the prices shown on every page; hidden with the labels when collapsed. */}
        <div className="nav-label mx-2.5 mb-2 px-2.5">
          <Attribution height={14} />
        </div>
        <button onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-pressed={collapsed} className="tap mx-2.5 mb-3 flex h-9 shrink-0 items-center gap-3 rounded-lg px-2.5 text-[13.5px] text-faint hover:bg-raised/60 hover:text-fg">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 transition-transform duration-500 ease-out-soft" style={{ transform: collapsed ? "scaleX(-1)" : "none" }} aria-hidden>
            <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
            <path d="M9.5 4.5v15M15.5 10l-2 2 2 2" />
          </svg>
          <span className="nav-label truncate">Collapse</span>
        </button>
      </aside>

      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-line bg-bg/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden">
        {MOBILE.map((href) => {
          const item = all.find((i) => i.href === href)!;
          return (
            <Link key={href} href={href} aria-current={isActive(href) ? "page" : undefined} className={`tap flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] ${isActive(href) ? "text-fg" : "text-faint"}`}>
              <Icon d={item.icon} size={19} />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
