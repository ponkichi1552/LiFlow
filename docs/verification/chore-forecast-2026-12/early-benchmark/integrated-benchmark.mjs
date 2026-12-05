import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';

const [repo, inputs, split, casesPerPattern, output, jobsArgument = '5'] = process.argv.slice(2);
const n = Number(casesPerPattern);
const startSeed = split === 'published' ? 2_101_043 : split === 'development' ? 3_009 : split === 'fresh' ? 4_901_099 : 3_701_611;
const importPath = path => import(pathToFileURL(path).href);
if (!process.env.LIFLOW_BENCHMARK_UNCACHED) {
  registerHooks({ load(url, context, next) {
    if (!url.endsWith('/scheduling/local-date.ts') && !url.endsWith('/scheduling/zoned-clock.ts')) return next(url, context);
    let definition = readFileSync(new URL(url),'utf8');
    if (url.endsWith('/local-date.ts')) {
      definition = definition.replace('export function parseLocalDate(value: LocalDate): Date {','function validateLocalDate(value: LocalDate): Date {');
      definition = definition.replace('  return (parseLocalDate(through).getTime() - parseLocalDate(from).getTime())',
        '  return (cachedCivilTime(through) - cachedCivilTime(from))');
      definition += `
const benchmarkCivilTimes = new Map<LocalDate, number>();
function cachedCivilTime(date: LocalDate): number {
  let time = benchmarkCivilTimes.get(date);
  if (time === undefined) {
    time = validateLocalDate(date).getTime();
    benchmarkCivilTimes.set(date, time);
  }
  return time;
}
export function parseLocalDate(date: LocalDate): Date { return new Date(cachedCivilTime(date)); }
`;
    } else {
      definition = definition.replace('export function pinnedClockAt(', 'function uncachedPinnedClockAt(');
      definition += `
const benchmarkZonedClock = new Map<string, { date: LocalDate; minute: number }>();
export function pinnedClockAt(input: Date | number, zone: string) {
  const key = JSON.stringify([+input, zone]);
  const hit = benchmarkZonedClock.get(key);
  if (hit) return { ...hit };
  const result = uncachedPinnedClockAt(input, zone);
  benchmarkZonedClock.set(key, result);
  return { ...result };
}
`;
    }
    return {format:'module',source:stripTypeScriptTypes(definition),shortCircuit:true};
  } });
}
const importSource = path => importPath(resolve(repo, path));
const { replayAdaptiveHistory } = await importSource('src/domain/scheduling/adaptive/history.ts');
const { adaptiveWindowRadius } = await importSource('src/domain/scheduling/adaptive/models.ts');
const { personalAdaptiveNextIntervalDays } = await importSource('src/domain/scheduling/adaptive/personal-models.ts');
const { addDays, daysBetween, weekdayOf } = await importSource('src/domain/scheduling/local-date.ts');
const files = process.env.LIFLOW_EXTRA_CASES ? [process.env.LIFLOW_EXTRA_CASES]
  : ['persona-routines.mjs','persona-constraints.mjs'].map(file => resolve(inputs, file));
const source = (await Promise.all(files.map(importPath))).flatMap(file => file.scenarios);
const fingerprints = new Map();
function fingerprint(value) {
  const input = JSON.stringify(value);
  if (process.env.LIFLOW_BENCHMARK_UNCACHED) return createHash('sha256').update(input).digest('hex');
  const previous = fingerprints.get(input);
  if (previous !== undefined) return previous;
  const hash = createHash('sha256').update(input).digest('hex');
  fingerprints.set(input, hash);
  return hash;
}


