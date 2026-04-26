type DeleteFailure = {
  id: string;
  label: string;
  message: string;
};

const pendingIds = new Set<string>();
const completedIds = new Set<string>();
const failures = new Map<string, DeleteFailure>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function markJobDeletePending(id: string) {
  pendingIds.add(id);
  failures.delete(id);
  completedIds.delete(id);
  emit();
}

export function markJobDeleteDone(id: string) {
  pendingIds.delete(id);
  completedIds.add(id);
  emit();
}

export function markJobDeleteFailed(id: string, label: string, message: string) {
  pendingIds.delete(id);
  failures.set(id, { id, label, message });
  emit();
}

export function getPendingJobDeleteIds(): Set<string> {
  return new Set(pendingIds);
}

export function consumeJobDeleteEvents(): {
  completedIds: string[];
  failures: DeleteFailure[];
} {
  const completed = Array.from(completedIds);
  const failed = Array.from(failures.values());
  if (completed.length > 0) completedIds.clear();
  if (failed.length > 0) failures.clear();
  return { completedIds: completed, failures: failed };
}

export function subscribeJobDeleteChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
