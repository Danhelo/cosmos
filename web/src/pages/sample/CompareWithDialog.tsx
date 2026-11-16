import { useSearchParams } from "react-router-dom";
import type { SampleDetail } from "../../api";
import { Dialog } from "../../components/ui";
import { defaultBranch } from "../../lib/tree";
import { CompareChoices } from "./CompareWith";

/** "Compare with…" from the sample's ⋯ menu and the palette: the branch being read (else the adopted one) against
 * another sample, in a dialog. Focus goes back to what opened it when it closes. */
export function CompareWithDialog({ sample, open, onClose }: { sample: SampleDetail; open: boolean; onClose: () => void }) {
  const [params] = useSearchParams();
  const branch = params.get("branch") ?? defaultBranch(sample.branches) ?? null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <>
          Compare <span className="mono">{branch ?? "this transcript"}</span> with
        </>
      }
      size={480}
      className="compare-with-dialog"
    >
      <CompareChoices sample={sample} self={{ sample: sample.id, branch }} close={onClose} />
    </Dialog>
  );
}
