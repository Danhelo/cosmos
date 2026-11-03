import { CopyButton } from "./CopyButton";

/** A block of text to paste somewhere (a config file, a terminal), with what it is and a Copy button. */
export function SnippetBlock({ snippet }: { snippet: { label: string; text: string } }) {
  return (
    <div className="snippet">
      <div className="snippet-head">
        <span className="snippet-label">{snippet.label}</span>
        <CopyButton text={snippet.text} label="Copy" context={snippet.label} />
      </div>
      <pre className="snippet-body">
        <code>{snippet.text}</code>
      </pre>
    </div>
  );
}
