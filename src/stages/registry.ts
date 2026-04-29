import { normalizeStageKind, type StageDefinition, type StageKind } from './types';

const registry = new Map<StageKind, StageDefinition>();

export function registerStage(def: StageDefinition): void {
  registry.set(def.kind, def);
}

export function getStageDefinition(kind: StageKind): StageDefinition | undefined {
  return registry.get(kind) ?? registry.get(normalizeStageKind(kind) ?? kind);
}
