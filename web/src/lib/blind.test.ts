import { describe, expect, it } from "vitest";
import { blindReviewAction, blindReviewPath, canReviewBlind, plainClick, START_FAILED, startBlindReview } from "./blind";

describe("canReviewBlind", () => {
  it("is open while a claim is unanswered and blind review is not closed", () => {
    expect(canReviewBlind("none", 9, 0)).toBe(true);
    expect(canReviewBlind("open", 9, 8)).toBe(true);
  });

  it("is shut once closed, with every claim answered, and without claims", () => {
    expect(canReviewBlind("closed", 9, 0)).toBe(false);
    expect(canReviewBlind("none", 9, 9)).toBe(false);
    expect(canReviewBlind("none", 0, 0)).toBe(false);
  });
});

describe("startBlindReview", () => {
  const calls = () => {
    const log: string[] = [];
    return {
      log,
      deps: (fail = false) => ({
        start: async (slug: string) => {
          log.push(`start ${slug}`);
          if (fail) throw new Error("no");
        },
        open: (path: string) => log.push(`open ${path}`),
        failed: () => log.push("failed"),
      }),
    };
  };

  it("starts blind review, then opens it (at a claim when given)", async () => {
    const { log, deps } = calls();
    expect(await startBlindReview("st 1", null, deps())).toBe(true);
    expect(await startBlindReview("st", 7, deps())).toBe(true);
    expect(log).toEqual(["start st 1", "open /studies/st%201/review", "start st", "open /studies/st/review?claim=7"]);
  });

  it("opens nothing when the start fails", async () => {
    const { log, deps } = calls();
    expect(await startBlindReview("st", null, deps(true))).toBe(false);
    expect(log).toEqual(["start st", "failed"]);
  });

  it("has the fixed line for a failed start", () => {
    expect(START_FAILED).toBe("Couldn't start blind review. Try again.");
  });
});

describe("the palette's command", () => {
  it("is Review blind and runs the start, not a plain link", async () => {
    const log: string[] = [];
    const action = blindReviewAction(() => void startBlindReview("st", null, { start: async () => void log.push("start"), open: (p) => log.push(p), failed: () => log.push("failed") }));
    expect([action.id, action.label, action.to]).toEqual(["study.review", "Review blind", undefined]);
    action.run!();
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["start", "/studies/st/review"]);
  });
});

describe("plainClick and blindReviewPath", () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  it("starts in place on a plain primary click only", () => {
    expect(plainClick(click)).toBe(true);
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) expect(plainClick({ ...click, ...over })).toBe(false);
  });

  it("names the claim when given", () => {
    expect(blindReviewPath("st")).toBe("/studies/st/review");
    expect(blindReviewPath("st", 0)).toBe("/studies/st/review?claim=0");
  });
});
