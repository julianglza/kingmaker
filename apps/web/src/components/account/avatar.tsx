import { avatarGradient } from "@/lib/identity";

/**
 * A round avatar: the photo when there is one (Google gives one), otherwise colours drawn from the
 * wallet address or account id, so the same person always gets the same pair.
 */
export function Avatar({ src, seed, name, size = 28, className = "" }: { src?: string | null; seed: string; name?: string | null; size?: number; className?: string }) {
  const style = { width: size, height: size };
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt="" referrerPolicy="no-referrer" style={style} className={`shrink-0 rounded-full bg-raised object-cover ring-1 ring-white/10 ${className}`} />;
  }
  const initial = name?.trim()?.[0]?.toUpperCase();
  return (
    <span aria-hidden style={{ ...style, background: avatarGradient(seed), fontSize: Math.round(size * 0.42) }} className={`grid shrink-0 place-items-center rounded-full font-semibold text-white/90 ring-1 ring-white/10 [text-shadow:0_1px_2px_rgb(0_0_0/0.25)] ${className}`}>
      {initial && !/[0-9]/.test(initial) ? initial : null}
    </span>
  );
}
