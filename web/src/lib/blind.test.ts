import { describe, expect, it } from "vitest";
import { ApiError, type StudyReveal } from "../api";
import { mockRequest } from "../mock/server";
import { resetStudyMock, STUDY } from "../mock/studies";
import { blindReviewAction, blindReviewPath, canReviewBlind, plainClick, queueStartingBlind, START_FAILED, StartFailed, startBlindReview, veiledAnswer } from "./blind";

describe("veiledAnswer", () => {
  it("is a 409 that gives veiled as its reason", () => {
    expect(veiledAnswer(new ApiError(409, "shown after you see the study", { detail: "shown after you see the study", reason: "veiled" }))).toBe(true);
  });
  it("is no other answer", () => {
    expect(veiledAnswer(new ApiError(409, "a conflict", { detail: "a conflict" }))).toBe(false);
    expect(veiledAnswer(new ApiError(404, "not found", { detail: "not found", reason: "veiled" }))).toBe(false);
    expect(veiledAnswer(new ApiError(409, "veiled"))).toBe(false);
    expect(veiledAnswer(new Error("offline"))).toBe(false);
    expect(veiledAnswer(undefined)).toBe(false);
  });
  it("is what the mock's write-up answers once blind review has started", async () => {
    resetStudyMock();
    await mockRequest("POST", `/api/studies/${STUDY}/blind`);
    await expect(mockRequest("GET", `/api/studies/${STUDY}/writeup`)).rejects.toSatisfy(veiledAnswer);
    resetStudyMock();
  });
});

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

describe("queueStartingBlind (the review page opened directly)", () => {
  type Q = { blind: "none" | "open" | "closed"; claims: number[] };
  const deps = (first: Q, fail = false) => {
    const log: string[] = [];
    let reads = 0;
    return {
      log,
      deps: {
        read: async (slug: string) => {
          log.push(`read ${slug}`);
          return reads++ === 0 ? first : { ...first, blind: "open" as const };
        },
        start: async (slug: string) => {
          log.push(`start ${slug}`);
          if (fail) throw new Error("no");
        },
      },
    };
  };

  it("starts blind review once and reads the queue again when it was never started", async () => {
    const { log, deps: d } = deps({ blind: "none", claims: [1, 2] });
    expect((await queueStartingBlind("st", d)).blind).toBe("open");
    expect(log).toEqual(["read st", "start st", "read st"]);
  });

  it("starts nothing while open, once closed, or with every claim answered", async () => {
    for (const first of [{ blind: "open", claims: [1] }, { blind: "closed", claims: [1] }, { blind: "none", claims: [] }] as Q[]) {
      const { log, deps: d } = deps(first);
      expect(await queueStartingBlind("st", d)).toBe(first);
      expect(log).toEqual(["read st"]);
    }
  });

  it("starts nothing for a page left before its first read came back", async () => {
    const first: Q = { blind: "none", claims: [1, 2] };
    const { log, deps: d } = deps(first);
    expect(await queueStartingBlind("st", { ...d, wanted: () => false })).toBe(first);
    expect(log).toEqual(["read st"]);
    const again = deps(first);
    expect((await queueStartingBlind("st", { ...again.deps, wanted: () => true })).blind).toBe("open");
    expect(again.log).toEqual(["read st", "start st", "read st"]);
  });

  it("throws StartFailed when the start fails", async () => {
    const { log, deps: d } = deps({ blind: "none", claims: [1] }, true);
    await expect(queueStartingBlind("st", d)).rejects.toBeInstanceOf(StartFailed);
    expect(log).toEqual(["read st", "start st"]);
  });
});

describe("the mock's reveal, as the server's", () => {
  it("writes nothing and answers null when blind review never started", async () => {
    resetStudyMock();
    const r = await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`);
    expect(r).toMatchObject({ seen: true, blind: "none", revealed_at: null, via: null });
  });

  it("records a reveal that closes an open blind review", async () => {
    resetStudyMock({ blind: true });
    const r = await mockRequest<StudyReveal>("POST", `/api/studies/${STUDY}/reveal`);
    resetStudyMock();
    expect(r).toMatchObject({ seen: true, blind: "closed", via: "chose" });
    expect(r.revealed_at).toEqual(expect.any(String));
  });
});
