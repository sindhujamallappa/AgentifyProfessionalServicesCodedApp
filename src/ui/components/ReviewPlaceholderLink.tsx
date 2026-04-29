import type { AnchorHTMLAttributes } from "react";

export function ReviewPlaceholderLink({
  href,
  children,
  node: _node,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  if (href === "#sme-placeholder-review") {
    return <span className="sme-placeholder-callout">{children}</span>;
  }
  return (
    <a href={href} {...props}>
      {children}
    </a>
  );
}
