export function TabSwitch<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: T; label: string; disabled?: boolean; title?: string }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div className="tab-switch" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          aria-disabled={tab.disabled}
          title={tab.title}
          disabled={tab.disabled}
          className={`tab-switch-item${tab.id === active ? ' is-active' : ''}`}
          onClick={() => !tab.disabled && onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
