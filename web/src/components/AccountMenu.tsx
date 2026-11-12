// The account menu at the bottom of the sidebar (docs/specs/14 §2.5): who is signed in, their settings, site
// admin, the theme, help, feedback and sign out. The phone Menu sheet lists the same items (`accountItems`).
import { useState } from "react";
import { api, type Me } from "../api";
import { GUIDE_PATH } from "../lib/guide";
import { isSiteAdmin } from "../lib/projects";
import { adminAttention, attentionText, type Attention } from "../lib/shell";
import { loadTheme, nextTheme, switchTheme, type ThemeChoice } from "../lib/theme";
import { CountBadge } from "./Badges";
import { useOpenFeedback } from "./Feedback";
import { openShortcutHelp } from "./Shortcuts";
import { Avatar, Badge, cx, Icon, Menu, Popover, type IconName, type MenuItem, type MenuRadios } from "./ui";

const THEME_LABEL: Record<ThemeChoice, string> = { system: "Auto", light: "Light", dark: "Dark" };
const THEME_ICON: Record<ThemeChoice, IconName> = { system: "monitor", light: "sun", dark: "moon" };
const MOCK = import.meta.env.VITE_MOCK === "1";
/** Where the account menu's "Docs" goes: the project's README, the user guide. */
export const DOCS_URL = "https://github.com/Danhelo/cosmos#readme";

/** The theme as one button that cycles Auto, Light and Dark (the focused and shared shells; the app has the same
 * choice in the account menu). */
export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const cycle = () => {
    const next = nextTheme(theme);
    switchTheme(next);
    setTheme(next);
  };
  return (
    <button type="button" className="btn btn-ghost btn-small theme-toggle" onClick={cycle} title="Theme: auto follows your system setting">
      <Icon name={THEME_ICON[theme]} size={14} />
      <span className="theme-label">{THEME_LABEL[theme]}</span>
      <span className="sr-only"> theme, click to change</span>
    </button>
  );
}

/** The theme in effect and a way to change it (`switchTheme`, the cross-fade), kept in step with the choice. */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  return [
    theme,
    (choice) => {
      switchTheme(choice);
      setTheme(choice);
    },
  ];
}

