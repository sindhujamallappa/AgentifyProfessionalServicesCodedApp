// Tab-local registry of stages currently being executed by `runStage`
// in *this* tab. Used by the UI to show the "AI running — don't refresh"
// warning, since refreshing this tab kills this tab's LLM fetch. Cross-tab
// liveness uses BroadcastChannel in src/ui/lib/stageLiveness.ts instead.

const inFlight = new Set<string>();
const target = new EventTarget();
const CHANGE = 'change';

export function markStageRunning(stageId: string): void {
  inFlight.add(stageId);
  target.dispatchEvent(new Event(CHANGE));
}

export function markStageStopped(stageId: string): void {
  inFlight.delete(stageId);
  target.dispatchEvent(new Event(CHANGE));
}

export function getInFlightStageIds(): ReadonlySet<string> {
  return inFlight;
}

export function subscribeInFlightStages(listener: () => void): () => void {
  target.addEventListener(CHANGE, listener);
  return () => target.removeEventListener(CHANGE, listener);
}
