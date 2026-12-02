import type { SelectHTMLAttributes } from "react";

/**
 * A picker inside a list row, like iOS Settings: the chosen value in the accent
 * colour and a double chevron, with no box. The native <select> stays underneath
 * so keyboard, screen readers and the OS picker keep working.
 */
export default function PlainSelect({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="admin-select">
      <select {...rest} className={`admin-select__field${className ? ` ${className}` : ""}`} />
      <svg className="admin-select__chevrons" viewBox="0 0 12 18" width="12" height="18" aria-hidden="true">
        <path d="M2.5 7 6 3.5 9.5 7M2.5 11 6 14.5 9.5 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
