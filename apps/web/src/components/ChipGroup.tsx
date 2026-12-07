export interface ChipOption<T extends string | number> {
  value: T;
  label: string;
}

/** A labelled row of toggle chips (single choice), shared by the Jobs and Applications views. */
export function ChipGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<ChipOption<T>>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="filter-group" role="group" aria-label={label}>
      <span className="filter-label muted small">{label}</span>
      {options.map((opt) => (
        <button key={String(opt.value)} type="button" className={`chip ${opt.value === value ? 'chip-active' : ''}`} aria-pressed={opt.value === value} onClick={() => onChange(opt.value)}>
          {opt.label}
        </button>
      ))}
    </div>
  );
}
