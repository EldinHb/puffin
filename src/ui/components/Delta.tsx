/** Lines added and removed. */
export function Delta({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="delta">
      {added > 0 && <b className="plus">+{added}</b>} {removed > 0 && <b className="minus">−{removed}</b>}
    </span>
  );
}
