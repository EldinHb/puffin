import { useEffect, type RefObject } from 'react';

/**
 * Whose page it is stands at the end of the host. Where the field is too small for a long one, it shows that end and not
 * the start, which anybody can choose. Not while the user is in it. The address itself stays whole.
 */
export function useSiteInView(input: RefObject<HTMLInputElement | null>, address: string) {
  useEffect(() => {
    const field = input.current!;
    const { host = '' } = URL.canParse(address) ? new URL(address) : {};
    const end = address.indexOf(host) + host.length;
    const show = () => {
      if (document.activeElement === field) return;
      const { fontWeight, fontSize, fontFamily, letterSpacing, paddingLeft, paddingRight } = getComputedStyle(field);
      const pen = document.createElement('canvas').getContext('2d')!;
      pen.font = `${fontWeight} ${fontSize} ${fontFamily}`;
      pen.letterSpacing = letterSpacing === 'normal' ? '0px' : letterSpacing;
      const room = field.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      // With a little of what comes after it, so that it is clear where it ends.
      const hidden = Math.max(0, pen.measureText(address.slice(0, end + 2)).width - room);
      // The dots at the end are counted from the start of the text, so in a scrolled field they would hide what this is for.
      field.style.textOverflow = hidden ? 'clip' : '';
      field.scrollLeft = hidden;
    };
    // The browser goes back to the start when the user leaves it, and that comes after this.
    const left = () => requestAnimationFrame(show);
    const watcher = new ResizeObserver(show);
    watcher.observe(field);
    field.addEventListener('blur', left);
    return () => {
      watcher.disconnect();
      field.removeEventListener('blur', left);
    };
  }, [input, address]);
}
