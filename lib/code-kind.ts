import type { CodeKind } from "./types";

export type CodeKindFilter = "all" | CodeKind;
export const CODE_KINDS = [
  { value: "permanent_book_cover", label: "Permanent book covers" },
  { value: "event", label: "Event codes" },
] as const;

export const BOOK_LABELS = ["Both books", "Principles of Building AI Agents", "Patterns for Building AI Agents", "Agents in Production"];

export function codeKindOf(code: { codeKind?: unknown }): CodeKind {
  return code.codeKind === "permanent_book_cover" ? "permanent_book_cover" : "event";
}

export function parseCodeKindFilter(value: string | null): CodeKindFilter | null {
  if (!value || value === "all") return "all";
  return value === "event" || value === "permanent_book_cover" ? value : null;
}

export function matchesCodeKind(code: { codeKind?: unknown }, filter: CodeKindFilter): boolean {
  return filter === "all" || codeKindOf(code) === filter;
}
