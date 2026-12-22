// The invoice editor's recipient and event pickers: their shared shapes.
// Outside the "use server" module, which may export async functions only.

export type PickerKind = "recipient" | "event";

export interface PickerOption {
  /** The submitted value: `company:<id>`, `contact:<id>`, or an event id. */
  value: string;
  name: string;
}

export interface PickerGroup {
  /** The optgroup heading, or null for a flat list. */
  label: string | null;
  options: readonly PickerOption[];
  /** More records exist than these. */
  more: boolean;
}

export type PickerSearchResult =
  | { outcome: "results"; groups: PickerGroup[] }
  | { outcome: "rate_limited"; retryAfterSeconds: number }
  | { outcome: "unavailable" };
