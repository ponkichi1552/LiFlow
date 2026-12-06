import assert from 'node:assert/strict';
import { createReadStream, readFileSync, writeFileSync, openSync, closeSync, writeSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { comparableWindows, calibratedSelection, thresholds } from './calibration.mjs';

const [mode, input, output, modelPath] = process.argv.slice(2);
assert.ok(mode === 'capture' || mode === 'tune');
const includeSingle = mode === 'capture' && modelPath === '--allow-single';
assert.equal(mode === 'tune', Boolean(modelPath && !includeSingle));
const toDay = value => Date.parse(value) / 86_400_000;
const matrix = mode === 'capture' ? openSync(output + '.bin', 'wx') : null;
const weights = mode === 'capture' ? openSync(output + '.weights', 'wx') : null;
const groupSizes = mode === 'capture' ? openSync(output + '.groups', 'wx') : null;
const model = mode === 'tune' ? JSON.parse(readFileSync(modelPath, 'utf8')) : undefined;
const tallies = thresholds.map(gate => ({ gate, results: {} }));
const empty = () => ({ n: 0, old: 0, next: 0, gained: 0, lost: 0, changed: 0, daysOld: 0, daysNext: 0, maxHarm: 0 });
const matrixCounts = { rows: 0, cols: 0, groups: 0, outcomes: 0, regular: 0, activeRegular: 0 };
for await (const line of createInterface({ input: createReadStream(input) })) {
  if (!line) continue;
  const { panel, truth, forecast, cohort, profile } = JSON.parse(line);
  const actual = toDay(truth);
  assert.ok(Number.isInteger(actual));
  const error = date => date ? Math.max(0, Math.abs(toDay(date) - actual) - forecast.radius) : null;
  const original = error(forecast.date);
  const candidates = panel ? comparableWindows(panel) : [];
  matrixCounts.outcomes++;
  matrixCounts.regular += Number(cohort === 'regular');
  if (mode === 'capture') {
    if (candidates.length < (includeSingle ? 1 : 2)) continue;
    matrixCounts.cols ||= candidates[0].features.length;
    const data = Buffer.allocUnsafe(4 * (matrixCounts.cols + 1) * candidates.length);
    let at = 0;
    for (const { date, features } of candidates) {
      const next = error(date);
      const difference = Number(next === 0) - Number(original === 0);
      data.writeFloatLE(difference + .025 * Math.max(-4, Math.min(4, original - next)), at);
      at += 4;
      assert.equal(matrixCounts.cols, features.length);
      for (const value of features) {
        assert.ok(Number.isFinite(value));
        data.writeFloatLE(value, at);
        at += 4;
      }
    }
    writeSync(matrix, data);
    writeSync(groupSizes, candidates.length + '\n');
    writeSync(weights, (cohort === 'regular' ? 4 : 1) + '\n');
    matrixCounts.rows += candidates.length;
    matrixCounts.groups++;
    matrixCounts.activeRegular += Number(cohort === 'regular');
  } else {
    for (const { gate, results } of tallies) {
      const selected = calibratedSelection(candidates, model, gate);
      const next = error(selected ?? forecast.date);
      for (const key of ['all', cohort, cohort + '/' + profile, ...(panel ? [cohort + '/' + panel.scope] : [])]) {
        const tally = results[key] ??= empty();
        tally.n++;
        tally.old += Number(original === 0);
        tally.next += Number(next === 0);
        tally.gained += Number(next === 0 && original !== 0);
        tally.lost += Number(original === 0 && next !== 0);
        tally.changed += Number(Boolean(selected));
        tally.daysOld += original ?? 0;
        tally.daysNext += next ?? 0;
        if (next !== null && original !== null) tally.maxHarm = Math.max(tally.maxHarm, next - original);
      }
    }
  }
}
if (matrix !== null) {
  for (const stream of [matrix, weights, groupSizes]) closeSync(stream);
  writeFileSync(output + '.counts.json', JSON.stringify(matrixCounts) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(matrixCounts));
} else {
  const ordered = tallies.sort((a, b) => b.results.regular.next - a.results.regular.next || b.results.all.next - a.results.all.next);
  writeFileSync(output, JSON.stringify(ordered, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(ordered.slice(0, 6).map(item =>
    ({ gate: item.gate, regular: item.results.regular, all: item.results.all, inferred: item.results['regular/inferred'] }))));
}
