import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

const [repoArg, output] = process.argv.slice(2);
const root = pathToFileURL(resolve(repoArg) + '/');
const file = path => new URL(path, root);
const git = (...args) => execFileSync('git', ['-C', repoArg, ...args], { encoding: 'utf8' }).trim();
const revision = git('rev-parse','HEAD');
assert.equal(git('status','--porcelain','--untracked-files=no'),'');
await import(file('tests/helpers/typescript-loader.mjs'));
const instrumented = file('src/platform/storage/adaptive-personal-chores.ts').href;
const timer = Symbol.for('liflow-local-benchmark');
registerHooks({
  load(url, context, next) {
    if (url !== instrumented) return next(url, context);
    const raw = readFileSync(new URL(url),'utf8');
    const start = '  const state = replayAdaptiveHistory({ ...history, fingerprint, capture:';
    const end = /^    forRoundId: operationId => roundIdFor.*createdAt: planning.now \} \}\);$/m;
    const publish = /^  const next = await publishInside\(database, choreId, state, current, planning, operation.type, fingerprint, restoreNonPeriodicRoundId, undoPlan\);$/m;
    assert.equal(raw.split(start).length, 2);
    assert.match(raw,end);
    assert.match(raw,publish);
    const append = `  const timer = globalThis[Symbol.for('liflow-local-benchmark')];\n`;
    const source = raw.replace(start, append+'  const started = performance.now();\n'+start)
      .replace(end, match => match+'\n  if (timer) timer.history += performance.now() - started;')
      .replace(publish, match => '  const writing = performance.now();\n'+match+'\n  if (timer) timer.publish += performance.now() - writing;');
    return {format:'module-typescript',source,shortCircuit:true};
  },
});
const repo = await import(file('src/platform/storage/repository.ts'));
const storage = await import(file('src/platform/storage/adaptive-personal-chores.ts'));
const {createDatabase} = await import(file('tests/helpers/sqlite.mjs'));
const stamp = date => Date.parse(date+'T01:00:00Z');
const toDate = t => new Date(t).toISOString().slice(0,10);
const utcDay = 86400000;
const cohorts = [[1, 9], [10, 29], [30, 59], [60, 89], [90, 119]];
const measures = Object.fromEntries(cohorts.map(([low,high]) => [low+'–'+high,{replay:[], publish:[], save:[]}]));
const snapshots=[];
const runs=[];
for(const family of ['weekly','changed-cycle']) {
  for(let attempt=0;attempt<2;attempt++) await test(family+'-'+attempt,async t=>{
    const folder=mkdtempSync(join(tmpdir(),'liflow-timed-sqlite-'));
    const {database,connection}=createDatabase(join(folder,'bench.sqlite'));
    t.after(()=>{connection.close();rmSync(folder,{recursive:true,force:true});});
    let clock=stamp('2023-01-04')+attempt*utcDay;
    t.mock.timers.enable({apis:['Date'],now:clock});
    await repo.initializeLocalDatabase(database);
    const catalog=await repo.loadPlannerSnapshot(database,toDate(clock));
    const selected=catalog.chores.find(chore=>chore.personalRecipeId && chore.frequencyDaysByMode.balanced===7
      && !chore.weatherSensitive && chore.estimatedMinutes>0 && !chore.requiresCycleSelection
      && chore.personalSchedulingKind!=='seasonal');
    assert.ok(selected);
    const nearby=catalog.chores.filter(chore=>chore.personalRecipeId && !chore.weatherSensitive && !chore.requiresCycleSelection
      && chore.personalSchedulingKind!=='seasonal' && chore.id!==selected.id && chore.estimatedMinutes>0).slice(0,11);
    await repo.completeFirstSetup(database,{frequencyMode:'balanced',restDays:[6,7],enabledChoreIds:[selected,...nearby].map(chore=>chore.id),previousDates:{},weatherLocation:null});
    let recorded=0;
    for(let index=0;index<=119;index++) {
      const gaps = family === 'weekly' ? [7,7,7,7,6,8] : index<32 ? [7,7,7,7] : [14,14,14,13,15,14];
      if (index) clock+=gaps[(index+attempt)%gaps.length]*utcDay;
      t.mock.timers.setTime(clock);
      const phases={history:0,publish:0};
      globalThis[timer]=phases;
      const before=performance.now();
      const receipt=await repo.recordPersonalChore(database,selected.id,toDate(clock));
      const elapsed=performance.now()-before;
      delete globalThis[timer];
      assert.ok(receipt);
      if (phases.history > 0) recorded++;
      if (index>=1) {
        assert.ok(phases.history>0 && phases.publish>0,'normal completion must replay history and save a plan');
        const [low,high]=cohorts.find(([l,h])=>index>=l&&index<=h);
        const row=measures[low+'–'+high];
        row.replay.push(phases.history);
        row.publish.push(phases.publish);
        row.save.push(elapsed);
      }
    }
    const current=await storage.readAdaptivePersonalInside(database,selected.id);
    assert.ok(current.plan);
    assert.equal(current.state.validUnitCount,120);
    const today=toDate(clock);
    for(let iteration=0;iteration<12;iteration++){
      const start=performance.now();
      const snapshot=await repo.loadPlannerSnapshot(database,today);
      if(iteration>=2)snapshots.push(performance.now()-start);
      assert.equal(snapshot.scheduleEntries.filter(entry=>entry.choreId===selected.id).length,1);
    }
    runs.push({family,attempt,recorded,model:current.state.model.method,choresInUse:nearby.length+1,
      journalMode:connection.prepare('PRAGMA journal_mode').get().journal_mode});
  });
}
function summarize(samples) {
  const sorted=[...samples].sort((a,b)=>a-b);
  const value=p=>Number(sorted[Math.ceil(p*sorted.length)-1].toFixed(3));
  return {count:sorted.length,medianMs:value(.5),p95Ms:value(.95),maximumMs:value(1)};
}
const result={revision,node:process.version,runs,metrics:Object.fromEntries(Object.entries(measures).map(([key,samples])=>
  [key,Object.fromEntries(Object.entries(samples).map(([name,values])=>[name,summarize(values)]))])),warmSnapshot:summarize(snapshots)};
assert.equal(result.runs.length,4);
writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
