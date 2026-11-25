import { describe, expect, it } from "vitest";
import type { MessageRule } from "microsoft-graph";
import { blockedSenders, cleanPhrases, describeRule, draftHasAction, draftHasCondition, hasUnsupported, missingFolders, senderRule, toDraft, toPredicatesDraft, toRule, unsupportedParts, validSizeRange } from "../rules";

const t = (k: string, o?: Record<string, string>) => k.replace(/\{\{(\w+)\}\}/g, (_, n) => o?.[n] ?? "");

const outlookRule: MessageRule = {
  id: "r1",
  displayName: "Spam",
  sequence: 3,
  isEnabled: true,
  conditions: { isEncrypted: true, fromAddresses: [{ emailAddress: { address: "a@x.com", name: "A" } }], sensitivity: undefined },
  actions: { redirectTo: [{ emailAddress: { address: "b@x.com", name: "B" } }], delete: true, stopProcessingRules: true },
  exceptions: { subjectContains: ["keep"], categories: ["Work"] },
};

describe("rule editor payload", () => {
  it("stops processing more rules by default for a new rule only", () => {
    expect(toDraft().stopProcessingRules).toBe(true);
    const forwarding: MessageRule = { id: "f", displayName: "Forwarding", sequence: 1, isEnabled: true, conditions: {}, actions: { redirectTo: [{ emailAddress: { address: "b@x.com", name: "B" } }] } };
    const draft = toDraft(forwarding);
    expect(draft.stopProcessingRules).toBe(false);
    expect(toRule({ ...draft, displayName: "Renamed" }, 1, forwarding).actions?.stopProcessingRules).toBe(false);
    expect(toDraft({ ...forwarding, actions: { ...forwarding.actions, stopProcessingRules: null as any } }).stopProcessingRules).toBe(false);
    expect(toDraft(outlookRule).stopProcessingRules).toBe(true);
  });

  it("keeps conditions, exceptions and actions the editor doesn't manage", () => {
    const draft = toDraft(outlookRule);
    draft.conditions.subjectContains = ["offer"];
    const rule = toRule(draft, 3, outlookRule);
    expect(rule.conditions).toEqual({
      isEncrypted: true,
      fromAddresses: [{ emailAddress: { address: "a@x.com", name: "A" } }],
      subjectContains: ["offer"],
    });
    expect(rule.actions).toEqual({ redirectTo: [{ emailAddress: { address: "b@x.com", name: "B" } }], delete: true, stopProcessingRules: true });
    expect(rule.exceptions).toEqual({ subjectContains: ["keep"], categories: ["Work"] });
  });

  it("lets the editor remove managed fields", () => {
    const draft = { ...toDraft(outlookRule), deleteMessage: false, redirectTo: [] };
    draft.conditions.fromAddresses = [];
    const rule = toRule(draft, 3, outlookRule);
    expect(rule.conditions).toEqual({ isEncrypted: true });
    expect(rule.actions).toEqual({ stopProcessingRules: true });
  });

  it("does not split phrases that contain commas", () => {
    const original: MessageRule = { id: "r2", conditions: { subjectContains: ["Invoice, final", "Offer"] }, actions: { markAsRead: true } };
    const draft = toDraft(original);
    expect(draft.conditions.subjectContains).toEqual(["Invoice, final", "Offer"]);
    expect(toRule({ ...draft, displayName: "Renamed" }, 1, original).conditions).toEqual({ subjectContains: ["Invoice, final", "Offer"] });
    expect(cleanPhrases([" a, b ", "", "a, b", "c"])).toEqual(["a, b", "c"]);
  });

  it("writes the extended conditions", () => {
    const draft = toDraft();
    draft.conditions = {
      ...draft.conditions,
      sentToAddresses: [{ emailAddress: { address: "list@x.com" } }],
      recipientContains: ["team"], headerContains: ["X-Spam: yes"], bodyOrSubjectContains: ["sale"],
      sentCcMe: true, notSentToMe: true, isMeetingRequest: true,
      sensitivity: "private", messageActionFlag: "any", sizeMin: "100", sizeMax: "",
    };
    expect(toRule({ ...draft, permanentDelete: true }, 1)).toEqual({
      displayName: "", sequence: 1, isEnabled: true,
      conditions: {
        sentToAddresses: [{ emailAddress: { address: "list@x.com", name: "list@x.com" } }],
        recipientContains: ["team"], bodyOrSubjectContains: ["sale"], headerContains: ["X-Spam: yes"],
        sentCcMe: true, notSentToMe: true, isMeetingRequest: true,
        sensitivity: "private", messageActionFlag: "any", withinSizeRange: { minimumSize: 100 },
      },
      actions: { stopProcessingRules: true, permanentDelete: true },
    });
  });

  it("reads the size range back and validates it", () => {
    const draft = toPredicatesDraft({ withinSizeRange: { minimumSize: 10, maximumSize: 500 }, messageActionFlag: "followUp" });
    expect(draft).toMatchObject({ sizeMin: "10", sizeMax: "500", messageActionFlag: "followUp" });
    expect(validSizeRange(draft)).toBe(true);
    expect(validSizeRange({ ...draft, sizeMax: "5" })).toBe(false);
    expect(validSizeRange({ ...draft, sizeMax: "" })).toBe(true);
  });

  it("sends exceptions only when there are some, or to clear existing ones", () => {
    expect(toRule(toDraft(), 1)).not.toHaveProperty("exceptions");
    const draft = toDraft();
    draft.exceptions.senderContains = ["boss"];
    expect(toRule(draft, 1).exceptions).toEqual({ senderContains: ["boss"] });
    const original: MessageRule = { exceptions: { sentToMe: true }, actions: { markAsRead: true } };
    expect(toRule({ ...toDraft(original), exceptions: toPredicatesDraft() }, 1, original).exceptions).toEqual({});
  });

  it("knows whether a rule has conditions and actions", () => {
    const draft = { ...toDraft(outlookRule), deleteMessage: false, redirectTo: [] };
    expect(draftHasAction(draft, outlookRule)).toBe(false);
    expect(draftHasAction({ ...draft, forwardAsAttachmentTo: [{ emailAddress: { address: "c@x.com" } }] })).toBe(true);
    expect(draftHasCondition(toDraft())).toBe(false);
    expect(draftHasCondition(toDraft(outlookRule), outlookRule)).toBe(true);
  });

  it("lists unsupported parts", () => {
    const parts = unsupportedParts(outlookRule, k => `<${k}>`);
    expect(parts).toEqual({ conditions: ["<is encrypted>"], actions: [], exceptions: ["<has a category>"] });
    expect(unsupportedParts({ conditions: { someNewPredicate: true } as never }, t).conditions).toEqual(["some new predicate"]);
    expect(hasUnsupported(parts)).toBe(true);
    expect(hasUnsupported(unsupportedParts({ conditions: { sentToMe: true }, actions: { markAsRead: true }, exceptions: { headerContains: ["x"] } }, t))).toBe(false);
  });

  it("describes conditions, actions and exceptions", () => {
    expect(describeRule(outlookRule, () => "", t)).toBe("from A · is encrypted → redirect to b@x.com, delete (except if subject contains keep · has a category)");
    expect(describeRule({ actions: { permanentDelete: true }, conditions: { withinSizeRange: { minimumSize: 5 }, sentOnlyToMe: true } }, () => "", t))
      .toBe("sent only to me · at least 5 KB → delete permanently");
  });

  it("translates importance and sensitivity values", () => {
    const de = (k: string, o?: Record<string, string>) => t(({ High: "Hoch", Low: "Niedrig", Private: "Privat" } as Record<string, string>)[k] || k, o);
    expect(describeRule({ conditions: { importance: "high", sensitivity: "private" }, actions: { markImportance: "low" } }, () => "", de))
      .toBe("importance is Hoch · sensitivity is Privat → mark importance Niedrig");
  });

  it("finds targets that are not among the folders", () => {
    const known = new Set(["inbox", "archive"]);
    expect(missingFolders({ actions: { moveToFolder: "archive", copyToFolder: "gone" } }, known)).toEqual(["gone"]);
    expect(missingFolders({ actions: { moveToFolder: "inbox" } }, known)).toEqual([]);
    expect(missingFolders({ actions: { markAsRead: true } }, known)).toEqual([]);
  });
});

describe("blocked senders", () => {
  const block = (id: string, address: string): MessageRule => ({ ...senderRule(address, "junk", `Block ${address}`), id });

  it("lists the senders of rules that only move to Junk Email", () => {
    const rules: MessageRule[] = [
      block("r1", "spam@x.com"),
      { ...block("r2", "b@x.com"), conditions: { senderContains: ["b@x.com", "a@x.com"] } },
      { ...senderRule("news@x.com", "folder", "Move"), id: "r3" },
      { ...block("r4", "c@x.com"), conditions: { senderContains: ["c@x.com"], subjectContains: ["offer"] } },
      { ...block("r5", "d@x.com"), actions: { moveToFolder: "junk", markAsRead: true } },
      { ...block("r6", "e@x.com"), exceptions: { hasAttachments: true } },
    ];
    expect(blockedSenders(rules, "junk").map(b => [b.address, b.rule.id])).toEqual([["a@x.com", "r2"], ["b@x.com", "r2"], ["spam@x.com", "r1"]]);
  });

  it("knows none before the Junk Email folder is known", () => {
    expect(blockedSenders([block("r1", "spam@x.com")], undefined)).toEqual([]);
  });
});
