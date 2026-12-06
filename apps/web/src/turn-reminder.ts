import type { TableView } from "@crazy-eights/protocol";

export type TurnReminderSide = "player" | "opponent";

export function turnReminderSide(view: TableView | undefined, ready: boolean): TurnReminderSide | undefined {
  if (!ready || !view || view.result || view.turn === null) return;
  if (view.turn !== view.seat) return "opponent";
  return view.legalLeads.length ? "player" : undefined;
}
