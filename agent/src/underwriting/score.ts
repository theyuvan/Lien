/** Credit score: 10 per on-time loan, −30 per default, + up to 30 for days active. Tiers A–D. */

export interface History {
  onTime: number;
  late: number; // repaid after due date (no points, no penalty)
  defaults: number;
  daysActive: number;
}

export function scorePoints(h: History): number {
  return 10 * h.onTime - 30 * h.defaults + Math.min(30, Math.max(0, Math.floor(h.daysActive)));
}

export function tierOf(points: number): "A" | "B" | "C" | "D" {
  if (points >= 60) return "A";
  if (points >= 30) return "B";
  if (points >= 10) return "C";
  return "D";
}
