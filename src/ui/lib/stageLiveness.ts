// Liveness probe over BroadcastChannel. `runStage` in src/stages/engine.ts
// listens on the same channel and replies `i-run` if it is currently
// executing the requested stageId. A 1.5s silence implies no live tab is
// running it — i.e., the stage row's `running` status is stale because
// the original tab refreshed/closed mid-LLM-call.

const CHANNEL_NAME = 'agentify-stage-runs';
const TIMEOUT_MS = 1500;

export async function pingStageLive(stageId: string): Promise<boolean> {
  // Fail open on browsers without BroadcastChannel — better to miss an
  // orphan than to spam users with false-positive banners.
  if (typeof BroadcastChannel === 'undefined') return true;
  return new Promise<boolean>((resolve) => {
    const bc = new BroadcastChannel(CHANNEL_NAME);
    let done = false;
    const cleanup = () => {
      bc.removeEventListener('message', onMessage);
      bc.close();
    };
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; stageId?: string } | null;
      if (msg?.type === 'i-run' && msg.stageId === stageId && !done) {
        done = true;
        cleanup();
        resolve(true);
      }
    };
    bc.addEventListener('message', onMessage);
    bc.postMessage({ type: 'who-runs', stageId });
    setTimeout(() => {
      if (!done) {
        done = true;
        cleanup();
        resolve(false);
      }
    }, TIMEOUT_MS);
  });
}