export const THEME_OPTIONS: { value: ThemeChoice; label: string; title?: string }[] = [
  { value: "system", label: "Auto", title: "Follow your system setting" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Auto, Light and Dark side by side, as choices inside the account menu (menuitemradio, so the arrow keys reach
 * them with the menu's items; choosing one keeps the menu open). */
export function useThemeChoices(): MenuRadios {
  const [theme, setTheme] = useTheme();
  return {
    label: "Theme",
    icon: THEME_ICON[theme],
    className: "theme-chooser",
    value: theme,
    onChange: (value) => setTheme(value as ThemeChoice),
    radios: THEME_OPTIONS,
  };
}

export function Version({ me }: { me: Me }) {
  return me.version ? <div className="menu-foot mono">cosmos {me.version}</div> : null;
}

/** Put focus on a menu's button before a dialog opens from its menu, so closing the dialog goes back there (the
 * menu's own items are gone by then). */
export function focusSummary(selector: string) {
  document.querySelector<HTMLElement>(`${selector} > summary`)?.focus({ preventScroll: true });
}

export async function signOut() {
  await api.logout().catch(() => undefined);
  // Not /auth/login: with GitHub OAuth an authorized app would sign the user straight back in.
  window.location.assign(MOCK ? "/" : "/auth/signed-out");
}

/** "Site admin" with what waits there, as a menu label. */
function SiteAdminLabel({ attention }: { attention: Attention }) {
  return (
    <span className="menu-label-count">
      Site admin
      {attention.total ? <CountBadge count={attention.total} needsAction title={attentionText(attention)} /> : null}
    </span>
  );
}

/**
 * The account items around the theme, in the menu's order: `before` (Settings, Site admin) and `after` (Getting
 * started to llms.txt, then Sign out). `phone`: the Menu sheet's, without Keyboard shortcuts (no keyboard).
 * `onFeedback` runs before the feedback dialog opens (the menu hands focus back to its button).
 */
export function accountItems(me: Me, openFeedback: () => void, { phone = false, onFeedback }: { phone?: boolean; onFeedback?: () => void } = {}): { before: MenuItem[]; after: MenuItem[]; signOut: MenuItem } {
  const attention = adminAttention(me);
  return {
    before: [
      { label: "Settings", icon: "user", to: "/settings/notifications" },
      ...(isSiteAdmin(me) ? [{ label: <SiteAdminLabel attention={attention} />, icon: "gear" as const, to: "/admin" }] : []),
    ],
    after: [
      { label: "Getting started", icon: "bulb", to: GUIDE_PATH },
      ...(phone
        ? []
        : [
            {
              label: "Keyboard shortcuts",
              icon: "terminal" as const,
              kbd: "?",
              onSelect: () => {
                focusSummary(".user-menu");
                openShortcutHelp();
              },
            },
          ]),
      {
        label: "Send feedback",
        icon: "comment",
        onSelect: () => {
          onFeedback?.();
          openFeedback();
        },
      },
      { label: "My feedback", icon: "clock", to: "/settings/feedback" },
      { label: "Docs", icon: "external", href: DOCS_URL },
      { label: "llms.txt, for agents", icon: "external", href: "/llms.txt" },
    ],
    signOut: { label: "Sign out", icon: "log-out", onSelect: () => void signOut() },
  };
}

/** The signed-in person's picture (their GitHub avatar, else their initial). */
export function UserAvatar({ me, size }: { me: Me; size: 20 | 28 }) {
  return <Avatar kind="user" login={me.login} src={me.avatar_url} size={size} />;
}

/** Who is signed in, at the top of the account menu and the Menu sheet. */
export function AccountWho({ me, admin }: { me: Me; admin: boolean }) {
  return (
    <div className="user-menu-who">
      <UserAvatar me={me} size={28} />
      <span className="user-menu-names">
        <strong>{me.name ?? me.login}</strong>
        <span className="mono small muted">{me.login}</span>
      </span>
      {admin ? (
        <Badge variant="outline" size="sm">
          site admin
        </Badge>
      ) : null}
    </div>
  );
}

/**
 * The account menu: a row with the avatar, the name and `more` at the bottom of the sidebar (`rail`: the avatar
 * alone), opening upward. `focused` (the focused shell, where a decision such as an app's access is being made):
 * an avatar button with who they are and Sign out only.
 */
export function AccountMenu({ me, focused = false, rail = false }: { me: Me; focused?: boolean; rail?: boolean }) {
  const openFeedback = useOpenFeedback();
  const theme = useThemeChoices();
  const admin = isSiteAdmin(me) && !focused;
  const attention = focused ? { requests: 0, reports: 0, total: 0 } : adminAttention(me);
  const waiting = attentionText(attention);
  const items = accountItems(me, openFeedback, { onFeedback: () => focusSummary(".user-menu") });
  const name = me.name ?? me.login;
  const dot = attention.total ? <span className="attention-dot" aria-hidden="true" /> : null;
  return (
    <Popover
      className={cx("user-menu", focused ? "topbar-menu" : "app-account", rail && "app-account-rail")}
      panelClassName="user-menu-panel"
      placement={focused ? "down-end" : "up-start"}
      ariaLabel={`Your account, ${me.login}${waiting ? ` (site admin: ${waiting})` : ""}`}
      title={name}
      menu
      label={
        focused || rail ? (
          <span className="user-menu-avatar">
            <UserAvatar me={me} size={focused ? 20 : 28} />
            {dot}
          </span>
        ) : (
          <>
            <span className="user-menu-avatar">
              <UserAvatar me={me} size={28} />
              {dot}
            </span>
            <span className="app-account-name">{name}</span>
            <Icon name="more" size={16} className="app-account-more" />
          </>
        )
      }
    >
      {(close) => (
        <>
          <AccountWho me={me} admin={admin} />
          <Menu label="Account" onClose={close} className="user-menu-items" items={focused ? [items.signOut] : [...items.before, "separator", theme, "separator", ...items.after, "separator", items.signOut]} />
          {focused ? null : <Version me={me} />}
        </>
      )}
    </Popover>
  );
}
