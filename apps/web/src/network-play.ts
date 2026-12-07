import { type Card, type PlayMove, type Response, type Suit } from "@crazy-eights/protocol";

export class NetworkPlay {
  private remaining: PlayMove[] = [];
  private awaiting?: number;

  get pending(): boolean {
    return this.awaiting !== undefined;
  }

  start(cards: Card[], suit: Suit | undefined, send: (move: PlayMove) => number | undefined): void {
    this.remaining = [];
    let rank: number | undefined;
    for (const card of cards) {
      if (card.rank !== rank) this.remaining.push({ type: "play", cards: [] });
      this.remaining.at(-1)!.cards.push(card.id);
      rank = card.rank;
    }
    if (suit) this.remaining.at(-1)!.suit = suit;
    this.awaiting = send(this.remaining.shift()!);
    if (!this.pending) this.reset();
  }

  acknowledge(response: Response, send: (move: PlayMove, revision: number) => number): Response {
    if (!this.pending || response.requestId !== this.awaiting) return response;
    const { view } = response;
    if (response.type !== "state" || view.result || view.turn !== view.seat || !this.remaining.length) {
      this.reset();
      return response;
    }

    const queuedCards = this.remaining.flatMap(move => move.cards);
    this.awaiting = send(this.remaining.shift()!, view.revision);
    // Keep the remaining committed cards in the staging area until their own animation.
    return { ...response, view: { ...view, queuedCards } };
  }

  reset(): void {
    this.remaining = [];
    this.awaiting = undefined;
  }
}
