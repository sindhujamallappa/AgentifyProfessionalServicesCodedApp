export const DELETED_SECTION_MARKER = '<!-- agentify:section-deleted -->';

export function isDeletedSectionValue(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === DELETED_SECTION_MARKER;
}
