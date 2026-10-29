import { Fragment } from "react";
import { CopyButton } from "./CopyButton";

/** A shell command as code that wraps only between its words (never inside `--project`), with a copy
 * button unless `copy` is false (for commands with a placeholder in them). */
export function Command({ text, copy = true }: { text: string; copy?: boolean }) {
  return (
    <span className="command">
      <code>
        {text.split(" ").map((word, i) => (
          <Fragment key={i}>
            {i ? " " : null}
            <span className="nowrap">{word}</span>
          </Fragment>
        ))}
      </code>
      {copy ? <CopyButton text={text} /> : null}
    </span>
  );
}
