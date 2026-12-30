import { Icon } from './Icon.tsx';

export function Switch({ isOn, label, describedBy, onChange }: { isOn: boolean; label: string; describedBy?: string; onChange: (isOn: boolean) => void }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={isOn} aria-label={label} aria-describedby={describedBy} onClick={() => onChange(!isOn)}>
      <i>{isOn && <Icon name="check" />}</i>
    </button>
  );
}
