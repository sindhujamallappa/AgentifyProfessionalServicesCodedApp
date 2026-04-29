// Shared confirmation prompts so the wording stays consistent across
// every delete entry point (JobsPage row, KanbanBoard card, detail-page
// hero menu). The dialog itself is the custom <ConfirmDialog/> rendered
// by <ConfirmDialogHost/> at the App root — see components/ConfirmDialog.

import { requestConfirm } from "@/components/ConfirmDialog";

export function confirmDeleteJob(label: string): Promise<boolean> {
  return requestConfirm({
    title: "Permanently delete this run?",
    label,
    bullets: [
      "Project, stage rows, artifacts, and LLM run history (Data Service)",
      "Uploaded source file, extracted screenshots, and generated drafts (Storage Bucket)",
    ],
    footnote: "This action cannot be undone.",
    confirmLabel: "Delete run",
    cancelLabel: "Cancel",
    tone: "danger",
  });
}
