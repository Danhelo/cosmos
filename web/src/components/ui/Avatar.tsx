import { ProjectAvatar } from "../Projects";
import { cx } from "./cx";

export type AvatarSize = 20 | 28 | 40;
const PROJECT_SIZE = { 20: "sm", 28: "md", 40: "lg" } as const;

export type AvatarProps =
  | { kind: "user"; login: string; src?: string | null; size?: AvatarSize; className?: string }
  | { kind: "project"; slug: string; name?: string; size?: AvatarSize; className?: string }
  /** A project agent (spec 15 §2.17): its tile, a rounded square in aurora; dimmed while away or switched off. */
  | { kind: "agent"; handle: string; name?: string; src?: string | null; size?: AvatarSize; away?: boolean; className?: string };

/** A person's picture (or initial), a project's initial on its hue, or a project agent's tile. */
export function Avatar(props: AvatarProps) {
  const size = props.size ?? 20;
  if (props.kind === "project") return <ProjectAvatar slug={props.slug} name={props.name} size={PROJECT_SIZE[size]} className={props.className} />;
  if (props.kind === "agent") {
    const cls = cx("avatar-agent", `avatar-${size}`, props.away && "is-away", props.className);
    if (props.src) return <img className={cx("avatar", cls)} src={props.src} alt="" width={size} height={size} />;
    return (
      <span className={cx("avatar-fallback", cls)} aria-hidden="true">
        {props.handle.replace(/^@/, "").slice(0, 1).toUpperCase()}
      </span>
    );
  }
  if (props.src) return <img className={cx("avatar", `avatar-${size}`, props.className)} src={props.src} alt="" width={size} height={size} />;
  return (
    <span className={cx("avatar-fallback", `avatar-${size}`, props.className)} aria-hidden="true">
      {props.login.slice(0, 1).toUpperCase()}
    </span>
  );
}
