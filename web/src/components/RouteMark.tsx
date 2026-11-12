import { useLayoutEffect } from "react";
import { useLocation } from "react-router-dom";
import { routeLoads } from "../lib/loading";

/**
 * Records each navigation for the route-load store (spec 19 §2.4). Rendered first inside each router: a layout
 * effect runs before any passive effect of the same commit, so the navigation is known before a placeholder
 * registers. A search or hash change is not a navigation.
 */
export function RouteMark() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    routeLoads.navigate(pathname);
  }, [pathname]);
  return null;
}
