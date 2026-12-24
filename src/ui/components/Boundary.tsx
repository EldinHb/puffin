import { Component, type ReactNode } from 'react';

interface Props {
  /** What to show instead. `again` draws the children anew. */
  fallback: (again: () => void) => ReactNode;
  children: ReactNode;
}

/** Keeps a fault in what it holds from taking the rest of the window along. React reports the fault in the console. */
export class Boundary extends Component<Props, { isBroken: boolean }> {
  override state = { isBroken: false };

  static getDerivedStateFromError = () => ({ isBroken: true });

  private readonly again = () => this.setState({ isBroken: false });

  override render() {
    return this.state.isBroken ? this.props.fallback(this.again) : this.props.children;
  }
}

/** Says that a part of the window broke, with the way to go on. */
export function Broken({ what, next, action, onAction }: { what: string; next: string; action: string; onAction: () => void }) {
  return (
    <div className="empty" role="alert">
      <h2>{what}</h2>
      <p>{next}</p>
      <button type="button" className="tonal" onClick={onAction}>
        {action}
      </button>
    </div>
  );
}
