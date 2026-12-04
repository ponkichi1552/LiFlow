import { longRotationPoint } from './work-rotation.mjs';
import { gateShift } from './work-rotation-evidence.mjs';
const configuration = Object.freeze({
  slots: 2,
  wins: 2,
  move: 4,
  conf: .40,
  gain: .11
});
const isoOffset = (date, offset) => new Date(Date.parse(date) + 86_400_000 * offset).toISOString().slice(0, 10);

/** Decorate the existing app recommender. Only already-issued comparative forecasts can count as evidence. */
export function withDutyCalendar(ordinaryRecommendation) {
  return input => {
    const ordinary = ordinaryRecommendation(input);
    const estimate = longRotationPoint(input.dates, ordinary.date, input.radius);
    const evidence = input.scores.map(score => ({
      before: score.dutyPreviousRecommendation,
      after: score.dutyPositionCalendar,
      available: score.dutyPreviousRecommendation !== undefined && score.dutyPositionCalendar !== undefined
    }));
    const proposal = gateShift(estimate, configuration, evidence);
    if (!proposal.raw) return ordinary;
    const alternative = isoOffset(ordinary.date, proposal.raw);
    return {
      date: proposal.adopted ? alternative : ordinary.date,
      ...(proposal.adopted || !ordinary.selectEvidenceDate ? {} : { selectEvidenceDate: ordinary.selectEvidenceDate }),
      alternatives: {
        ...ordinary.alternatives,
        dutyPreviousRecommendation: ordinary.date,
        dutyPositionCalendar: alternative
      }
    };
  };
}
