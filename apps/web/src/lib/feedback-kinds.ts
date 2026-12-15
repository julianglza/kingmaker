/** What can be sent from the app, shared by the forms and the server that checks them. */

export type FeedbackKind = "source" | "feedback" | "feature" | "bug";
export type SourceType = "x" | "youtube" | "newsletter" | "wallet" | "other";

export const FEEDBACK_KINDS: FeedbackKind[] = ["source", "feedback", "feature", "bug"];
export const SOURCE_TYPES: SourceType[] = ["x", "youtube", "newsletter", "wallet", "other"];

export const SOURCE_LABEL: Record<SourceType, string> = {
  x: "X account",
  youtube: "YouTube show",
  newsletter: "Newsletter",
  wallet: "Hyperliquid wallet",
  other: "Other",
};

export const KIND_LABEL: Record<FeedbackKind, string> = {
  source: "Source",
  feedback: "Feedback",
  feature: "Feature",
  bug: "Bug",
};

/** Longest note kept; the form counts down to it. */
export const MAX_BODY = 2000;
/** Longest handle, address or link kept for a source. */
export const MAX_TARGET = 300;
