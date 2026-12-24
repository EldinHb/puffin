import { Icon } from '../components/Icon.tsx';
import { useStore } from '../lib/store.ts';
import { areRefused, notices } from '../shell/notices.ts';

export function Notifications() {
  const { isOn } = useStore(notices);
  const isRefused = useStore(areRefused);
  return (
    <>
      <h2>Notifications</h2>
      <p className="dim">When an agent needs you, is done or has failed, and you are not looking at that chat. It says only the name of the chat and what is needed, without a sound.</p>
      <div className="setting">
        <span>Show notifications</span>
        <button type="button" role="switch" className="switch" aria-checked={isOn} aria-label="Show notifications" onClick={() => notices.set({ isOn: !isOn })}>
          <i>{isOn && <Icon name="check" />}</i>
        </button>
      </div>
      {isOn && isRefused && (
        <p role="status">
          The system did not show the last one. Allow notifications for Puffin in System Settings, under Notifications.
        </p>
      )}
    </>
  );
}