const splitSeed = {development: 3_009, independent: 11_013_507, fresh: 4_901_099, published: 2_101_043}[split];
assert(splitSeed);
const stable = new Set('weekend-weekly alternating-weeks twice-weekly workday-evenings four-on-four-off late-month-date-clamped last-weekday-of-month ordinal-weekend-of-month twice-monthly weekly-frequency-change weekday-phase-change monthly-date-change late-weekly-keep-phase late-weekly-reset-phase school-term-weekdays'.split(' '));
const outside = new Set('constraint-shared-personal-log constraint-shared-handover constraint-shared-partial-work constraint-fixed-collection-day constraint-fixed-manual-interval constraint-cooling-season'.split(' '));
const counters = () => ({n:0, baseHits:0, hits:0, ownHits:0, baseDays:0, days:0, ownDays:0, helps:0, hurts:0, moved:0, maxHarm:0});
function loss(base, actual, radius) {
  return Math.max(0, Math.abs(daysBetween(base, actual)) - radius);
}
function runHistory(journal, policy, actual, eventIndex, regular) {
  const previous = journal.issued;
  if (policy.fixedDays !== null) {
    const date = addDays(actual, policy.fixedDays);
    return {date, radius:adaptiveWindowRadius(policy.fixedDays), ruleDate:date};
  }
  const index = eventIndex+1;
  const event = { operationId:'op-'+index, sequence:index, recordedAt:actual+'T12:00:00.000Z', type:'complete',
    completionId:'completion-'+index, roundId:'round-'+index, localDate:actual, timeZone:'Asia/Tokyo', origin:'personal', mode:'balanced', initialDays:policy.initialDays.balanced, cadenceChange:1,
    ...(regular ? {regularity:1} : {}),
    ...(previous && ['weekly','monthEnd'].includes(journal.forecasts.at(-1)?.adoptedMethod) ? {ruleDate:previous.ruleDate} : {}),
    ...(previous && previous.radius===0 && previous.date !== previous.ruleDate ? {displayedDate:previous.date} : {}),
    displayedWindow:previous?.radius ? {revision:journal.forecasts.at(-1).id,from:addDays(previous.date,-previous.radius),through:addDays(previous.date,previous.radius)} : null };
  journal.events.push(event);
  const state = replayAdaptiveHistory({policy, events:journal.events, forecasts:journal.forecasts, fingerprint,
    capture:{afterOperationId:event.operationId,createdAt:event.recordedAt,forRoundId:'round-'+(index+1)}});
  const prior = state.forecast;
  assert(prior);
  journal.forecasts.push(prior);
  const ruleDate = prior.dates[prior.adoptedMethod];
  return {date:state.regularBaseDate ?? ruleDate, radius:adaptiveWindowRadius(personalAdaptiveNextIntervalDays(state.model, actual)), ruleDate};
}
function compareScenario(scenario) {
  const metrics=counters();
  const worsened=[];
  for(let i=0;i<n;i++){
    fingerprints.clear();
    const {days,context} = scenario.generate(splitSeed+77*i);
    const init = scenario.initialDays;
    const policy = {choreId:'synthetic-'+scenario.id, kind:'personal',mode:'balanced',
      initialDays:{frequent:Math.max(1,init-2),balanced:init,relaxed:init+4},enabled:true,fixedDays:context?.manualIntervalDays ?? null,version:'synthetic-v1'};
    const base = {events:[],forecasts:[],issued:null}, trial = {events:[],forecasts:[],issued:null};
    for(const [step,actual] of days.entries()) {
      if(base.issued) {
        const before = loss(base.issued.date,actual,base.issued.radius);
        const after = loss(trial.issued.date,actual,base.issued.radius);
        const own = loss(trial.issued.date,actual,trial.issued.radius);
        metrics.n++; metrics.baseHits+=+(before===0); metrics.hits+=+(after===0); metrics.ownHits+=+(own===0);
        metrics.baseDays+=before; metrics.days+=after; metrics.ownDays+=own;
        metrics.helps+=+(after<before); metrics.hurts+=+(after>before); metrics.moved+=+(trial.issued.date!==trial.issued.ruleDate);
        metrics.maxHarm=Math.max(metrics.maxHarm,after-before);
        if(after-before>3 && (worsened.length<8 || after-before>worsened.at(-1).harm)){
          worsened.push({i, step, actual, base:base.issued, trial:trial.issued, harm:after-before, previous:days.slice(Math.max(0,step-9),step)});
          worsened.sort((a,b)=>b.harm-a.harm); worsened.length=Math.min(worsened.length,8);
        }
      }
      if(step+1===days.length) break;
      base.issued=runHistory(base,policy,actual,step,false);
      trial.issued=runHistory(trial,policy,actual,step,!outside.has(scenario.id));
    }
  }
  return {id:scenario.id, metrics, worsened};
}
if (isMainThread) {
  const workers=Number(jobsArgument);
  const start=Date.now();
  const all=(await Promise.all(Array.from({length:workers},(_,i)=>new Promise((done,fail)=>{
    const worker=new Worker(new URL(import.meta.url),{argv:process.argv.slice(2),workerData:source.filter((_,j)=>j%workers===i).map(s=>s.id)});
    worker.on('message',x=>{if(x.result)done(x.result);else process.stderr.write(x.id+'\n');});
    worker.on('error',fail); worker.on('exit',status=>{if(status)fail(new Error('worker '+status));});
  })))).flat();
  const aggregate=rows=>rows.reduce((total,row)=>{
    for(const key in total) total[key]=key==='maxHarm'?Math.max(total[key],row.metrics[key]):total[key]+row.metrics[key];
    return total;
  },counters());
  const result={split,splitSeed,n,timeMs:Date.now()-start,overall:aggregate(all),stable:aggregate(all.filter(row=>stable.has(row.id))),all};
  await writeFile(output,JSON.stringify(result,null,2)+'\n');
} else {
  const result=[];
  for(const scenario of source.filter(s=>workerData.includes(s.id))){
    result.push(compareScenario(scenario));
    parentPort.postMessage({id:scenario.id});
  }
  parentPort.postMessage({result});
}
