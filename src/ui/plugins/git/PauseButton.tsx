import { Icon } from '../../components/Icon.tsx';
import { allPulls, pause } from './all-pulls.ts';
import { canRead } from './github.ts';

/** Holds everything that goes out by itself, in all projects at once. Only there where agents work on pull requests. */
export const PauseButton = () => (canRead() ? <Button /> : null);

function Button() {
  const { value } = allPulls.use({});
  if (!value?.places.some(({ settings }) => settings.isOn)) return null;
  const { isPaused } = value;
  return (
    <button type="button" className="tonal" onClick={() => void pause(!isPaused)}>
      <Icon name={isPaused ? 'play_arrow' : 'pause_circle'} />
      {isPaused ? 'Go on with pull requests' : 'Pause pull requests'}
    </button>
  );
}
