export const hostedAnalysisRouting = 'northflank-modal';
export const validHostedAnalysisTicket = ticket => typeof ticket === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(ticket);

const northflankRunId = value => typeof value === 'string' && /^[A-Za-z0-9-]{1,100}$/u.test(value);
const resourceId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{1,99}$/u.test(value);
const rejectedStatuses = new Set([400, 401, 403, 404, 409, 422, 429]);

async function submit(fetchImpl, url, headers, body, responseId, validId) {
  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status: rejectedStatuses.has(response.status) ? 'rejected' : 'uncertain' };
    }
    const id = responseId(await response.json());
    if (validId(id)) return { status: 'accepted', id };
  } catch {
    // The upstream may have started the work before the transport failed.
  }
  return { status: 'uncertain' };
}

function terminalNorthflankRun(run) {
  return run?.active === 0 && run.concluded === true && ['SUCCESS', 'FAILED'].includes(run.status);
}

export function createHostedAnalysisProviders(env, fetchImpl = fetch) {
  const { APPLIANCE_CARE_NORTHFLANK_TEAM: team, APPLIANCE_CARE_NORTHFLANK_PROJECT: project,
    APPLIANCE_CARE_NORTHFLANK_JOB: job, APPLIANCE_CARE_NORTHFLANK_TOKEN: token,
    APPLIANCE_CARE_MODAL_DISPATCH_URL: modalUrl, APPLIANCE_CARE_MODAL_PROXY_KEY: modalKey,
    APPLIANCE_CARE_MODAL_PROXY_SECRET: modalSecret } = env;
  if (!resourceId(project) || !resourceId(job) || team && !resourceId(team) || !token
    || !/^https:\/\/[a-z0-9-]+\.modal\.run\/?$/u.test(modalUrl ?? '')
    || !/^wk-[a-zA-Z0-9_-]+$/u.test(modalKey ?? '') || !/^ws-[a-zA-Z0-9_-]+$/u.test(modalSecret ?? '')) {
    throw new Error('Hosted analysis provider configuration is incomplete');
  }
  const runsUrl = `https://api.northflank.com/v1${team ? `/teams/${team}` : ''}/projects/${project}/jobs/${job}/runs`;
  const northflankHeaders = { Authorization: `Bearer ${token}` };
  const modalHeaders = { 'Modal-Key': modalKey, 'Modal-Secret': modalSecret };

  async function readNorthflank(url, signal) {
    const response = await fetchImpl(url, { headers: northflankHeaders, redirect: 'error', cache: 'no-store', signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Northflank query failed');
    }
    return response.json();
  }

  return {
    northflank: {
      async availability() {
        const cursors = new Set();
        const signal = AbortSignal.timeout(8_000);
        const page = new URL(runsUrl);
        page.searchParams.set('per_page', '100');
        try {
          while (!signal.aborted) {
            const { data, pagination } = await readNorthflank(page.href, signal);
            if (!Array.isArray(data?.runs) || typeof pagination?.hasNextPage !== 'boolean') break;
            if (data.runs.some(run => run?.concluded === false || run?.active === 1 || run?.status === 'RUNNING')) return 'busy';
            if (!data.runs.every(terminalNorthflankRun)) break;
            if (!pagination.hasNextPage) return 'available';
            const { cursor } = pagination;
            if (typeof cursor !== 'string' || !/^[a-zA-Z0-9]{24}$/u.test(cursor) || cursors.has(cursor)) break;
            cursors.add(cursor);
            page.searchParams.set('cursor', cursor);
          }
        } catch {
          // Availability checks are GET requests. No worker has been submitted for this job.
        }
        return 'unavailable';
      },
      async isConcluded(id) {
        if (!northflankRunId(id)) return false;
        try {
          const body = await readNorthflank(`${runsUrl}/${id}`, AbortSignal.timeout(8_000));
          return body.data?.id === id && terminalNorthflankRun(body.data);
        } catch { return false; }
      },
      start(ticket) {
        if (!validHostedAnalysisTicket(ticket)) throw new Error('Invalid hosted dispatch ticket');
        return submit(fetchImpl, runsUrl, northflankHeaders, { runtimeEnvironment: { 'liflow-dispatch-ticket': ticket } },
          body => body.data?.id, northflankRunId);
      },
    },
    modal: {
      start(ticket) {
        if (!validHostedAnalysisTicket(ticket)) throw new Error('Invalid hosted dispatch ticket');
        return submit(fetchImpl, modalUrl, modalHeaders, { ticket }, body => body.call_id,
          id => typeof id === 'string' && /^fc-[A-Za-z0-9-]{1,100}$/u.test(id));
      },
    },
  };
}

const report = event => process.stdout.write(JSON.stringify(event) + '\n');

export async function runHostedAnalysisDispatcher({ store, northflank, modal, signal, now = Date.now, monitor = report }) {
  await store.heartbeatAnalysisDispatcher();
  const jobs = await store.listHostedAnalysisDispatches();
  if (!jobs.length || signal?.aborted) return;

  const needsNorthflank = jobs.some(job => !job.northflankRejected);
  const slot = needsNorthflank ? await store.getNorthflankAnalysisSlot() : null;
  const runConcluded = Boolean(slot?.remoteId && !slot.pastDeadline && await northflank.isConcluded(slot.remoteId));
  const canCheckAvailability = needsNorthflank && (!slot || slot.pastDeadline || slot.workerFinished || runConcluded);
  let availability = canCheckAvailability ? await northflank.availability() : 'busy';
  const recoveredJob = slot && (runConcluded || availability === 'available')
    ? await store.releaseNorthflankAnalysisSlot(slot.ticket, { runConcluded }) : null;

  async function start(dispatch, host) {
    // The durable reservation fences future dispatchers. Drain it on graceful shutdown.
    if (dispatch.deadlineAt <= now()) return 'expired';
    let result;
    try { result = await host.start(dispatch.ticket); } catch { result = { status: 'uncertain' }; }
    await store.recordHostedAnalysisSubmission(dispatch, result);
    monitor({ event: 'analysis_worker_dispatch', provider: dispatch.provider, status: result.status });
    return result.status;
  }

  const fallback = recoveredJob ? [recoveredJob] : [];
  for (const { jobId, northflankRejected, awaitingNorthflank } of jobs) {
    if (signal?.aborted) break;
    if (awaitingNorthflank) continue;
    if (!northflankRejected && availability === 'available') {
      const dispatch = await store.reserveHostedAnalysisDispatch(jobId, 'northflank');
      if (!dispatch) continue;
      if (dispatch !== 'busy') {
        const status = await start(dispatch, northflank);
        availability = status === 'rejected' ? 'unavailable' : 'busy';
        if (status !== 'rejected') continue;
      } else availability = 'busy';
    }
    fallback.push(jobId);
  }
  if (signal?.aborted) return;
  const outcomes = await Promise.allSettled(fallback.map(async jobId => {
    const dispatch = await store.reserveHostedAnalysisDispatch(jobId, 'modal');
    if (dispatch) await start(dispatch, modal);
  }));
  if (outcomes.some(outcome => outcome.status === 'rejected')) throw new Error('Modal dispatch state unavailable');
}
