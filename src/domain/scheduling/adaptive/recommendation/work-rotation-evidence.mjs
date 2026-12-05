export function gateShift(point, c, settled) {
  if (!point || !point.shift || point.active < c.slots || point.evidence < 4 || point.recentEvidence < .4 || point.cycles < 3.5 || point.confidence < c.conf || point.gain < c.gain || Math.abs(point.shift) > c.move) return {
    raw: 0,
    adopted: 0
  };
  const history = settled.slice(-16).filter(h => h.available).slice(-12);
  let wins = 0,
    days = 0;
  for (const row of history) {
    wins += +(row.after === 0) - +(row.before === 0);
    days += Math.min(5, row.before) - Math.min(5, row.after);
  }
  const enough = history.length >= c.wins + 1 && wins >= c.wins && days >= c.wins && (!history.length || history.at(-1).after - history.at(-1).before < 3);
  return {
    raw: point.shift,
    adopted: enough ? point.shift : 0
  };
}
