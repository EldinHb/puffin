import { PALETTE_KEY, PANE_KEYS, WINDOW_KEYS } from '../commands/keys.ts';

export function Keyboard() {
  return (
    <>
      <h2>Keyboard</h2>
      <table className="keys">
        <tbody>
          <tr>
            <th colSpan={2}>
              Pane keys. <span>Control B, then:</span>
            </th>
          </tr>
          {PANE_KEYS.map(({ does, keys }) => (
            <Row key={does} does={does} keys={keys} />
          ))}
          <tr>
            <th colSpan={2}>Everywhere</th>
          </tr>
          <Row does="Find anything" keys={PALETTE_KEY} />
          {WINDOW_KEYS.map(({ does, keys }) => (
            <Row key={does} does={does} keys={keys} />
          ))}
        </tbody>
      </table>
    </>
  );
}

function Row({ does, keys }: { does: string; keys: string }) {
  return (
    <tr>
      <td>{does}</td>
      <td>
        <kbd>{keys}</kbd>
      </td>
    </tr>
  );
}
