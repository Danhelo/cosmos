/**
 * The sky's twinkle (spec 19 §2.3, M1): four stars over the still starfield. Open layouts only (`data-sky="open"`,
 * lib/sky.ts), dark only, wide screens only, still while the page carries `data-reading`, and never under
 * reduced motion (motion.css).
 */
export function Sky() {
  return (
    <div className="sky" aria-hidden="true">
      <i className="sky-star sky-star-1" />
      <i className="sky-star sky-star-2" />
      <i className="sky-star sky-star-3" />
      <i className="sky-star sky-star-4" />
    </div>
  );
}
