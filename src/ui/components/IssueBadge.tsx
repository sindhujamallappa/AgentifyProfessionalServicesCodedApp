
import { countSectionIssues } from "@/lib/placeholders";

// Small pill next to a section title that counts `Gap:` + placeholder
// occurrences in the section's markdown. Red if any hard `Gap:` exists
// (specific value missing), amber otherwise (just "To be completed" /
// "TBD" soft signals). Clicking it jumps straight into edit mode so
// reviewers can knock gaps out without hunting for the Edit icon.

type Props = {
  text: string;
  onClick?: () => void;
  title?: string;
};

export function IssueBadge({ text, onClick, title }: Props) {
  const { gaps, placeholders, total } = countSectionIssues(text);
  if (total === 0) return null;

  const severity = gaps > 0 ? "gap" : "placeholder";
  const tooltip =
    title ??
    (gaps > 0 && placeholders > 0
      ? `${gaps} gap${gaps === 1 ? "" : "s"} · ${placeholders} placeholder${placeholders === 1 ? "" : "s"} · click to edit`
      : gaps > 0
        ? `${gaps} gap${gaps === 1 ? "" : "s"} · click to edit`
        : `${placeholders} placeholder${placeholders === 1 ? "" : "s"} · click to edit`);

  const palette =
    severity === "gap"
      ? "border-red-300 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-400/30 dark:bg-red-400/10 dark:text-red-300"
      : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200";

  const label = `Needs review · ${total}`;

  const classes = `inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider transition-colors ${palette}`;

  if (!onClick) {
    return (
      <span className={classes} title={tooltip} aria-label={tooltip}>
        <span aria-hidden>⚠</span>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={classes}
      title={tooltip}
      aria-label={tooltip}
    >
      <span aria-hidden>⚠</span>
      {label}
    </button>
  );
}
