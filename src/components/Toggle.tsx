interface ToggleProps {
  isOn: boolean;
  onToggle: () => void;
  ariaLabel?: string;
}

export function Toggle({ isOn, onToggle, ariaLabel }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={ariaLabel}
      onClick={onToggle}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#795eff] ${
        isOn
          ? 'border-transparent bg-[#795eff]'
          : 'border-slate-300 bg-slate-200 dark:border-white/15 dark:bg-white/15'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-150 ${
          isOn ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}
