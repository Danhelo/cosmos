import { useCallback, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { useShare } from "../hooks";
import { inShareScope } from "../lib/share";

/** Whether an in-app path may be linked on this page: always for members; on a shared page, only inside
 * what the link shows. */
export function useInScope(): (to: string) => boolean {
  const share = useShare();
  return useCallback((to: string) => !share || inShareScope(share.info, to), [share]);
}

/** An in-app path as an `href` outside the router (a plain anchor, a copied link): prefixed with
 * `/s/<token>` on a shared page. */
export function useAppHref(): (to: string) => string {
  const share = useShare();
  return useCallback((to: string) => (share && to.startsWith("/") ? `${share.base}${to}` : to), [share]);
}

/** A router link that, on a shared page, never leads outside what the link shows: there it is plain text.
 * (The router's basename prefixes in-scope links with `/s/<token>`.) */
export function ScopedLink({ to, children, className, title, ...rest }: Omit<LinkProps, "to"> & { to: string; children: ReactNode }) {
  const inScope = useInScope();
  if (!inScope(to)) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }
  return (
    <Link to={to} className={className} title={title} {...rest}>
      {children}
    </Link>
  );
}
