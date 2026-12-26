import { useId, useState, type ReactNode } from "react";
import { chatEntryBodyPaddingClasses, chatEntryPaddingClasses } from "../shell/shell-primitives";

// Standard collapsible section for content nested inside a chat bubble.
//
// Borderless by design — the parent bubble provides the visual boundary, and
// padding comes from the parent bubble. This component only adds a toggle
// header and a thin divider above the expanded content, so inline sections
// (thinking, file-history-snapshot, tool_use, etc.) share one consistent density.
//
// `padded` = the collapsible section IS the whole content of a card/bubble:
// the outer container supplies only border/background, and the header button
// owns chatEntryPaddingClasses + touch:min-h-11 in the same box (same shape as
// ActivityGroup's collapsed summary). Nested outer padding + inner 44px
// min-height header creates ~20px top/bottom gaps against 12px horizontal on
// touch. Expanded body gets matching horizontal/bottom padding instead.
//
// `header` may be a node or a function of `expanded` (use the function when
// collapsed-state hints depend on expansion, e.g. tool result-size preview).
// The expanded block is skipped when `children` is null, so no stray divider.
//
// Theming: the toggle arrow inherits `currentColor` at reduced opacity, so set
// the section's text color via `className`. Pass `dividerClassName` to match.
export function CollapsibleSection({
  header,
  children,
  defaultExpanded = false,
  className = "",
  dividerClassName = "border-neutral-line/20",
  padded = false,
}: {
  header: ReactNode | ((expanded: boolean) => ReactNode);
  children: ReactNode;
  defaultExpanded?: boolean;
  className?: string;
  dividerClassName?: string;
  padded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const contentId = useId();
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? contentId : undefined}
        className={`flex w-full items-center gap-1.5 text-left hover:opacity-80 active:opacity-70 transition cursor-pointer touch:min-h-11${
          padded ? ` ${chatEntryPaddingClasses}` : ""
        }`}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="text-micro shrink-0 opacity-70">{expanded ? "▾" : "▸"}</span>
        {typeof header === "function" ? header(expanded) : header}
      </button>
      {expanded && children ? (
        padded ? (
          <div id={contentId} className={chatEntryBodyPaddingClasses}>
            <div className={`border-t pt-1.5 ${dividerClassName}`}>{children}</div>
          </div>
        ) : (
          <div id={contentId} className={`mt-1.5 border-t pt-1.5 ${dividerClassName}`}>
            {children}
          </div>
        )
      ) : null}
    </div>
  );
}
