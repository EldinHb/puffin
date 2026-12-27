import { useEffect, useState } from 'react';

/** The time, again every half a minute, for texts such as "9 min". */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const LONGEST = 24 * 60 * 60_000;

/** Whether this moment is behind us, from the second on that it is. */
export function useIsPast(time: number | undefined): boolean {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (time === undefined || time <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, time - Date.now()) + 20, LONGEST));
    return () => clearTimeout(timer);
  }, [time, now]);
  return time !== undefined && time <= now;
}
