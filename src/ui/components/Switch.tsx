import { Icon } from './Icon.tsx';

export function Switch({ isOn, label, onChange }: { isOn: boolean; label: string; onChange: (isOn: boolean) => void }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={isOn} aria-label={label} onClick={() => onChange(!isOn)}>
      <i>{isOn && <Icon name="check" />}</i>
    </button>
  );
}
