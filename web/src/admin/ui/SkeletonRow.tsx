/** A grey placeholder row shown while a list loads. Hidden from screen readers. */
export default function SkeletonRow({ size, detail = false }: { size?: "compact" | "touch"; detail?: boolean }) {
  if (detail) {
    // Same line structure as a Libraries row (label, two detail lines, bar slot), so the row keeps its height when the data arrives.
    return (
      <div className="admin-row admin-skeleton" aria-hidden="true" data-size={size}>
        <span className="admin-row__text">
          <span className="admin-row__label">
            <span className="admin-skeleton__strut">&#8203;</span>
            <span className="admin-skeleton__bar admin-skeleton__bar--label" />
          </span>
          <span className="admin-row__detail">
            <span className="admin-row__line">
              <span className="admin-skeleton__strut">&#8203;</span>
              <span className="admin-row__pending" />
            </span>
            <span className="admin-row__line">
              <span className="admin-skeleton__strut">&#8203;</span>
              <span className="admin-row__pending" />
            </span>
            <span className="admin-row__bar" />
          </span>
        </span>
      </div>
    );
  }
  return (
    <div className="admin-row admin-skeleton" aria-hidden="true" data-size={size}>
      <span className="admin-skeleton__bar admin-skeleton__bar--label" />
      <span className="admin-skeleton__bar admin-skeleton__bar--value" />
    </div>
  );
}
